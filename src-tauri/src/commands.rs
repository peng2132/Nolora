use crate::{
    backup,
    documents::{self, Commit, Document, DraftInfo, Snapshot},
    files::{self, Error, Result},
    history,
    library::{self, Catalog, DirectoryCursor, DirectoryPage, Location, Preferences, Settings, Vault, VaultInfo},
    locale::{self, Locale},
    markdown::{self, Link},
    relations::Relations,
    search::{self, Batch, Mode},
};
use base64::Engine;
use cap_std::fs::Dir;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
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

#[derive(Default)]
struct CloseGuard {
    heard: AtomicBool,
    watching: AtomicBool,
}

impl CloseGuard {
    /// Starts a watchdog window if none is active. Does not clear `heard` while another watch is
    /// already running, so repeated Cmd+Q presses cannot race with an earlier `ack_close`.
    fn begin(&self) -> bool {
        if self.watching.swap(true, Ordering::AcqRel) {
            return false;
        }
        self.heard.store(false, Ordering::Release);
        true
    }

    fn ack(&self) {
        self.heard.store(true, Ordering::Release);
    }

    fn is_silent(&self, closing: bool) -> bool {
        !self.heard.load(Ordering::Acquire) && !closing
    }

    fn end_watch(&self) {
        self.watching.store(false, Ordering::Release);
    }
}

struct Host {
    data: PathBuf,
    cache: PathBuf,
    active: Mutex<Option<Arc<Vault>>>,
    switching: Mutex<()>,
    closing: AtomicBool,
    // Destinations the user picked in a save dialog, each good for writing that one path.
    exports: Mutex<HashMap<Uuid, ExportGrant>>,
    // Folders a backup was restored into this run; only these can be opened without a dialog.
    restored: Mutex<HashSet<PathBuf>>,
    close_guard: CloseGuard,
}

struct ExportGrant {
    path: PathBuf,
    written: bool,
}

impl Host {
    fn vault(&self, id: Uuid) -> Result<Arc<Vault>> {
        self.active
            .lock()
            .unwrap()
            .as_ref()
            .filter(|vault| vault.session == id && vault.running())
            .cloned()
            .ok_or_else(|| Error::new("session", "error.sessionChanged"))
    }

    fn activate(
        &self,
        app: &AppHandle,
        (path, root, identity): (PathBuf, Dir, String),
        expected: Option<&Location>,
    ) -> Result<Workspace> {
        let _switch = self.switching.lock().unwrap();
        if expected.is_some_and(|location| !location.matches(&path, &identity)) {
            return Err(Error::new(
                "authorization",
                "error.libraryLocationChanged",
            ));
        }
        let settings_path = Settings::path(&self.data);
        let mut settings = Settings::load(&self.data)?;
        let existing = settings
            .locations
            .iter()
            .position(|location| location.matches(&path, &identity));
        let id = existing.map_or_else(Uuid::new_v4, |index| settings.locations[index].id);
        // The guard on `active` never outlives its statement here: reading a note and retiring
        // a session both take time, and the window's synchronous commands wait on this lock.
        let current = self.active.lock().unwrap().clone();
        if let Some(vault) = current.as_ref().filter(|vault| {
            expected.is_some() || (vault.root_path == path && vault.identity == identity)
        }) {
            return Ok(workspace(vault));
        }
        // The same folder under a new path. Its write lock belongs to the session being
        // replaced, which has to let go first or the new one would open read-only.
        if let Some(old) = current.filter(|vault| vault.identity == identity) {
            self.active.lock().unwrap().take();
            old.retire();
        }
        let (vault, receiver) = Vault::new(
            path.clone(),
            root,
            identity.clone(),
            id,
            &self.data,
            &self.cache,
        )?;
        // Upgrade old Windows registrations from a path identity to the opened file ID.
        if expected.is_none() || expected.is_some_and(|location| location.identity != identity) {
            let location = Location { id, identity, path };
            if let Some(index) = existing {
                settings.locations[index] = location;
            } else {
                settings.locations.push(location);
            }
            settings.active = Some(id);
            files::atomic_json(&settings_path, &settings)?;
        }
        let old = self.active.lock().unwrap().replace(vault.clone());
        if let Some(old) = old {
            old.retire();
        }
        vault.note_location();
        let recovery_notice = if vault.writable() {
            let _documents = vault.documents.lock().unwrap();
            vault.finish_relocation().err()
        } else {
            None
        };
        let mut result = workspace(&vault);
        result.notice = recovery_notice.or(result.notice);
        let app = app.clone();
        library::start_index(&vault, receiver, move |event| {
            let _ = match event {
                library::IndexEvent::Library(id) => app.emit_to("main", "library-changed", id),
                library::IndexEvent::Note(update) => app.emit_to("main", "note-changed", update),
                library::IndexEvent::Patch(update) => app.emit_to("main", "catalog-patch", update),
                library::IndexEvent::Assets(id, paths) => app.emit_to("main", "assets-changed", (id, paths)),
            };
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
        .map_err(|_| Error::new("task", "error.interrupted"))?
}

#[tauri::command]
async fn restore_workspace(app: AppHandle, state: State<'_, Arc<Host>>) -> Result<Workspace> {
    let host = state.inner().clone();
    task(move || {
        let settings = Settings::load(&host.data)?;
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
                    "error.lastLibraryUnavailable",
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
            .set_title(dialog_text(&app, "native.openFolder"))
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder
            .into_path()
            .map_err(|_| Error::new("path", "error.chooseLocalFolder"))?;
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
        let mut settings = Settings::load(&host.data)?;
        settings.active = None;
        files::atomic_json(&path, &settings)?;
        let old = host.active.lock().unwrap().take();
        if let Some(old) = old {
            old.retire();
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn catalog(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    generation: Option<u64>,
) -> Result<Option<Catalog>> {
    let vault = state.vault(session_id)?;
    task(move || Ok(vault.catalog_snapshot(generation))).await
}

#[tauri::command]
async fn search_notes(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    query_id: Uuid,
    generation: Option<u64>,
) -> Result<Option<Arc<Vec<Arc<library::Note>>>>> {
    let vault = state.vault(session_id)?;
    task(move || search::metadata_notes(&vault, query_id, generation)).await
}

#[tauri::command]
async fn note_relations(state: State<'_, Arc<Host>>, session_id: Uuid) -> Result<Relations> {
    let vault = state.vault(session_id)?;
    task(move || {
        let mut notes = vault.catalog.lock().unwrap().notes.as_ref().clone();
        notes.sort_unstable_by(|a, b| a.path.cmp(&b.path));
        Ok(Relations::from_notes(&notes))
    })
    .await
}

#[tauri::command]
async fn list_dir(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    after: Option<DirectoryCursor>,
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
    peek: Option<bool>,
) -> Result<Document> {
    let vault = state.vault(session_id)?;
    task(move || {
        let mut docs = vault.documents.lock().unwrap();
        vault.require_live()?;
        let document = docs.read(&vault.root, &path, vault.writable(), draft_id)?;
        // Reading a note to work on it in the background must not make it the one to reopen.
        if peek != Some(true) {
            let _ = vault.remember(&document);
        }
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
    overwrite: Option<bool>,
) -> Result<Commit> {
    let vault = state.vault(session_id)?;
    task(move || {
        let mut docs = vault.documents.lock().unwrap();
        vault.require_writer()?;
        docs.save(&vault.root, &vault.root_path, snapshot, overwrite == Some(true))
    })
    .await
}

#[tauri::command]
async fn list_versions(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
) -> Result<Vec<history::Version>> {
    let vault = state.vault(session_id)?;
    task(move || {
        files::validate_note(&path)?;
        vault.history.list(&path)
    })
    .await
}

/// `encoding` reads the stored bytes in a named encoding, for the original copy of a note
/// whose encoding was guessed wrong when it was opened.
#[tauri::command]
async fn read_version(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    id: String,
    encoding: Option<String>,
) -> Result<String> {
    let vault = state.vault(session_id)?;
    task(move || {
        files::validate_note(&path)?;
        documents::decode_as(&vault.history.read(&path, &id)?, encoding.as_deref())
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
        let path = docs.confirm(&vault.root, draft_id, commit_id)?;
        vault.refresh_notes([path]);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn list_drafts(state: State<'_, Arc<Host>>, session_id: Uuid) -> Result<Vec<DraftInfo>> {
    let vault = state.vault(session_id)?;
    task(move || {
        let docs = vault.documents.lock().unwrap();
        docs.list_drafts(vault.writable())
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
async fn set_folder_order(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    order: Vec<String>,
) -> Result<Vec<String>> {
    let vault = state.vault(session_id)?;
    task(move || {
        let _documents = vault.documents.lock().unwrap();
        vault.require_writer()?;
        if order.len() < 2 {
            return Err(Error::new("path", "error.folderOrderScope"));
        }
        let parent = files::parent_path(&order[0]).to_owned();
        validate_folder_order(&parent, &order)?;
        vault
            .set_preferences(|preferences| preferences.order_folders(&parent, order))
            .map(|preferences| preferences.folder_order)
    })
    .await
}

fn validate_folder_order(parent: &str, order: &[String]) -> Result<()> {
    let mut unique = HashSet::new();
    for path in order {
        files::validate_path(path)?;
        if files::parent_path(path) != parent || !unique.insert(path) {
            return Err(Error::new("path", "error.folderOrderScope"));
        }
    }
    Ok(())
}

#[derive(Serialize)]
struct FolderChange {
    notice: Option<Error>,
    generation: Option<u64>,
}

#[tauri::command]
async fn change_folder(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    to: Option<String>,
    move_order: Option<Vec<String>>,
) -> Result<FolderChange> {
    let vault = state.vault(session_id)?;
    task(move || {
        let docs = vault.documents.lock().unwrap();
        vault.require_writer()?;
        files::validate_path(&path)?;
        docs.require_no_draft_in_folder(&vault.root, &path)?;
        let (generation, notice) = if let Some(to) = &to {
            if let Some(order) = &move_order {
                if !order.contains(to) {
                    return Err(Error::new("path", "error.folderOrderScope"));
                }
                validate_folder_order(files::parent_path(to), order)?;
            }
            vault.prepare_relocation(&path, to, None, move_order.clone())?;
            let result = if move_order.is_some() {
                vault.move_folder(&path, to).map(Some)
            } else {
                documents::rename_folder(&vault.root, &vault.root_path, &path, to).map(|()| None)
            };
            let notice = vault.finish_relocation().err();
            (result?, notice)
        } else {
            if move_order.is_some() {
                return Err(Error::new("path", "error.folderMoveTarget"));
            }
            documents::trash_folder(&vault.root, &vault.root_path, &path)?;
            let notice = vault.set_preferences(|preferences| preferences.relocate_folder(&path, None)).err();
            (None, notice)
        };
        vault.refresh();
        Ok(FolderChange { notice, generation })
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
        docs.require_no_draft(&vault.root, &path)?;
        let mut document = documents::read_disk(&vault.root, &path, true)?;
        if document.base_revision.as_deref() != Some(revision.as_str()) {
            return Err(Error::conflict("error.reopenToRename"));
        }
        vault.prepare_relocation(&path, &to, Some(document.draft_id), None)?;
        let moved = documents::rename(&vault.root, &vault.root_path, &path, &to, &revision);
        document.move_notice = vault.finish_relocation().err();
        moved?;
        document.path = to.clone();
        vault.refresh_notes([path, document.path.clone()]);
        Ok(document)
    })
    .await
}

#[tauri::command]
async fn move_doc(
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
        docs.require_no_draft(&vault.root, &path)?;
        let mut document = documents::read_disk(&vault.root, &path, true)?;
        if document.base_revision.as_deref() != Some(revision.as_str()) {
            return Err(Error::conflict("error.reopenToMove"));
        }
        vault.prepare_relocation(&path, &to, Some(document.draft_id), None)?;
        let moved = documents::relocate(&vault.root, &vault.root_path, &path, &to, &revision);
        document.move_notice = vault.finish_relocation().err();
        moved?;
        document.path = to.clone();
        vault.refresh_notes([path, document.path.clone()]);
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
        docs.require_no_draft(&vault.root, &path)?;
        documents::trash(&vault.root, &vault.root_path, &path, &revision)?;
        let _ = vault.set_preferences(|preferences| {
            preferences.favorites.retain(|favorite| favorite != &path);
            preferences.recent.retain(|recent| recent != &path);
            if preferences.last_path.as_deref() == Some(&path) {
                preferences.last_path = None;
                preferences.draft_id = None;
            }
        });
        vault.refresh_notes([path]);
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
            return Err(Error::new("size", "error.previewTooLarge"));
        }
        Ok(Preview {
            path,
            edit_seq,
            html: markdown::render(&text),
        })
    })
    .await
}

const IMAGE_LIMIT: u64 = 20 * 1024 * 1024;

fn image_bytes(vault: &Vault, relative: &str) -> Result<(Vec<u8>, &'static str)> {
    let parent = files::dir_at(&vault.root, files::parent_path(relative))?;
    let bytes = files::read_bytes(&parent, files::basename(relative), IMAGE_LIMIT)?;
    let mime =
        markdown::image_format(&bytes).ok_or_else(|| Error::new("format", "error.unsupportedImage"))?;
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
    files::validate_note(note_path)?;
    if bytes.is_empty() {
        return Err(Error::new("format", "error.emptyImage"));
    }
    if bytes.len() as u64 > IMAGE_LIMIT {
        return Err(Error::new("size", "error.imageTooLarge"));
    }
    let mime = markdown::validated_raster(bytes).filter(|mime| *mime != "image/bmp")
        .ok_or_else(|| Error::new("format", "error.imageFormats"))?;
    let ext = markdown::image_extension(mime);
    let digest = files::hash(bytes);
    let stem = sanitize_asset_stem(hint_name);
    let has_ts_prefix = stem.len() >= 14 && stem.as_bytes()[..14].iter().all(u8::is_ascii_digit);
    let base = if stem.is_empty() { "img" } else { &stem };
    let candidate = if has_ts_prefix {
        format!("{base}.{ext}")
    } else if stem.is_empty() {
        format!("{base}-{}.{ext}", &digest[..12])
    } else {
        format!("{base}-{}.{ext}", &digest[..10])
    };
    store_asset(vault, note_path, bytes, &digest, [
        candidate,
        format!("{base}-{}.{ext}", &digest[..8]),
        format!("{base}-{}.{ext}", &digest[..24]),
    ])
}

// UTC date, used only when the window did not send its local date.
fn today_ymd() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs()) as i64;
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
async fn asset_version(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    target: String,
) -> Result<String> {
    let vault = state.vault(session_id)?;
    task(move || {
        files::validate_note(&path)?;
        let relative = markdown::relative_target(&path, &target)?;
        let parent = files::dir_at(&vault.root, files::parent_path(&relative))?;
        let meta = files::normal_metadata(&parent, files::basename(&relative))?;
        let time = meta
            .modified()?
            .into_std()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        Ok(format!("{}:{}", time.as_nanos(), meta.len()))
    })
    .await
}

#[tauri::command]
async fn resolve_asset(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    target: String,
) -> Result<tauri::ipc::Response> {
    let vault = state.vault(session_id)?;
    task(move || {
        files::validate_note(&path)?;
        let relative = markdown::relative_target(&path, &target)?;
        // Raw bytes: a base64 JSON string costs a third more and several copies on both sides.
        let (bytes, _) = image_bytes(&vault, &relative)?;
        Ok(tauri::ipc::Response::new(bytes))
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

static UPLOAD_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static FETCH_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn http_client(
    slot: &'static OnceLock<reqwest::Client>,
    redirects: reqwest::redirect::Policy,
) -> Result<&'static reqwest::Client> {
    if let Some(client) = slot.get() {
        return Ok(client);
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(12))
        .read_timeout(Duration::from_secs(45))
        .redirect(redirects)
        .build()
        .map_err(|err| Error::new("network", "error.networkInit").with_param("detail", err.to_string()))?;
    Ok(slot.get_or_init(|| client))
}

// Uploads carry credentials in headers, so they never follow a redirect to another host.
fn shared_http_client() -> Result<&'static reqwest::Client> {
    http_client(&UPLOAD_CLIENT, reqwest::redirect::Policy::none())
}

/// A network failure in words the user can act on. The URL is left out: it may hold a key.
fn describe_network(error: reqwest::Error) -> Error {
    let error = error.without_url();
    let reason = if error.is_timeout() {
        "error.networkTimeout"
    } else if error.is_connect() {
        "error.networkConnect"
    } else if error.is_redirect() {
        "error.networkRedirect"
    } else {
        "error.networkIncomplete"
    };
    let mut detail = String::new();
    let mut source = std::error::Error::source(&error);
    while let Some(cause) = source {
        detail = cause.to_string();
        source = cause.source();
    }
    let reason = Error::new("network", reason);
    if detail.is_empty() { reason }
    else { Error::new("network", "error.networkDetail").with_cause(reason).with_param("diagnostic", detail) }
}

/// Reads a response body, refusing anything past `limit` instead of buffering it.
async fn read_capped(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    if response.content_length().is_some_and(|length| length > limit as u64) {
        return Err(Error::new("size", "error.responseTooLarge"));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| Error::new("network", "error.readResponse").with_cause(describe_network(err)))?
    {
        if body.len() + chunk.len() > limit {
            return Err(Error::new("size", "error.responseTooLarge"));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn header_text(request: &tauri::ipc::Request<'_>, name: &str) -> Result<String> {
    let value = request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| Error::new("request", "error.requestMissingData"))?;
    percent_encoding::percent_decode_str(value)
        .decode_utf8()
        .map(|text| text.into_owned())
        .map_err(|_| Error::new("request", "error.requestUnreadable"))
}

/// Binary payload of a command invoked with a byte array instead of JSON arguments.
fn raw_body(request: &tauri::ipc::Request<'_>, limit: usize) -> Result<Vec<u8>> {
    // The size is checked before anything is copied.
    let size = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.len(),
        tauri::ipc::InvokeBody::Json(serde_json::Value::Array(items)) => items.len(),
        _ => return Err(Error::new("format", "error.invalidDataEncoding")),
    };
    if size > limit {
        return Err(Error::new("size", "error.fileTooLarge"));
    }
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        // The message-passing fallback transport delivers the same bytes as a JSON array.
        tauri::ipc::InvokeBody::Json(serde_json::Value::Array(items)) => items
            .iter()
            .map(|item| item.as_u64().and_then(|byte| u8::try_from(byte).ok()))
            .collect::<Option<Vec<u8>>>()
            .ok_or_else(|| Error::new("format", "error.invalidDataEncoding")),
        _ => Err(Error::new("format", "error.invalidDataEncoding")),
    }
}

fn decode_base64_payload(encoded: &str, max_bytes: usize) -> Result<Vec<u8>> {
    let estimated = encoded.len().saturating_mul(3) / 4;
    if estimated > max_bytes + 64 {
        return Err(Error::new("size", "error.uploadTooLarge"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.as_bytes())
        .map_err(|_| Error::new("format", "error.invalidUploadEncoding"))?;
    if bytes.len() > max_bytes {
        return Err(Error::new("size", "error.uploadTooLarge"));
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
    let parsed = url::Url::parse(&url).map_err(|_| Error::new("url", "error.invalidUploadUrl"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(Error::new("url", "error.uploadUrlScheme"));
    }
    let http_method = match method.trim().to_ascii_uppercase().as_str() {
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        _ => return Err(Error::new("method", "error.uploadMethod")),
    };
    let body = decode_base64_payload(&body_base64, 28 * 1024 * 1024)?;
    let client = shared_http_client()?;
    // Allow a slow uplink its time: a minute, plus a second for every 64 KB sent.
    let deadline = Duration::from_secs(60 + body.len() as u64 / (64 * 1024));
    let mut req = client
        .request(http_method, parsed)
        .timeout(deadline)
        .body(body);
    for (key, value) in headers {
        let name = reqwest::header::HeaderName::from_bytes(key.trim().as_bytes())
            .map_err(|_| Error::new("header", "error.headerName").with_param("name", key.as_str()))?;
        let val = reqwest::header::HeaderValue::from_str(&value)
            .map_err(|_| Error::new("header", "error.headerValue").with_param("name", key.as_str()))?;
        req = req.header(name, val);
    }
    let resp = req
        .send()
        .await
        .map_err(|err| Error::new("network", "error.imageHostingRequest").with_cause(describe_network(err)))?;
    let status = resp.status().as_u16();
    let text = String::from_utf8_lossy(&read_capped(resp, RESPONSE_LIMIT).await?).into_owned();
    Ok(HttpUploadResponse { status, body: text })
}

const RESPONSE_LIMIT: usize = 1024 * 1024;

fn svg_image(bytes: &[u8]) -> bool {
    use quick_xml::{events::Event, name::ResolveResult, NsReader, XmlVersion};

    let Ok(text) = std::str::from_utf8(bytes) else { return false };
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if !text.trim_start_matches([' ', '\n', '\r', '\t']).starts_with('<') {
        return false;
    }
    let xml_char = |ch| matches!(ch, '\t' | '\r' | '\n' | '\u{20}'..='\u{d7ff}' |
        '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}');
    if !text.chars().all(xml_char) {
        return false;
    }
    let mut reader = NsReader::from_str(text);
    reader.config_mut().check_comments = true;
    let mut depth = 0usize;
    let mut root = false;
    let mut prolog = false;
    let mut doctype = false;
    loop {
        let Ok((namespace, event)) = reader.read_resolved_event() else { return false };
        match event {
            Event::Start(ref element) | Event::Empty(ref element) => {
                if matches!(namespace, ResolveResult::Unknown(_)) || element.attributes().any(|attribute| {
                    !attribute.is_ok_and(|attribute| attribute.normalized_value(XmlVersion::Implicit1_0).is_ok())
                }) {
                    return false;
                }
                if depth == 0 {
                    if root || element.local_name().as_ref() != "svg"
                        || !matches!(namespace, ResolveResult::Bound(ref name) if name.as_ref() == "http://www.w3.org/2000/svg")
                    {
                        return false;
                    }
                    root = true;
                }
                depth += usize::from(matches!(event, Event::Start(_)));
            }
            Event::End(_) if depth > 0 => depth -= 1,
            Event::Text(_) | Event::CData(_) if depth > 0 => (),
            Event::Text(ref text) if text.bytes().all(|byte| byte.is_ascii_whitespace()) => prolog = true,
            Event::GeneralRef(ref value) if depth > 0 &&
                (matches!(value.as_ref(), "amp" | "lt" | "gt" | "apos" | "quot") ||
                    value.resolve_char_ref().is_ok_and(|value| value.is_some_and(xml_char))) => (),
            Event::Decl(_) if !root && !prolog => prolog = true,
            Event::DocType(_) if !root && !doctype => {
                prolog = true;
                doctype = true;
            }
            Event::Comment(_) | Event::PI(_) => prolog = true,
            Event::Eof => return root && depth == 0,
            _ => return false,
        }
    }
}

/// Downloads a remote image for export. Only image content is handed back to the window.
#[tauri::command]
async fn fetch_remote_image(url: String) -> Result<tauri::ipc::Response> {
    let parsed = url::Url::parse(&url).map_err(|_| Error::new("url", "error.invalidImageUrl"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(Error::new("url", "error.imageUrlScheme"));
    }
    let client = http_client(&FETCH_CLIENT, reqwest::redirect::Policy::limited(5))?;
    let response = client
        .get(parsed)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|err| Error::new("network", "error.imageDownload").with_cause(describe_network(err)))?;
    if !response.status().is_success() {
        return Err(Error::new("network", "error.imageDownloadStatus")
            .with_param("status", response.status().as_u16()));
    }
    let bytes = read_capped(response, IMAGE_LIMIT as usize).await?;
    task(move || {
        if markdown::validated_raster(&bytes).is_none() && !svg_image(&bytes) {
            return Err(Error::new("format", "error.responseNotImage"));
        }
        Ok(tauri::ipc::Response::new(bytes))
    }).await
}

#[tauri::command]
async fn picgo_upload_temp(
    endpoint: String,
    filename: String,
    bytes_base64: String,
) -> Result<HttpUploadResponse> {
    let parsed =
        url::Url::parse(&endpoint).map_err(|_| Error::new("url", "error.invalidPicgoUrl"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(Error::new("url", "error.picgoUrlScheme"));
    }
    let bytes = decode_base64_payload(&bytes_base64, IMAGE_LIMIT as usize)?;
    if bytes.is_empty() {
        return Err(Error::new("size", "error.emptyImage"));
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
        .map_err(|err| {
            Error::new("network", "error.picgoConnect").with_cause(describe_network(err))
        })?;
    let status = resp.status().as_u16();
    let text = String::from_utf8_lossy(&read_capped(resp, RESPONSE_LIMIT).await?).into_owned();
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
            .set_title(dialog_text(&app, "native.chooseImage"))
            .set_directory(&vault.root_path)
            .add_filter(dialog_text(&app, "common.image"), &["png", "jpg", "jpeg", "gif", "webp", "avif"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        vault.require_live()?;
        let selected = file
            .into_path()
            .map_err(|_| Error::new("path", "error.unreadableImagePath"))?;
        let selected = fs::canonicalize(selected)?;
        let metadata = fs::metadata(&selected)?;
        if metadata.len() > IMAGE_LIMIT {
            return Err(Error::new("size", "error.imageTooLarge"));
        }
        let bytes = fs::read(&selected)?;
        let mime = markdown::image_format(&bytes)
            .ok_or_else(|| Error::new("format", "error.imageFormats"))?;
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
    request: tauri::ipc::Request<'_>,
) -> Result<String> {
    let session = Uuid::parse_str(&header_text(&request, "x-session-id")?)
        .map_err(|_| Error::new("session", "error.sessionChanged"))?;
    let path = header_text(&request, "x-note-path")?;
    let name = header_text(&request, "x-file-name").ok();
    let bytes = raw_body(&request, IMAGE_LIMIT as usize)?;
    let vault = state.vault(session)?;
    task(move || {
        let link = import_image_bytes(&vault, &path, &bytes, name.as_deref())?;
        vault.refresh();
        Ok(link)
    })
    .await
}

const FILE_LIMIT: usize = 100 * 1024 * 1024;

/// A file name that is safe inside `assets/` and still reads like the one it came with.
fn attachment_name(hint: Option<&str>) -> (String, String) {
    let cleaned: String = hint
        .and_then(|name| name.rsplit(['/', '\\']).next())
        .unwrap_or("")
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.');
    let (stem, extension) = match cleaned.rsplit_once('.') {
        Some((stem, extension))
            if !stem.is_empty()
                && extension.len() <= 16
                && extension.chars().all(char::is_alphanumeric) =>
        {
            (stem, format!(".{extension}"))
        }
        _ => (cleaned, String::new()),
    };
    // File names are limited in bytes, and a hash may still be appended.
    let mut length = 0;
    let stem: String = stem
        .trim()
        .chars()
        .take_while(|c| {
            length += c.len_utf8();
            length <= 150
        })
        .collect();
    if stem.is_empty() || stem == "node_modules" {
        ("附件".to_owned(), extension)
    } else {
        (stem, extension)
    }
}

fn import_file_bytes(
    vault: &Vault,
    note_path: &str,
    bytes: &[u8],
    hint_name: Option<&str>,
) -> Result<String> {
    files::validate_note(note_path)?;
    if bytes.is_empty() {
        return Err(Error::new("format", "error.emptyFile"));
    }
    let digest = files::hash(bytes);
    let (stem, extension) = attachment_name(hint_name);
    store_asset(vault, note_path, bytes, &digest, [
        format!("{stem}{extension}"),
        format!("{stem}-{}{extension}", &digest[..8]),
        format!("{stem}-{}{extension}", &digest[..24]),
    ])
}

fn store_asset(vault: &Vault, note_path: &str, bytes: &[u8], digest: &str, names: [String; 3]) -> Result<String> {
    let _documents = vault.documents.lock().unwrap();
    vault.require_writer()?;
    vault.root.create_dir_all("assets")?;
    let assets_dir = files::dir_at(&vault.root, "assets")?;
    for filename in names {
        files::validate_path(&format!("assets/{filename}"))?;
        match assets_dir.symlink_metadata(&filename) {
            Ok(meta) => {
                let same = meta.is_file()
                    && meta.len() == bytes.len() as u64
                    && files::revision(&assets_dir, &filename)?.as_deref() == Some(digest);
                if !same {
                    continue;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let staged = files::hidden_name(Uuid::new_v4(), "img");
                let mut options = cap_std::fs::OpenOptions::new();
                options.write(true).create_new(true);
                let written = assets_dir.open_with(&staged, &options).and_then(|mut temp| {
                    temp.write_all(bytes)?;
                    files::sync_file(&temp)?;
                    drop(temp);
                    files::replace(
                        &assets_dir,
                        &vault.root_path.join("assets"),
                        &staged,
                        &filename,
                        false,
                        "",
                    )
                });
                match written {
                    Ok(()) => files::sync_dir(&assets_dir)?,
                    Err(error) => {
                        let _ = assets_dir.remove_file(&staged);
                        // Another file took the name meanwhile: try the next one.
                        if error.kind() == std::io::ErrorKind::AlreadyExists {
                            continue;
                        }
                        return Err(error.into());
                    }
                }
            }
            Err(error) => return Err(error.into()),
        }
        return Ok(relative_asset_link(note_path, &format!("assets/{filename}")));
    }
    Err(Error::new("exists", "error.attachmentExists"))
}

/// Stores any file beside the images. Same transport as `save_image_asset`.
#[tauri::command]
async fn save_file_asset(
    state: State<'_, Arc<Host>>,
    request: tauri::ipc::Request<'_>,
) -> Result<String> {
    let session = Uuid::parse_str(&header_text(&request, "x-session-id")?)
        .map_err(|_| Error::new("session", "error.sessionChanged"))?;
    let path = header_text(&request, "x-note-path")?;
    let name = header_text(&request, "x-file-name").ok();
    let bytes = match raw_body(&request, FILE_LIMIT) {
        Err(error) if error.code == "size" => {
            return Err(Error::new("size", "error.attachmentTooLarge"))
        }
        other => other?,
    };
    let vault = state.vault(session)?;
    task(move || {
        let link = import_file_bytes(&vault, &path, &bytes, name.as_deref())?;
        vault.refresh();
        Ok(link)
    })
    .await
}

/// Whether handing the file to the system would run it rather than show it.
fn runnable(path: &str, meta: &cap_std::fs::Metadata) -> bool {
    const PROGRAMS: &[&str] = &[
        "action", "app", "appimage", "applescript", "bash", "bat", "bin", "cmd", "com", "command",
        "cpl", "csh", "desktop", "dmg", "exe", "fileloc", "fish", "hta", "inetloc", "jar", "jnlp",
        "js", "jse", "ksh", "lnk", "mjs", "mpkg", "msi", "msp", "osax", "php", "pif", "pkg", "pl",
        "ps1", "py", "pyw", "rb", "reg", "run", "scpt", "scptd", "scr", "sh", "terminal", "tool",
        "url", "vbe", "vbs", "webloc", "workflow", "wsf",
    ];
    match Path::new(path).extension().and_then(|extension| extension.to_str()) {
        Some(extension) => PROGRAMS.contains(&extension.to_ascii_lowercase().as_str()),
        // Without an extension the system goes by the executable bit.
        None => {
            #[cfg(unix)]
            {
                use cap_std::fs::PermissionsExt;
                meta.permissions().mode() & 0o111 != 0
            }
            #[cfg(not(unix))]
            {
                let _ = meta;
                true
            }
        }
    }
}

/// Opens a file that a note links to with the system's application for it.
#[tauri::command]
async fn open_asset(
    app: AppHandle,
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    path: String,
    target: String,
) -> Result<()> {
    let vault = state.vault(session_id)?;
    task(move || {
        files::validate_note(&path)?;
        let relative = markdown::relative_target(&path, &target)?;
        if files::markdown_name(&relative) {
            return Err(Error::new("path", "error.openNoteInNolora"));
        }
        let parent = files::dir_at(&vault.root, files::parent_path(&relative))?;
        let meta = files::normal_metadata(&parent, files::basename(&relative))?;
        let absolute = files::checked_absolute(&vault.root_path, &relative)?;
        // A link in a note may have come from anywhere. A program or script is shown in the
        // file manager, never started on the strength of a click in a note.
        if runnable(&relative, &meta) {
            return app
                .opener()
                .reveal_item_in_dir(absolute)
                .map_err(|_| Error::new("reveal", "error.revealFailed"));
        }
        app.opener()
            .open_path(absolute.to_string_lossy(), None::<&str>)
            .map_err(|_| Error::new("open", "error.noFileApp"))
    })
    .await
}

const SECRET_KEY_LIMIT: usize = 40;

fn secret_entry(app: &AppHandle, key: &str) -> Result<keyring::Entry> {
    let valid = (1..=SECRET_KEY_LIMIT).contains(&key.len())
        && key
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    if !valid {
        return Err(Error::new("key", "error.invalidSecretName"));
    }
    keyring::Entry::new(&app.config().identifier, key).map_err(keychain_error)
}

fn keychain_error(_: keyring::Error) -> Error {
    Error::new("keychain", "error.keychainUnavailable")
}

#[tauri::command]
async fn load_secret(app: AppHandle, key: String) -> Result<Option<String>> {
    task(move || match secret_entry(&app, &key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(keychain_error(error)),
    })
    .await
}

/// Stores `value` under `key` in the system's credential store; no value deletes the entry.
#[tauri::command]
async fn store_secret(app: AppHandle, key: String, value: Option<String>) -> Result<()> {
    task(move || {
        let entry = secret_entry(&app, &key)?;
        let result = match &value {
            Some(value) => entry.set_password(value),
            None => entry.delete_credential(),
        };
        match result {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(keychain_error(error)),
        }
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
    stamp: Option<String>,
) -> Result<Option<backup::BackupResult>> {
    let vault = state.vault(session_id)?;
    task(move || {
        let date = backup_date(stamp);
        let default_name = format!("{}-backup-{date}.zip", vault.info().name);
        let Some(target) = app
            .dialog()
            .file()
            .set_title(dialog_text(&app, "native.backupZip"))
            .set_file_name(default_name)
            .add_filter(dialog_text(&app, "native.zipFilter"), &["zip"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let dest = target
            .into_path()
            .map_err(|_| Error::new("path", "error.chooseLocalDestination"))?;
        backup::write_zip_backup(&vault, &dest).map(Some)
    })
    .await
}

// The window sends its local date; the host has no time zone database of its own.
fn backup_date(stamp: Option<String>) -> String {
    stamp
        .filter(|text| text.len() == 8 && text.bytes().all(|byte| byte.is_ascii_digit()))
        .unwrap_or_else(today_ymd)
}

#[tauri::command]
async fn pick_backup_dir(app: AppHandle) -> Result<Option<String>> {
    task(move || {
        let Some(folder) = app
            .dialog()
            .file()
            .set_title(dialog_text(&app, "native.chooseBackupFolder"))
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder
            .into_path()
            .map_err(|_| Error::new("path", "error.chooseLocalFolder"))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

/// Writes a backup into `dir` without a dialog and keeps this library's newest `keep` there.
#[tauri::command]
async fn backup_vault_to(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    dir: String,
    stamp: Option<String>,
    keep: u32,
) -> Result<backup::BackupResult> {
    let vault = state.vault(session_id)?;
    task(move || backup::backup_to(&vault, Path::new(&dir), &backup_date(stamp), keep)).await
}

/// Asks for a backup and unpacks it into a new folder beside it. Opening that folder as a
/// library is left to the user.
#[tauri::command]
async fn restore_backup(app: AppHandle, state: State<'_, Arc<Host>>) -> Result<Option<backup::Restored>> {
    let host = state.inner().clone();
    task(move || {
        let Some(file) = app
            .dialog()
            .file()
            .set_title(dialog_text(&app, "native.chooseBackup"))
            .add_filter(dialog_text(&app, "native.zipFilter"), &["zip"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let archive = file
            .into_path()
            .map_err(|_| Error::new("path", "error.chooseLocalBackup"))?;
        let restored = backup::restore_zip(&archive)?;
        host.restored
            .lock()
            .unwrap()
            .insert(PathBuf::from(&restored.path));
        Ok(Some(restored))
    })
    .await
}

/// Opens a folder that `restore_backup` just created, so the user does not have to find it again.
#[tauri::command]
async fn open_restored(
    app: AppHandle,
    state: State<'_, Arc<Host>>,
    path: String,
) -> Result<Workspace> {
    let host = state.inner().clone();
    task(move || {
        let path = PathBuf::from(path);
        if !host.restored.lock().unwrap().contains(&path) {
            return Err(Error::new("path", "error.restoredFolderOnly"));
        }
        host.activate(&app, open_directory(path)?, None)
    })
    .await
}

const EXPORT_LIMIT: usize = 512 * 1024 * 1024;

#[derive(Serialize)]
struct ExportTarget {
    token: Uuid,
    path: String,
}

/// Asks where an export should go before any of it is rendered.
#[tauri::command]
async fn pick_export_target(
    app: AppHandle,
    state: State<'_, Arc<Host>>,
    default_name: String,
    extension: String,
    filter_name: String,
) -> Result<Option<ExportTarget>> {
    let host = state.inner().clone();
    task(move || {
        let Some(target) = app
            .dialog()
            .file()
            .set_title(dialog_text(&app, "common.export"))
            .set_file_name(default_name)
            .add_filter(&filter_name, &[extension.as_str()])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let dest = target
            .into_path()
            .map_err(|_| Error::new("path", "error.chooseLocalDestination"))?;
        let token = Uuid::new_v4();
        let mut exports = host.exports.lock().unwrap();
        if exports.len() >= 64 {
            exports.clear();
        }
        exports.insert(token, ExportGrant { path: dest.clone(), written: false });
        Ok(Some(ExportTarget {
            token,
            path: dest.to_string_lossy().into_owned(),
        }))
    })
    .await
}

fn expired_export() -> Error {
    Error::new("path", "error.exportTargetExpired")
}

fn write_granted_export(
    exports: &Mutex<HashMap<Uuid, ExportGrant>>,
    token: Uuid,
    bytes: &[u8],
) -> Result<PathBuf> {
    let dest = exports.lock().unwrap().get(&token)
        .filter(|grant| !grant.written)
        .map(|grant| grant.path.clone())
        .ok_or_else(expired_export)?;
    let parent = dest.parent().ok_or_else(|| Error::new("path", "error.invalidSavePath"))?;
    fs::create_dir_all(parent)?;
    let dir = files::root_handle(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(bytes)?;
    // Temporary files are private by default; an export is meant to be shared.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temp.as_file().set_permissions(fs::Permissions::from_mode(0o644))?;
    }
    temp.as_file().sync_all()?;
    {
        // Commit the file and consume the write grant under the same lock. A preparation
        // failure can be retried, even when a second caller was already preparing its bytes.
        let mut exports = exports.lock().unwrap();
        let grant = exports.get_mut(&token).filter(|grant| !grant.written).ok_or_else(expired_export)?;
        temp.persist(&grant.path).map_err(|error| error.error)?;
        grant.written = true;
    }
    files::sync_dir(&dir)?;
    Ok(dest)
}

/// Writes an export to the destination picked earlier. The window cannot name a path itself.
#[tauri::command]
async fn write_export_file(
    state: State<'_, Arc<Host>>,
    request: tauri::ipc::Request<'_>,
) -> Result<String> {
    let token = Uuid::parse_str(&header_text(&request, "x-export-token")?)
        .map_err(|_| expired_export())?;
    let bytes = match raw_body(&request, EXPORT_LIMIT) {
        Err(error) if error.code == "size" => {
            return Err(Error::new("size", "error.exportTooLarge"))
        }
        other => other?,
    };
    let host = state.inner().clone();
    task(move || Ok(write_granted_export(&host.exports, token, &bytes)?.to_string_lossy().into_owned())).await
}

#[tauri::command]
async fn reveal_export(app: AppHandle, state: State<'_, Arc<Host>>, token: String) -> Result<()> {
    let token = Uuid::parse_str(&token).map_err(|_| expired_export())?;
    let dest = state.exports.lock().unwrap().get(&token)
        .filter(|grant| grant.written)
        .map(|grant| grant.path.clone())
        .ok_or_else(expired_export)?;
    task(move || {
        fs::metadata(&dest)?;
        app.opener()
            .reveal_item_in_dir(dest)
            .map_err(|_| Error::new("reveal", "error.revealFailed"))
    })
    .await
}

#[tauri::command]
async fn orphan_images(state: State<'_, Arc<Host>>, session_id: Uuid) -> Result<Vec<String>> {
    let vault = state.vault(session_id)?;
    task(move || backup::list_orphan_images(&vault)).await
}

#[tauri::command]
async fn clean_orphan_images(
    state: State<'_, Arc<Host>>,
    session_id: Uuid,
    paths: Vec<String>,
) -> Result<u32> {
    let vault = state.vault(session_id)?;
    task(move || {
        let removed = backup::clean_orphan_images(&vault, &paths)?;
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
        return Err(Error::new("link", "error.browserLinkUnsupported"));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| Error::new("link", "error.browserUnavailable"))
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
            .map_err(|_| Error::new("reveal", "error.revealFailed"))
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
            .map_err(|_| Error::new("reveal", "error.revealFailed"))
    })
    .await
}

#[tauri::command]
fn set_window_theme(window: tauri::WebviewWindow, theme: Option<String>, caption_theme: Option<String>) -> Result<()> {
    let parsed = match theme.as_deref() {
        Some("light") => Some(tauri::Theme::Light),
        Some("dark") => Some(tauri::Theme::Dark),
        _ => None,
    };
    window.set_theme(parsed).map_err(|error| Error::new("window", "error.windowTheme").with_param("detail", error.to_string()))?;
    #[cfg(target_os = "windows")]
    if let Ok(hwnd) = window.hwnd() {
        use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CAPTION_COLOR, DWMWA_COLOR_DEFAULT, DWMWA_TEXT_COLOR};

        // COLORREF is 0x00bbggrr. Match the navigation surface in windows-workspace.css.
        let (background, text) = match caption_theme.as_deref() {
            Some("light") => (0x00f5f5f5, 0x001f1d1d),
            Some("dark") => (0x00262424, 0x00f7f5f5),
            _ => (DWMWA_COLOR_DEFAULT, DWMWA_COLOR_DEFAULT),
        };
        for (attribute, color) in [(DWMWA_CAPTION_COLOR, background), (DWMWA_TEXT_COLOR, text)] {
            // Older Windows versions leave the system colors in place when these attributes are unsupported.
            unsafe {
                DwmSetWindowAttribute(hwnd.0, attribute as u32, (&color as *const u32).cast(), std::mem::size_of::<u32>() as u32);
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = caption_theme;
    Ok(())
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
    result.map_err(|error| Error::new("window", "error.windowDrag").with_param("detail", error.to_string()))
}

const WINDOW_STATE: tauri_plugin_window_state::StateFlags =
    tauri_plugin_window_state::StateFlags::SIZE
        .union(tauri_plugin_window_state::StateFlags::POSITION)
        .union(tauri_plugin_window_state::StateFlags::MAXIMIZED);

#[tauri::command]
fn finish_close(app: AppHandle, state: State<'_, Arc<Host>>, restart: Option<bool>) {
    use tauri_plugin_window_state::AppHandleExt;
    state.closing.store(true, Ordering::Release);
    // The plugin also saves when the app exits; saving here does not rely on that.
    let _ = app.save_window_state(WINDOW_STATE);
    if restart == Some(true) {
        app.request_restart();
    } else {
        app.exit(0);
    }
}

#[tauri::command]
fn ack_close(state: State<'_, Arc<Host>>) {
    state.close_guard.ack();
}

/// Asks the window to save and close. A window that cannot answer must not hold the app open
/// for good, so after a few seconds of silence the user is offered a forced quit.
fn request_close(app: &AppHandle) {
    let host = app.state::<Arc<Host>>().inner().clone();
    // Arm the guard before emitting so an instant ack_close cannot be cleared afterwards.
    let start_watch = host.close_guard.begin();
    let _ = app.emit_to("main", "request-close", ());
    if !start_watch {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(4));
        if host.close_guard.is_silent(host.closing.load(Ordering::Acquire)) {
            use tauri_plugin_dialog::{MessageDialogButtons, MessageDialogKind};
            let locale = *app.state::<Mutex<Locale>>().lock().unwrap();
            let quit = app
                .dialog()
                .message(locale.text("native.unresponsive"))
                .title(locale.text("native.quit"))
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    locale.text("native.quitAnyway").to_owned(),
                    locale.text("native.keepWaiting").to_owned(),
                ))
                .blocking_show();
            if quit {
                host.closing.store(true, Ordering::Release);
                app.exit(0);
            }
        }
        host.close_guard.end_watch();
    });
}

fn dialog_text(app: &AppHandle, key: &str) -> &'static str {
    app.state::<Mutex<Locale>>().lock().unwrap().text(key)
}

#[tauri::command]
fn app_locale(state: State<'_, Mutex<Locale>>) -> &'static str {
    state.lock().unwrap().id()
}

fn commit_locale(
    current: &mut Locale,
    locale: Locale,
    install: impl FnOnce() -> Result<()>,
    restore: impl FnOnce() -> Result<()>,
    persist: impl FnOnce() -> Result<()>,
) -> Result<()> {
    if let Err(error) = install().and_then(|()| persist()) {
        return Err(match restore() {
            Ok(()) => error,
            Err(rollback) => error.with_cause(rollback),
        });
    }
    *current = locale;
    Ok(())
}

#[tauri::command]
fn set_locale(app: AppHandle, host: State<'_, Arc<Host>>, locale: Locale) -> Result<()> {
    let state = app.state::<Mutex<Locale>>();
    let mut current = state.lock().unwrap();
    let path = host.data.join(locale::PREFERENCE_FILE);
    let (temp, dir) = files::prepare_json(&path, &locale)?;
    let persist = || Ok(temp.persist(path).map_err(|error| error.error).map(|_| ())?);
    #[cfg(target_os = "windows")]
    commit_locale(&mut current, locale, || Ok(()), || Ok(()), persist)?;
    #[cfg(not(target_os = "windows"))]
    {
        let changed = *current != locale;
        let menu_error = |error: tauri::Error| Error::new("window", "error.menuUpdate").with_param("detail", error.to_string());
        let menu = changed.then(|| app_menu(&app, locale)).transpose().map_err(menu_error)?;
        let previous_menu = app.menu();
        commit_locale(
            &mut current,
            locale,
            || menu.map_or(Ok(()), |menu| app.set_menu(menu).map(|_| ()).map_err(menu_error)),
            || {
                if changed {
                    let restored = match previous_menu {
                        Some(menu) => app.set_menu(menu),
                        None => app.remove_menu(),
                    };
                    restored.map_err(menu_error)?;
                }
                Ok(())
            },
            persist,
        )?;
    }
    // The durable file is already visible after rename. On a later power loss the next
    // process reads whichever preference survived and uses it for both UI and menu.
    if let Err(error) = files::sync_dir(&dir) {
        eprintln!("language preference directory sync failed: {error:?}");
    }
    Ok(())
}

fn initial_locale(data: &Path) -> Locale {
    files::read_json(&data.join(locale::PREFERENCE_FILE))
        .unwrap_or(None)
        .unwrap_or_else(locale::system_locale)
}

#[cfg(not(target_os = "windows"))]
fn app_menu(app: &AppHandle, locale: Locale) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{AboutMetadata, Menu, SubmenuBuilder, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};

    let package = app.package_info();
    let bundle = &app.config().bundle;
    let about = AboutMetadata {
        name: Some(package.name.clone()),
        version: Some(package.version.to_string()),
        copyright: bundle.copyright.clone(),
        authors: bundle.publisher.clone().map(|publisher| vec![publisher]),
        ..Default::default()
    };

    #[cfg(target_os = "macos")]
    // Route Quit through the app so the WebView can save before exit.
    let quit = tauri::menu::MenuItem::with_id(
        app,
        "nolora-quit",
        locale.text("native.quit"),
        true,
        Some("CmdOrCtrl+Q"),
    )?;

    // The window handles MENU_ACTIONS accelerators so nested editors see those keys first.
    #[cfg(target_os = "macos")]
    let application = SubmenuBuilder::new(app, &package.name)
        .about_with_text(locale.text("native.about"), Some(about))
        .separator()
        .text("settings", locale.text("native.settings"))
        .separator()
        .services_with_text(locale.text("native.services"))
        .separator()
        .hide_with_text(locale.text("native.hide"))
        .hide_others_with_text(locale.text("native.hideOthers"))
        .separator()
        .item(&quit)
        .build()?;
    #[cfg(target_os = "macos")]
    let file = SubmenuBuilder::new(app, locale.text("native.file"))
        .text("new-note", locale.text("note.new"))
        .text("daily-note", locale.text("note.today"))
        .text("open-vault", locale.text("native.openLibrary"))
        .separator()
        .text("save", locale.text("common.save"))
        .separator()
        .text("export-pdf", locale.text("native.exportPdf"))
        .text("export-html", locale.text("native.exportHtml"))
        .text("history", locale.text("native.history"))
        .separator()
        .text("close-tab", locale.text("tab.close"))
        .text("reopen-tab", locale.text("tab.reopen"))
        .text("close-window", locale.text("native.closeWindow"))
        .build()?;
    let edit = SubmenuBuilder::new(app, locale.text("native.edit"))
        .undo_with_text(locale.text("common.undo"))
        .redo_with_text(locale.text("common.redo"))
        .separator()
        .cut_with_text(locale.text("common.cut"))
        .copy_with_text(locale.text("common.copy"))
        .paste_with_text(locale.text("common.paste"))
        .select_all_with_text(locale.text("common.selectAll"));
    #[cfg(target_os = "macos")]
    let edit = edit
        .separator()
        .text("find", locale.text("editor.findInNote"))
        .text("search", locale.text("search.notes"));
    let edit = edit.build()?;
    #[cfg(target_os = "macos")]
    let view = SubmenuBuilder::new(app, locale.text("native.view"))
        .text("toggle-sidebar", locale.text("native.toggleSidebar"))
        .text("toggle-source", locale.text("native.toggleSource"))
        .text("read-mode", locale.text("editor.readMode"))
        .text("outline", locale.text("editor.outline"))
        .text("focus-mode", locale.text("editor.focusMode"))
        .separator()
        .fullscreen_with_text(locale.text("native.fullscreen"))
        .build()?;
    #[cfg(target_os = "macos")]
    let go = SubmenuBuilder::new(app, locale.text("native.go"))
        .text("back", locale.text("nav.back"))
        .text("forward", locale.text("nav.forward"))
        .build()?;
    let window = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, locale.text("native.window"))
        .minimize_with_text(locale.text("native.minimize"))
        .maximize_with_text(locale.text("native.maximize"));
    #[cfg(target_os = "macos")]
    let window = window.separator().text("close-window", locale.text("native.closeWindow"));
    #[cfg(not(target_os = "macos"))]
    let window = window.close_window_with_text(locale.text("native.closeWindow"));
    let window = window.build()?;
    let help = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, locale.text("native.help"));
    #[cfg(not(target_os = "macos"))]
    let help = help.about_with_text(locale.text("native.about"), Some(about));
    let help = help.build()?;
    Menu::with_items(app, &[
        #[cfg(target_os = "macos")]
        &application,
        #[cfg(target_os = "macos")]
        &file,
        &edit,
        #[cfg(target_os = "macos")]
        &view,
        #[cfg(target_os = "macos")]
        &go,
        &window,
        &help,
    ])
}

/// Menu items that only tell the window what was chosen, as a `menu-action` event.
#[cfg(not(target_os = "windows"))]
const MENU_ACTIONS: [&str; 19] = [
    "settings", "new-note", "daily-note", "open-vault", "save", "export-pdf", "export-html",
    "find", "search", "toggle-sidebar", "toggle-source", "read-mode", "outline", "focus-mode",
    "back", "forward", "close-tab", "reopen-tab", "history",
];

pub fn run() {
    let builder = tauri::Builder::default()
        // Registered first: a second launch hands over to the running app here and exits.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(WINDOW_STATE)
                .build(),
        )
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(not(target_os = "windows"))]
    let builder = builder
        .menu(|app| {
            let initial = initial_locale(&app.path().app_data_dir()?);
            app.manage(Mutex::new(initial));
            app_menu(app, initial)
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "nolora-quit" => {
                if app.state::<Arc<Host>>().active.lock().unwrap().is_some() {
                    request_close(app);
                } else {
                    app.exit(0);
                }
            }
            "close-window" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
            }
            id if MENU_ACTIONS.contains(&id) => {
                let _ = app.emit_to("main", "menu-action", id);
            }
            _ => (),
        });
    let app = builder
        .setup(|app| {
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                extern "C" {
                    fn nolora_install_native_input(webview: *mut std::ffi::c_void);
                }
                let _ = window.with_webview(|webview| unsafe { nolora_install_native_input(webview.inner()) });
            }
            let data = app.path().app_data_dir()?;
            #[cfg(target_os = "windows")]
            app.manage(Mutex::new(initial_locale(&data)));
            let cache = app.path().app_cache_dir()?;
            app.manage(Arc::new(Host {
                data,
                cache,
                active: Mutex::new(None),
                switching: Mutex::new(()),
                closing: AtomicBool::new(false),
                exports: Mutex::new(HashMap::new()),
                restored: Mutex::new(HashSet::new()),
                close_guard: CloseGuard::default(),
            }));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let host = window.state::<Arc<Host>>();
                if !host.closing.load(Ordering::Acquire) && host.active.lock().unwrap().is_some() {
                    api.prevent_close();
                    request_close(window.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_locale,
            set_locale,
            restore_workspace,
            open_vault,
            close_vault,
            catalog,
            note_relations,
            search_notes,
            list_dir,
            refresh_library,
            read_doc,
            disk_revision,
            checkpoint_draft,
            save_doc,
            list_versions,
            read_version,
            confirm_save,
            list_drafts,
            resolve_draft,
            create_folder,
            change_folder,
            set_folder_order,
            rename_doc,
            move_doc,
            trash_doc,
            toggle_favorite,
            start_search,
            next_matches,
            cancel_search,
            render_preview,
            resolve_asset,
            asset_version,
            pick_local_image,
            save_image_asset,
            save_file_asset,
            open_asset,
            load_secret,
            store_secret,
            http_upload,
            fetch_remote_image,
            picgo_upload_temp,
            vault_stats,
            backup_vault,
            pick_backup_dir,
            backup_vault_to,
            restore_backup,
            open_restored,
            pick_export_target,
            write_export_file,
            reveal_export,
            orphan_images,
            clean_orphan_images,
            resolve_link,
            open_external,
            reveal_doc,
            reveal_folder,
            set_window_theme,
            drag_titlebar,
            finish_close,
            ack_close,
            crate::updater::update_info,
        ])
        .build(tauri::generate_context!())
        .expect("start Nolora desktop");
    app.run(|app, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let state = app.state::<Arc<Host>>();
            if !state.closing.load(Ordering::Acquire) && state.active.lock().unwrap().is_some() {
                api.prevent_exit();
                request_close(app);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_configuration_keeps_windows_native_frame_and_macos_overlay() {
        use tauri::utils::{config::{self, Config}, platform::Target, TitleBarStyle};

        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let config_for = |target| {
            let (value, _) = config::parse::read_from(target, root).unwrap();
            serde_json::from_value::<Config>(value).unwrap()
        };
        let windows = config_for(Target::Windows);
        let macos = config_for(Target::MacOS);
        let window = &windows.app.windows[0];
        let mac = &macos.app.windows[0];
        assert_eq!(window.label, "main");
        assert!(window.decorations && window.resizable && window.maximizable);
        assert!(window.minimizable && window.closable && !window.transparent);
        assert!(!window.hidden_title && window.window_effects.is_none());
        assert!(matches!(window.title_bar_style, TitleBarStyle::Visible));
        assert_eq!((window.min_width, window.min_height), (mac.min_width, mac.min_height));
        assert!(!window.drag_drop_enabled && !window.use_https_scheme);
        assert!(mac.transparent && mac.hidden_title && mac.window_effects.is_some());
        assert!(matches!(mac.title_bar_style, TitleBarStyle::Overlay));
    }

    #[test]
    fn remote_svg_validation_checks_the_document_and_its_root() {
        assert!(svg_image(br#"<?xml version="1.0"?><!-- note --><svg xmlns="http://www.w3.org/2000/svg"><g></g></svg>"#));
        assert!(svg_image(br#"<!DOCTYPE svg SYSTEM "svg.dtd"><svg xmlns="http://www.w3.org/2000/svg"/>"#));
        assert!(svg_image(br#"<s:svg xmlns:s="http://www.w3.org/2000/svg"><s:text>&amp;&#65;</s:text></s:svg>"#));
        for invalid in [
            b"not actually an image".as_slice(),
            b"<svg-but-not-an-image/>",
            b"<svg/>",
            br#"<svg xmlns="urn:other"/>"#,
            br#"<svg xmlns="http://www.w3.org/2000/svg"><g></svg>"#,
            br#"<svg xmlns="http://www.w3.org/2000/svg"/><svg/>"#,
            br#"<svg xmlns="http://www.w3.org/2000/svg">&undefined;</svg>"#,
            br#"<svg xmlns="http://www.w3.org/2000/svg"><g wrong="&undefined;"/></svg>"#,
            br#"<svg xmlns="http://www.w3.org/2000/svg">"#,
        ] {
            assert!(!svg_image(invalid));
        }
    }

    #[test]
    fn an_export_grant_survives_a_preparation_error_and_only_one_writer_can_commit_it() {
        let run = tempfile::tempdir().unwrap();
        let parent = run.path().join("destination");
        fs::write(&parent, "occupied").unwrap();
        let dest = parent.join("note.html");
        let token = Uuid::new_v4();
        let grants = Mutex::new(HashMap::from([(token, ExportGrant { path: dest.clone(), written: false })]));
        assert!(write_granted_export(&grants, token, b"unused").is_err());
        fs::remove_file(&parent).unwrap();
        let outcomes = std::thread::scope(|scope| {
            let a = scope.spawn(|| write_granted_export(&grants, token, b"first"));
            let b = scope.spawn(|| write_granted_export(&grants, token, b"second"));
            [a.join().unwrap(), b.join().unwrap()]
        });
        let written = if outcomes[0].is_ok() { b"first".as_slice() } else { b"second".as_slice() };
        assert_eq!(outcomes.iter().filter(|outcome| outcome.is_ok()).count(), 1);
        assert_eq!(outcomes.iter().find_map(|outcome| outcome.as_ref().err()).unwrap().message_key,
            "error.exportTargetExpired");
        assert_eq!(fs::read(dest).unwrap(), written);
    }

    #[test]
    fn a_menu_or_preference_error_preserves_the_previous_locale() {
        use std::cell::Cell;
        for fail_menu in [true, false] {
            let mut current = Locale::En;
            let menu = Cell::new(current);
            let preferred = Cell::new(current);
            let attempted_save = Cell::new(false);
            let event_error = || Error::new("test", "error.menuUpdate");
            let result = commit_locale(
                &mut current, Locale::Ja,
                || {
                    menu.set(Locale::Ja);
                    if fail_menu { Err(event_error()) } else { Ok(()) }
                },
                || {
                    menu.set(Locale::En);
                    Ok(())
                },
                || {
                    attempted_save.set(true);
                    Err(event_error())
                },
            );
            assert!(result.is_err());
            assert_eq!(attempted_save.get(), !fail_menu);
            assert_eq!((current, menu.get(), preferred.get()), (Locale::En, Locale::En, Locale::En));
            commit_locale(&mut current, Locale::Ja, || { menu.set(Locale::Ja); Ok(()) },
                || unreachable!(), || { preferred.set(Locale::Ja); Ok(()) }).unwrap();
            assert_eq!((current, menu.get(), preferred.get()), (Locale::Ja, Locale::Ja, Locale::Ja));
        }
    }

    proptest::proptest! {
        #![proptest_config(crate::tests::pbt::config(48))]

        #[test]
        fn r14_close_ack_survives_repeated_close_requests(
            cycles in 1usize..12,
            repeats in 1usize..80,
        ) {
            let guard = CloseGuard::default();
            for _ in 0..cycles {
                proptest::prop_assert!(guard.begin());
                proptest::prop_assert!(guard.is_silent(false));
                proptest::prop_assert!(!guard.is_silent(true));
                guard.ack();
                for _ in 0..repeats {
                    proptest::prop_assert!(!guard.begin());
                    proptest::prop_assert!(!guard.is_silent(false));
                }
                guard.end_watch();
            }
        }
    }

    #[test]
    fn close_guard_ignores_repeated_requests_after_ack() {
        let guard = CloseGuard::default();

        // First close starts the watch and clears `heard`.
        assert!(guard.begin());
        assert!(guard.is_silent(false));

        // Window acknowledges; a second close press before slow save finishes must NOT clear `heard`.
        guard.ack();
        assert!(!guard.begin());
        assert!(!guard.is_silent(false));
        guard.end_watch();

        // Once the watch window ends, a later close request starts a fresh wait.
        assert!(guard.begin());
        assert!(guard.is_silent(false));
        assert!(!guard.is_silent(true));
        guard.end_watch();
    }
}

#[cfg(test)]
mod persistence_invariants {
    use super::*;

    #[test]
    fn image_import_does_not_link_to_existing_different_data() {
        let run = tempfile::tempdir().unwrap();
        let vault = crate::tests::pbt::vault_at(run.path());
        let image = include_bytes!("../icons/32x32.png");
        let another = include_bytes!("../icons/128x128.png");
        let digest = files::hash(image);
        let assets = vault.root_path.join("assets");
        fs::create_dir(&assets).unwrap();
        fs::write(assets.join(format!("img-{}.png", &digest[..12])), another).unwrap();
        fs::create_dir(assets.join(format!("img-{}.png", &digest[..8]))).unwrap();
        let link = import_image_bytes(&vault, "note.md", image, None).unwrap();
        assert_eq!(fs::read(vault.root_path.join(link)).unwrap(), image);
        assert_eq!(fs::read(assets.join(format!("img-{}.png", &digest[..12]))).unwrap(), another);
        assert!(assets.join(format!("img-{}.png", &digest[..8])).is_dir());
        vault.retire();
        assert_eq!(import_image_bytes(&vault, "note.md", image, None).unwrap_err().code, "session");
    }

    #[test]
    fn image_import_rejects_an_incomplete_raster() {
        let run = tempfile::tempdir().unwrap();
        let vault = crate::tests::pbt::vault_at(run.path());
        let header = b"\x89PNG\r\n\x1a\n";
        assert_eq!(import_image_bytes(&vault, "note.md", header, None).unwrap_err().code, "format");
        assert!(!vault.root_path.join("assets").exists());
    }

    #[test]
    fn raster_validation_accepts_supported_formats() {
        let pixels = [32, 64, 96].repeat(16 * 8);
        let image = image::DynamicImage::ImageRgb8(image::RgbImage::from_raw(16, 8, pixels.clone()).unwrap());
        for format in [image::ImageFormat::Png, image::ImageFormat::Jpeg, image::ImageFormat::Gif,
            image::ImageFormat::WebP, image::ImageFormat::Bmp] {
            let mut encoded = std::io::Cursor::new(Vec::new());
            image.write_to(&mut encoded, format).unwrap();
            assert_eq!(markdown::validated_raster(encoded.get_ref()), Some(format.to_mime_type()));
        }
        let avif = oxideav_avif::encode_rgb8(16, 8, &pixels, &Default::default()).unwrap();
        assert_eq!(markdown::validated_raster(&avif), Some("image/avif"));
    }
}
