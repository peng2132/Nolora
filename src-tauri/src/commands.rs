use crate::{
    backup,
    documents::{self, Commit, Document, DraftInfo, Snapshot},
    files::{self, Error, Result},
    library::{self, Catalog, DirectoryPage, Location, Preferences, Settings, Vault, VaultInfo},
    markdown::{self, Link},
    relations::Relations,
    search::{self, Batch, Mode},
};
use base64::Engine;
use cap_std::fs::Dir;
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

struct Host {
    data: PathBuf,
    cache: PathBuf,
    active: Mutex<Option<Arc<Vault>>>,
    switching: Mutex<()>,
    closing: AtomicBool,
}

impl Host {
    fn vault(&self, id: Uuid) -> Result<Arc<Vault>> {
        self.active
            .lock()
            .unwrap()
            .as_ref()
            .filter(|vault| vault.session == id && vault.running())
            .cloned()
            .ok_or_else(|| Error::new("session", "工作区已切换"))
    }

    fn activate(
        &self,
        app: &AppHandle,
        (path, root, identity): (PathBuf, Dir, String),
        expected: Option<&Location>,
    ) -> Result<Workspace> {
        let _switch = self.switching.lock().unwrap();
        if expected.is_some_and(|location| location.identity != identity) {
            return Err(Error::new(
                "authorization",
                "笔记库位置已改变，请重新选择文件夹",
            ));
        }
        let settings_path = Settings::path(&self.data);
        let mut settings: Settings = files::read_json(&settings_path)?.unwrap_or_default();
        let existing = settings
            .locations
            .iter()
            .position(|location| location.identity == identity)
            .or_else(|| {
                settings
                    .locations
                    .iter()
                    .position(|location| location.path == path)
            });
        let id = existing.map_or_else(Uuid::new_v4, |index| settings.locations[index].id);
        if let Some(vault) = self.active.lock().unwrap().as_ref().filter(|vault| {
            expected.is_some() || (vault.root_path == path && vault.identity == identity)
        }) {
            return Ok(workspace(vault));
        }
        let (vault, receiver) = Vault::new(
            path.clone(),
            root,
            identity.clone(),
            id,
            &self.data,
            &self.cache,
        )?;
        if expected.is_none() {
            let location = Location { id, identity, path };
            if let Some(index) = existing {
                settings.locations[index] = location;
            } else {
                settings.locations.push(location);
            }
            settings.active = Some(id);
            files::atomic_json(&settings_path, &settings)?;
        }
        if let Some(old) = self.active.lock().unwrap().replace(vault.clone()) {
            old.retire();
        }
        let result = workspace(&vault);
        let app = app.clone();
        library::start_index(&vault, receiver, move |session| {
            let _ = app.emit_to("main", "library-changed", session);
        });
        Ok(result)
    }
}

fn open_directory(path: PathBuf) -> Result<(PathBuf, Dir, String)> {
    let path = fs::canonicalize(path)?;
    let root = files::root_handle(&path)?;
    let identity = files::directory_identity(&root, &path)?;
    Ok((path, root, identity))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Workspace {
    vault: Option<VaultInfo>,
    document: Option<Document>,
    notice: Option<Error>,
}

fn workspace(vault: &Vault) -> Workspace {
    let info = vault.info();
    let result = info.preferences.last_path.as_ref().map(|path| {
        vault.documents.lock().unwrap().read(
            &vault.root,
            path,
            vault.writable(),
            info.preferences.draft_id,
        )
    });
    let (document, notice) = match result {
        Some(Ok(document)) => {
            let _ = vault.remember(&document);
            (Some(document), None)
        }
        Some(Err(error)) => (None, Some(error)),
        None => (None, None),
    };
    Workspace {
        vault: Some(info),
        document,
        notice,
    }
}

async fn task<T: Send + 'static>(action: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(action)
        .await
        .map_err(|_| Error::new("task", "操作中断，请重试"))?
}

#[tauri::command]
async fn restore_workspace(app: AppHandle, state: State<'_, Arc<Host>>) -> Result<Workspace> {
    let host = state.inner().clone();
    task(move || {
        let settings: Settings = files::read_json(&Settings::path(&host.data))?.unwrap_or_default();
        let Some(location) = settings
            .locations
            .into_iter()
            .find(|location| Some(location.id) == settings.active)
        else {
            return Ok(Workspace {
                vault: None,
                document: None,
                notice: None,
            });
        };
        // Removable and network volumes can wait on the OS. Keep the picker
        // and the rest of the window usable while authorization is unresolved.
        let (send, receive) = mpsc::sync_channel(1);
        let path = location.path.clone();
        std::thread::spawn(move || {
            let _ = send.send(open_directory(path));
        });
        let result = receive
            .recv_timeout(Duration::from_secs(2))
            .map_err(|_| {
                Error::new(
                    "authorization",
                    "上次的笔记库暂时无法访问，请重新选择文件夹",
                )
            })
            .and_then(|result| result)
            .and_then(|opened| host.activate(&app, opened, Some(&location)));
        match result {
            Ok(workspace) => Ok(workspace),
            Err(error) => Ok(Workspace {
                vault: None,
                document: None,
                notice: Some(error),
            }),
        }
    })
    .await
}

#[tauri::command]
async fn open_vault(app: AppHandle, state: State<'_, Arc<Host>>) -> Result<Option<Workspace>> {
    let host = state.inner().clone();
    task(move || {
        let Some(folder) = app
            .dialog()
            .file()
            .set_title("打开笔记文件夹")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder
            .into_path()
            .map_err(|_| Error::new("path", "请选择本地文件夹"))?;
        host.activate(&app, open_directory(path)?, None).map(Some)
    })
    .await
}

#[tauri::command]
async fn close_vault(state: State<'_, Arc<Host>>) -> Result<()> {
    let host = state.inner().clone();
    task(move || {
        let _switch = host.switching.lock().unwrap();
        let path = Settings::path(&host.data);
        let mut settings: Settings = files::read_json(&path)?.unwrap_or_default();
        settings.active = None;
        files::atomic_json(&path, &settings)?;
        if let Some(old) = host.active.lock().unwrap().take() {
            old.retire();
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn catalog(state: State<'_, Arc<Host>>, session_id: Uuid) -> Result<Catalog> {
    let vault = state.vault(session_id)?;
    task(move || {
        let catalog = vault.catalog.lock().unwrap().clone();
        Ok(catalog)
    })
    .await
}

#[tauri::command]
async fn note_relations(state: State<'_, Arc<Host>>, session_id: Uuid) -> Result<Relations> {
    let vault = state.vault(session_id)?;
    task(move || {
        let mut notes = vault.catalog.lock().unwrap().notes.clone();
        notes.sort_unstable_by(|a, b| a.path.cmp(&b.path));
        Ok(Relations::from_notes(notes))
    })
    .await
}

#[tauri::command]
async fn list_dir(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    after: usize,
) -> Result<DirectoryPage> {
    let vault = state.vault(session_id)?;
    task(move || vault.list_dir(&path, after)).await
}

#[tauri::command]
fn refresh_library(state: State<'_, Arc<Host>>, session_id: Uuid) -> Result<()> {
    state.vault(session_id)?.refresh();
    Ok(())
}

#[tauri::command]
async fn read_doc(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    draft_id: Option<Uuid>,
) -> Result<Document> {
    let vault = state.vault(session_id)?;
    task(move || {
        let mut docs = vault.documents.lock().unwrap();
        vault.require_live()?;
        let document = docs.read(&vault.root, &path, vault.writable(), draft_id)?;
        let _ = vault.remember(&document);
        Ok(document)
    })
    .await
}

#[tauri::command]
async fn disk_revision(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
) -> Result<Option<String>> {
    let vault = state.vault(session_id)?;
    task(move || match files::note_parent(&vault.root, &path) {
        Ok(parent) => files::revision(&parent, files::basename(&path)),
        Err(error) if error.code == "missing" => Ok(None),
        Err(error) => Err(error),
    })
    .await
}

#[tauri::command]
async fn checkpoint_draft(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    snapshot: Snapshot,
) -> Result<()> {
    let vault = state.vault(session_id)?;
    task(move || {
        let docs = vault.documents.lock().unwrap();
        vault.require_writer()?;
        docs.checkpoint(&vault.root, snapshot)
    })
    .await
}

#[tauri::command]
async fn save_doc(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    snapshot: Snapshot,
) -> Result<Commit> {
    let vault = state.vault(session_id)?;
    task(move || {
        let mut docs = vault.documents.lock().unwrap();
        vault.require_writer()?;
        docs.save(&vault.root, &vault.root_path, snapshot)
    })
    .await
}

#[tauri::command]
async fn confirm_save(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    draft_id: Uuid,
    commit_id: Uuid,
) -> Result<()> {
    let vault = state.vault(session_id)?;
    task(move || {
        let mut docs = vault.documents.lock().unwrap();
        vault.require_writer()?;
        docs.confirm(&vault.root, draft_id, commit_id)?;
        vault.refresh();
        Ok(())
    })
    .await
}

#[tauri::command]
async fn list_drafts(state: State<'_, Arc<Host>>, session_id: Uuid) -> Result<Vec<DraftInfo>> {
    let vault = state.vault(session_id)?;
    task(move || {
        let docs = vault.documents.lock().unwrap();
        docs.drafts()
    })
    .await
}

#[tauri::command]
async fn resolve_draft(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    draft_id: Uuid,
    edit_seq: u64,
) -> Result<()> {
    let vault = state.vault(session_id)?;
    task(move || {
        let mut docs = vault.documents.lock().unwrap();
        vault.require_writer()?;
        docs.discard(draft_id, edit_seq)
    })
    .await
}

#[tauri::command]
async fn create_folder(state: State<'_, Arc<Host>>, session_id: Uuid, path: String) -> Result<()> {
    let vault = state.vault(session_id)?;
    task(move || {
        let _docs = vault.documents.lock().unwrap();
        vault.require_writer()?;
        documents::create_folder(&vault.root, &path)?;
        vault.refresh();
        Ok(())
    })
    .await
}

#[tauri::command]
async fn change_folder(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    to: Option<String>,
) -> Result<Option<Error>> {
    let vault = state.vault(session_id)?;
    task(move || {
        let docs = vault.documents.lock().unwrap();
        vault.require_writer()?;
        files::validate_path(&path)?;
        docs.require_no_draft_in_folder(&path)?;
        if let Some(to) = &to {
            documents::rename_folder(&vault.root, &vault.root_path, &path, to)?;
        } else {
            documents::trash_folder(&vault.root, &vault.root_path, &path)?;
        }
        let notice = vault
            .set_preferences(|preferences| preferences.relocate_folder(&path, to.as_deref()))
            .err();
        vault.refresh();
        Ok(notice)
    })
    .await
}

#[tauri::command]
async fn rename_doc(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    to: String,
    revision: String,
) -> Result<Document> {
    let vault = state.vault(session_id)?;
    task(move || {
        let docs = vault.documents.lock().unwrap();
        vault.require_writer()?;
        docs.require_no_draft(&path)?;
        let mut document = documents::read_disk(&vault.root, &path, true)?;
        if document.base_revision.as_deref() != Some(revision.as_str()) {
            return Err(Error::conflict("磁盘笔记已改变，请重新打开后重命名"));
        }
        documents::rename(&vault.root, &vault.root_path, &path, &to, &revision)?;
        document.path = to.clone();
        let _ = vault.set_preferences(|preferences| {
            for favorite in &mut preferences.favorites {
                if *favorite == path {
                    *favorite = to.clone();
                }
            }
            for recent in &mut preferences.recent {
                if *recent == path {
                    *recent = to.clone();
                }
            }
            if preferences.last_path.as_deref() == Some(&path) {
                preferences.last_path = Some(to);
                preferences.draft_id = Some(document.draft_id);
            }
        });
        vault.refresh();
        Ok(document)
    })
    .await
}

#[tauri::command]
async fn trash_doc(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    revision: String,
) -> Result<()> {
    let vault = state.vault(session_id)?;
    task(move || {
        let docs = vault.documents.lock().unwrap();
        vault.require_writer()?;
        docs.require_no_draft(&path)?;
        documents::trash(&vault.root, &vault.root_path, &path, &revision)?;
        let _ = vault.set_preferences(|preferences| {
            preferences.favorites.retain(|favorite| favorite != &path);
            preferences.recent.retain(|recent| recent != &path);
            if preferences.last_path.as_deref() == Some(&path) {
                preferences.last_path = None;
                preferences.draft_id = None;
            }
        });
        vault.refresh();
        Ok(())
    })
    .await
}

#[tauri::command]
async fn toggle_favorite(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
) -> Result<Preferences> {
    let vault = state.vault(session_id)?;
    task(move || {
        vault.require_live()?;
        files::validate_note(&path)?;
        vault.set_preferences(|preferences| {
            if preferences.favorites.contains(&path) {
                preferences.favorites.retain(|favorite| favorite != &path);
            } else {
                preferences.favorites.insert(0, path);
            }
        })
    })
    .await
}

#[tauri::command]
async fn start_search(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    query_id: Uuid,
    mode: Mode,
    query: String,
) -> Result<()> {
    let vault = state.vault(session_id)?;
    task(move || search::start(vault, query_id, mode, query)).await
}

#[tauri::command]
async fn next_matches(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    query_id: Uuid,
) -> Result<Batch> {
    let vault = state.vault(session_id)?;
    task(move || vault.search.next(query_id)).await
}

#[tauri::command]
fn cancel_search(state: State<'_, Arc<Host>>, session_id: Uuid, query_id: Uuid) -> Result<()> {
    state.vault(session_id)?.search.cancel(Some(query_id));
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    path: String,
    edit_seq: u64,
    html: String,
}

#[tauri::command]
async fn render_preview(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    edit_seq: u64,
    text: String,
) -> Result<Preview> {
    let vault = state.vault(session_id)?;
    task(move || {
        vault.require_live()?;
        files::validate_note(&path)?;
        if text.len() as u64 > documents::DOCUMENT_LIMIT {
            return Err(Error::new("size", "正文超过预览上限"));
        }
        Ok(Preview {
            path,
            edit_seq,
            html: markdown::render(&text),
        })
    })
    .await
}

#[derive(Serialize)]
struct Asset {
    mime: &'static str,
    base64: String,
}

const IMAGE_LIMIT: u64 = 20 * 1024 * 1024;

fn image_bytes(vault: &Vault, relative: &str) -> Result<(Vec<u8>, &'static str)> {
    let parent = files::dir_at(&vault.root, files::parent_path(relative))?;
    let bytes = files::read_bytes(&parent, files::basename(relative), IMAGE_LIMIT)?;
    let mime =
        markdown::image_format(&bytes).ok_or_else(|| Error::new("format", "图片格式不受支持"))?;
    Ok((bytes, mime))
}

fn relative_asset_link(note_path: &str, asset_path: &str) -> String {
    const PATH_SEGMENT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
        .remove(b'.')
        .remove(b'-')
        .remove(b'_');
    let folder: Vec<&str> = files::parent_path(note_path)
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    let parts: Vec<&str> = asset_path.split('/').filter(|part| !part.is_empty()).collect();
    let shared = folder
        .iter()
        .zip(parts.iter().take(parts.len().saturating_sub(1)))
        .take_while(|(a, b)| a == b)
        .count();
    std::iter::repeat_n("..".to_owned(), folder.len() - shared)
        .chain(parts[shared..].iter().map(|part| {
            percent_encoding::utf8_percent_encode(part, PATH_SEGMENT).to_string()
        }))
        .collect::<Vec<_>>()
        .join("/")
}

fn sanitize_asset_stem(hint: Option<&str>) -> String {
    let raw = hint
        .and_then(|name| Path::new(name).file_stem().and_then(|s| s.to_str()))
        .unwrap_or("")
        .trim();
    let mut out = String::new();
    for ch in raw.chars() {
        if out.chars().count() >= 32 {
            break;
        }
        if ch.is_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else if ch.is_whitespace() && !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_matches('-').to_owned()
}

fn import_image_bytes(
    vault: &Vault,
    note_path: &str,
    bytes: &[u8],
    hint_name: Option<&str>,
) -> Result<String> {
    vault.require_writer()?;
    files::validate_note(note_path)?;
    if bytes.is_empty() {
        return Err(Error::new("format", "图片内容为空"));
    }
    if bytes.len() as u64 > IMAGE_LIMIT {
        return Err(Error::new("size", "图片超过 20 MB 上限"));
    }
    let mime = markdown::image_format(bytes)
        .ok_or_else(|| Error::new("format", "仅支持 PNG / JPG / GIF / WEBP / AVIF 图片"))?;
    let ext = markdown::image_extension(mime);
    let digest = files::hash(bytes);
    let stem = sanitize_asset_stem(hint_name);
    let has_ts_prefix = stem.len() >= 14 && stem.as_bytes()[..14].iter().all(|b| b.is_ascii_digit());
    let candidate = if has_ts_prefix {
        format!("{stem}.{ext}")
    } else if stem.is_empty() {
        format!("img-{}.{ext}", &digest[..12])
    } else {
        format!("{stem}-{}.{ext}", &digest[..10])
    };
    files::validate_path(&format!("assets/{candidate}"))?;

    vault.root.create_dir_all("assets")?;
    let assets_dir = files::dir_at(&vault.root, "assets")?;
    let filename = if has_ts_prefix
        && matches!(
            files::normal_metadata(&assets_dir, &candidate),
            Ok(meta) if meta.len() != bytes.len() as u64
                || assets_dir.read(&candidate).map(|old| old != bytes).unwrap_or(true)
        ) {
        let fallback = format!("{stem}-{}.{ext}", &digest[..8]);
        files::validate_path(&format!("assets/{fallback}"))?;
        fallback
    } else {
        candidate
    };
    if files::normal_metadata(&assets_dir, &filename).is_err() {
        let staged = files::hidden_name(Uuid::new_v4(), "img");
        let mut options = cap_std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        let mut temp = assets_dir.open_with(&staged, &options)?;
        temp.write_all(bytes)?;
        files::sync_file(&temp)?;
        drop(temp);
        let replace_result = files::replace(
            &assets_dir,
            &vault.root_path.join("assets"),
            &staged,
            &filename,
            false,
            "",
        );
        match replace_result {
            Ok(()) => files::sync_dir(&assets_dir)?,
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                let _ = assets_dir.remove_file(&staged);
            }
            Err(err) => {
                let _ = assets_dir.remove_file(&staged);
                return Err(err.into());
            }
        }
    }
    Ok(relative_asset_link(note_path, &format!("assets/{filename}")))
}

fn today_ymd() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs()) as i64
        + 8 * 3600;
    let z = secs.div_euclid(86_400) + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    format!("{y:04}{m:02}{d:02}")
}

#[tauri::command]
async fn resolve_asset(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    target: String,
) -> Result<Asset> {
    let vault = state.vault(session_id)?;
    task(move || {
        files::validate_note(&path)?;
        let relative = markdown::relative_target(&path, &target)?;
        let (bytes, mime) = image_bytes(&vault, &relative)?;
        Ok(Asset {
            mime,
            base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        })
    })
    .await
}

#[tauri::command]
async fn pick_block_image(
    app: AppHandle,
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
) -> Result<Option<String>> {
    let vault = state.vault(session_id)?;
    task(move || {
        files::validate_note(&path)?;
        let Some(file) = app
            .dialog()
            .file()
            .set_title("选择图片")
            .set_directory(&vault.root_path)
            .add_filter("图片", &["png", "jpg", "jpeg", "gif", "webp", "avif"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        vault.require_live()?;
        let selected = file
            .into_path()
            .map_err(|_| Error::new("path", "无法读取所选图片路径"))?;
        let selected = fs::canonicalize(selected)?;
        if let Ok(inside) = selected.strip_prefix(&vault.root_path) {
            let parts = inside
                .components()
                .map(|part| part.as_os_str().to_str())
                .collect::<Option<Vec<_>>>()
                .ok_or_else(|| Error::new("path", "无法读取图片文件名"))?;
            let asset_path = parts.join("/");
            files::validate_path(&asset_path)?;
            image_bytes(&vault, &asset_path)?;
            return Ok(Some(relative_asset_link(&path, &asset_path)));
        }
        let metadata = fs::metadata(&selected)?;
        if metadata.len() > IMAGE_LIMIT {
            return Err(Error::new("size", "图片超过 20 MB 上限"));
        }
        let bytes = fs::read(&selected)?;
        let hint = selected.file_name().and_then(|n| n.to_str());
        let link = import_image_bytes(&vault, &path, &bytes, hint)?;
        vault.refresh();
        Ok(Some(link))
    })
    .await
}

#[derive(Serialize)]
struct HttpUploadResponse {
    status: u16,
    body: String,
}

#[derive(Serialize)]
struct PickedImage {
    name: String,
    mime: String,
    base64: String,
}

static SHARED_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn shared_http_client() -> Result<&'static reqwest::Client> {
    if let Some(client) = SHARED_HTTP_CLIENT.get() {
        return Ok(client);
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|err| Error::new("network", format!("初始化上传客户端失败：{err}")))?;
    Ok(SHARED_HTTP_CLIENT.get_or_init(|| client))
}

fn decode_base64_payload(encoded: &str, max_bytes: usize) -> Result<Vec<u8>> {
    let estimated = encoded.len().saturating_mul(3) / 4;
    if estimated > max_bytes + 64 {
        return Err(Error::new("size", "上传数据超过大小限制"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.as_bytes())
        .map_err(|_| Error::new("format", "上传数据编码无效"))?;
    if bytes.len() > max_bytes {
        return Err(Error::new("size", "上传数据超过大小限制"));
    }
    Ok(bytes)
}

fn sanitize_upload_filename(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("image.png");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(['.', '-']);
    if trimmed.is_empty() {
        "image.png".to_owned()
    } else {
        trimmed.to_owned()
    }
}

#[tauri::command]
async fn http_upload(
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body_base64: String,
) -> Result<HttpUploadResponse> {
    let parsed = url::Url::parse(&url).map_err(|_| Error::new("url", "上传地址格式无效"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(Error::new("url", "仅支持 HTTP / HTTPS 上传地址"));
    }
    let http_method = match method.trim().to_ascii_uppercase().as_str() {
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        _ => return Err(Error::new("method", "仅支持 POST 或 PUT 请求")),
    };
    let body = decode_base64_payload(&body_base64, 28 * 1024 * 1024)?;
    let client = shared_http_client()?;
    let mut req = client.request(http_method, parsed).body(body);
    for (key, value) in headers {
        let name = reqwest::header::HeaderName::from_bytes(key.trim().as_bytes())
            .map_err(|_| Error::new("header", format!("无效请求头名称：{key}")))?;
        let val = reqwest::header::HeaderValue::from_str(&value)
            .map_err(|_| Error::new("header", format!("无效请求头值：{key}")))?;
        req = req.header(name, val);
    }
    let resp = req
        .send()
        .await
        .map_err(|err| Error::new("network", format!("图床请求失败：{err}")))?;
    let status = resp.status().as_u16();
    let text = resp
        .text()
        .await
        .map_err(|err| Error::new("network", format!("读取图床响应失败：{err}")))?;
    Ok(HttpUploadResponse { status, body: text })
}

#[tauri::command]
async fn picgo_upload_temp(
    endpoint: String,
    filename: String,
    bytes_base64: String,
) -> Result<HttpUploadResponse> {
    let parsed =
        url::Url::parse(&endpoint).map_err(|_| Error::new("url", "PicGo Server 地址格式无效"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(Error::new("url", "PicGo Server 地址必须以 http:// 或 https:// 开头"));
    }
    let bytes = decode_base64_payload(&bytes_base64, IMAGE_LIMIT as usize)?;
    if bytes.is_empty() {
        return Err(Error::new("size", "图片内容为空"));
    }
    let temp_dir = tempfile::tempdir()?;
    let file_path = temp_dir.path().join(sanitize_upload_filename(&filename));
    fs::write(&file_path, &bytes)?;

    let payload = serde_json::json!({
        "list": [file_path.to_string_lossy().into_owned()]
    });
    let client = shared_http_client()?;
    let resp = client
        .post(parsed)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(payload.to_string())
        .send()
        .await
        .map_err(|err| Error::new("network", format!("连接 PicGo Server 失败：{err}")))?;
    let status = resp.status().as_u16();
    let text = resp
        .text()
        .await
        .map_err(|err| Error::new("network", format!("读取 PicGo 响应失败：{err}")))?;
    Ok(HttpUploadResponse { status, body: text })
}

#[tauri::command]
async fn pick_local_image(
    app: AppHandle,
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
) -> Result<Option<PickedImage>> {
    let vault = state.vault(session_id)?;
    task(move || {
        let Some(file) = app
            .dialog()
            .file()
            .set_title("选择图片")
            .set_directory(&vault.root_path)
            .add_filter("图片", &["png", "jpg", "jpeg", "gif", "webp", "avif"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        vault.require_live()?;
        let selected = file
            .into_path()
            .map_err(|_| Error::new("path", "无法读取所选图片路径"))?;
        let selected = fs::canonicalize(selected)?;
        let metadata = fs::metadata(&selected)?;
        if metadata.len() > IMAGE_LIMIT {
            return Err(Error::new("size", "图片超过 20 MB 上限"));
        }
        let bytes = fs::read(&selected)?;
        let mime = markdown::image_format(&bytes)
            .ok_or_else(|| Error::new("format", "仅支持 PNG / JPG / GIF / WEBP / AVIF 图片"))?;
        let name = selected
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("image.png")
            .to_owned();
        Ok(Some(PickedImage {
            name,
            mime: mime.to_owned(),
            base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        }))
    })
    .await
}

#[tauri::command]
async fn save_image_asset(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    bytes_base64: String,
    name: Option<String>,
) -> Result<String> {
    let vault = state.vault(session_id)?;
    task(move || {
        let bytes = decode_base64_payload(&bytes_base64, IMAGE_LIMIT as usize)?;
        let link = import_image_bytes(&vault, &path, &bytes, name.as_deref())?;
        vault.refresh();
        Ok(link)
    })
    .await
}

#[tauri::command]
async fn vault_stats(state: State<'_, Arc<Host>>, session_id: Uuid) -> Result<backup::VaultStats> {
    let vault = state.vault(session_id)?;
    task(move || backup::collect_stats(&vault)).await
}

#[tauri::command]
async fn backup_vault(
    app: AppHandle,
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
) -> Result<Option<backup::BackupResult>> {
    let vault = state.vault(session_id)?;
    task(move || {
        let default_name = format!("{}-backup-{}.zip", vault.info().name, today_ymd());
        let Some(target) = app
            .dialog()
            .file()
            .set_title("备份笔记库为 ZIP")
            .set_file_name(default_name)
            .add_filter("ZIP 压缩包", &["zip"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let dest = target
            .into_path()
            .map_err(|_| Error::new("path", "请选择本地保存位置"))?;
        backup::write_zip_backup(&vault, &dest).map(Some)
    })
    .await
}

#[tauri::command]
async fn save_export_file(
    app: AppHandle,
    default_name: String,
    extension: String,
    filter_name: String,
    bytes_base64: String,
) -> Result<Option<String>> {
    task(move || {
        let bytes = decode_base64_payload(&bytes_base64, 64 * 1024 * 1024)?;
        let Some(target) = app
            .dialog()
            .file()
            .set_title("导出笔记")
            .set_file_name(default_name)
            .add_filter(&filter_name, &[extension.as_str()])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let dest = target
            .into_path()
            .map_err(|_| Error::new("path", "请选择本地保存位置"))?;
        let parent = dest
            .parent()
            .ok_or_else(|| Error::new("path", "保存路径无效"))?;
        fs::create_dir_all(parent)?;
        let mut temp = tempfile::NamedTempFile::new_in(parent)?;
        temp.write_all(&bytes)?;
        temp.as_file().sync_all()?;
        temp.persist(&dest).map_err(|error| error.error)?;
        files::sync_dir(&files::root_handle(parent)?)?;
        Ok(Some(dest.to_string_lossy().into_owned()))
    })
    .await
}

#[tauri::command]
async fn clean_orphan_images(state: State<'_, Arc<Host>>, session_id: Uuid) -> Result<u32> {
    let vault = state.vault(session_id)?;
    task(move || {
        let removed = backup::clean_orphan_images(&vault)?;
        if removed > 0 {
            vault.refresh();
        }
        Ok(removed)
    })
    .await
}

#[tauri::command]
async fn resolve_link(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    target: String,
    wiki: bool,
) -> Result<String> {
    let vault = state.vault(session_id)?;
    task(move || {
        files::validate_note(&path)?;
        let catalog = vault.catalog.lock().unwrap();
        let link = Link {
            target: target.clone(),
            wiki,
        };
        let resolved = markdown::link_path(
            &path,
            &link,
            catalog.notes.iter().map(|note| note.path.as_str()),
        );
        if resolved.is_ok() || !catalog.indexing {
            return resolved;
        }
        drop(catalog);
        let suggested = markdown::suggested_link(&path, &target)?;
        let parent = files::note_parent(&vault.root, &suggested)?;
        files::normal_metadata(&parent, files::basename(&suggested))?;
        Ok(suggested)
    })
    .await
}

#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<()> {
    if !markdown::external_url(&url) {
        return Err(Error::new("link", "此链接无法在浏览器打开"));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| Error::new("link", "无法打开浏览器"))
}

#[tauri::command]
async fn reveal_doc(
    app: AppHandle,
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
) -> Result<()> {
    let vault = state.vault(session_id)?;
    task(move || {
        let parent = files::note_parent(&vault.root, &path)?;
        files::normal_metadata(&parent, files::basename(&path))?;
        let absolute = files::checked_absolute(&vault.root_path, &path)?;
        app.opener()
            .reveal_item_in_dir(absolute)
            .map_err(|_| Error::new("reveal", "无法在文件管理器中显示"))
    })
    .await
}

#[tauri::command]
async fn reveal_folder(
    app: AppHandle,
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
) -> Result<()> {
    let vault = state.vault(session_id)?;
    task(move || {
        let absolute = files::checked_directory(&vault.root, &vault.root_path, &path)?;
        app.opener()
            .reveal_item_in_dir(absolute)
            .map_err(|_| Error::new("reveal", "无法在文件管理器中显示"))
    })
    .await
}

#[tauri::command]
fn drag_titlebar(window: tauri::WebviewWindow) -> Result<()> {
    #[cfg(target_os = "macos")]
    let result = window.with_webview(|webview| {
        use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType, NSWindow};
        use objc2_foundation::NSProcessInfo;

        if NSEvent::pressedMouseButtons() & 1 == 0 {
            return;
        }
        // with_webview runs on the main thread and provides the associated NSWindow.
        let window = unsafe { &*webview.ns_window().cast::<NSWindow>() };
        let position = window.mouseLocationOutsideOfEventStream();
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            NSEventType::LeftMouseDown,
            position,
            NSEventModifierFlags::empty(),
            NSProcessInfo::processInfo().systemUptime(),
            window.windowNumber(),
            None,
            0,
            1,
            1.0,
        );
        if let Some(event) = event {
            window.performWindowDragWithEvent(&event);
        }
    });
    #[cfg(not(target_os = "macos"))]
    let result = window.start_dragging();
    result.map_err(|error| Error::new("window", error.to_string()))
}

#[tauri::command]
fn finish_close(app: AppHandle, state: State<'_, Arc<Host>>) {
    state.closing.store(true, Ordering::Release);
    app.exit(0);
}

fn app_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::Menu;

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    // Route Quit through the app so the WebView can save before exit.
    let quit = tauri::menu::MenuItem::with_id(
        app,
        "nolora-quit",
        "退出 Nolora",
        true,
        Some("CmdOrCtrl+Q"),
    )?;

    #[cfg(target_os = "macos")]
    {
        use tauri::menu::{AboutMetadata, SubmenuBuilder, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};

        let package = app.package_info();
        let bundle = &app.config().bundle;
        let about = AboutMetadata {
            name: Some(package.name.clone()),
            version: Some(package.version.to_string()),
            copyright: bundle.copyright.clone(),
            authors: bundle.publisher.clone().map(|publisher| vec![publisher]),
            ..Default::default()
        };
        let application = SubmenuBuilder::new(app, &package.name)
            .about_with_text(format!("关于 {}", package.name), Some(about))
            .separator()
            .services_with_text("服务")
            .separator()
            .hide_with_text(format!("隐藏 {}", package.name))
            .hide_others_with_text("隐藏其他")
            .separator()
            .item(&quit)
            .build()?;
        let file = SubmenuBuilder::new(app, "文件")
            .close_window_with_text("关闭窗口")
            .build()?;
        let edit = SubmenuBuilder::new(app, "编辑")
            .undo_with_text("撤销")
            .redo_with_text("重做")
            .separator()
            .cut_with_text("剪切")
            .copy_with_text("拷贝")
            .paste_with_text("粘贴")
            .select_all_with_text("全选")
            .build()?;
        let view = SubmenuBuilder::new(app, "显示")
            .fullscreen_with_text("切换全屏幕")
            .build()?;
        let window = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "窗口")
            .minimize_with_text("最小化")
            .maximize_with_text("缩放")
            .separator()
            .close_window_with_text("关闭窗口")
            .build()?;
        let help = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, "帮助").build()?;
        Menu::with_items(app, &[&application, &file, &edit, &view, &window, &help])
    }

    #[cfg(not(target_os = "macos"))]
    {
        let menu = Menu::default(app)?;
        #[cfg(target_os = "windows")]
        if let Some(group) = menu.items()?.first().and_then(|item| item.as_submenu()) {
            let items = group.items()?;
            group.remove_at(items.len() - 1)?;
            group.append(&quit)?;
        }
        Ok(menu)
    }
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .menu(app_menu)
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "nolora-quit" {
                if app.state::<Arc<Host>>().active.lock().unwrap().is_some() {
                    let _ = app.emit_to("main", "request-close", ());
                } else {
                    app.exit(0);
                }
            }
        })
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            let cache = app.path().app_cache_dir()?;
            app.manage(Arc::new(Host {
                data,
                cache,
                active: Mutex::new(None),
                switching: Mutex::new(()),
                closing: AtomicBool::new(false),
            }));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let host = window.state::<Arc<Host>>();
                if !host.closing.load(Ordering::Acquire) && host.active.lock().unwrap().is_some() {
                    api.prevent_close();
                    let _ = window.emit("request-close", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            restore_workspace,
            open_vault,
            close_vault,
            catalog,
            note_relations,
            list_dir,
            refresh_library,
            read_doc,
            disk_revision,
            checkpoint_draft,
            save_doc,
            confirm_save,
            list_drafts,
            resolve_draft,
            create_folder,
            change_folder,
            rename_doc,
            trash_doc,
            toggle_favorite,
            start_search,
            next_matches,
            cancel_search,
            render_preview,
            resolve_asset,
            pick_block_image,
            pick_local_image,
            save_image_asset,
            http_upload,
            picgo_upload_temp,
            vault_stats,
            backup_vault,
            save_export_file,
            clean_orphan_images,
            resolve_link,
            open_external,
            reveal_doc,
            reveal_folder,
            drag_titlebar,
            finish_close,
        ])
        .build(tauri::generate_context!())
        .expect("start Nolora desktop");
    app.run(|app, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let state = app.state::<Arc<Host>>();
            if !state.closing.load(Ordering::Acquire) && state.active.lock().unwrap().is_some() {
                api.prevent_exit();
                let _ = app.emit_to("main", "request-close", ());
            }
        }
    });
}
