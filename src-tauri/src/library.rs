use crate::{
    documents::{Document, Documents},
    files::{self, Error, Result},
    markdown::{self, Structure},
    search::SearchSlot,
};
use cap_std::fs::Dir;
use notify::{EventKind, RecursiveMode, Watcher};
use redb::{Database, TableDefinition};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc, Mutex,
    },
    thread,
    time::{Duration, UNIX_EPOCH},
};
use uuid::Uuid;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    pub recent: Vec<String>,
    pub favorites: Vec<String>,
    pub last_path: Option<String>,
    pub draft_id: Option<Uuid>,
}

impl Preferences {
    pub fn relocate_folder(&mut self, folder: &str, to: Option<&str>) {
        for paths in [&mut self.favorites, &mut self.recent] {
            paths.retain_mut(|path| {
                let Some(suffix) = files::descendant_suffix(path, folder) else {
                    return true;
                };
                if let Some(destination) = to {
                    *path = format!("{destination}{suffix}");
                    true
                } else {
                    false
                }
            });
        }
        if let Some(suffix) = self
            .last_path
            .as_deref()
            .and_then(|path| files::descendant_suffix(path, folder))
        {
            self.last_path = to.map(|destination| format!("{destination}{suffix}"));
            self.draft_id = None;
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub path: String,
    pub modified: u64,
    #[serde(flatten)]
    pub structure: Structure,
    pub revision: Option<String>,
}

impl Note {
    fn fallback(path: String, modified: u64) -> Self {
        Self {
            path,
            modified,
            structure: Structure::default(),
            revision: None,
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub notes: Vec<Note>,
    pub folders: Vec<String>,
    pub indexing: bool,
    pub skipped: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryPage {
    pub notes: Vec<Note>,
    pub folders: Vec<String>,
    pub next: Option<usize>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    pub vault_id: Uuid,
    pub session_id: Uuid,
    pub name: String,
    pub path: String,
    pub writable: bool,
    pub preferences: Preferences,
}

pub struct Vault {
    pub root: Dir,
    pub root_path: PathBuf,
    pub id: Uuid,
    pub session: Uuid,
    pub identity: String,
    pub live: AtomicBool,
    pub documents: Mutex<Documents>,
    pub search: SearchSlot,
    pub search_work: Mutex<()>,
    pub catalog: Mutex<Catalog>,
    pub preferences: Mutex<Preferences>,
    metadata: PathBuf,
    cache: PathBuf,
    writer: Mutex<Option<fs::File>>,
    updates: SyncSender<()>,
}

impl Vault {
    pub fn new(
        root_path: PathBuf,
        root: Dir,
        identity: String,
        id: Uuid,
        data: &Path,
        cache: &Path,
    ) -> Result<(Arc<Self>, Receiver<()>)> {
        let writer = files::lock_directory(data, &identity)?;
        let metadata = data.join("libraries").join(id.to_string());
        let preferences = files::read_json(&metadata.join("preferences.json"))?.unwrap_or_default();
        let (updates, receiver) = mpsc::sync_channel(1);
        Ok((
            Arc::new(Self {
                root,
                root_path,
                id,
                session: Uuid::new_v4(),
                identity,
                live: AtomicBool::new(true),
                documents: Mutex::new(Documents::new(metadata.join("drafts"))),
                search: SearchSlot::default(),
                search_work: Mutex::new(()),
                catalog: Mutex::new(Catalog {
                    indexing: true,
                    ..Catalog::default()
                }),
                preferences: Mutex::new(preferences),
                metadata,
                cache: cache.join(format!("{id}.redb")),
                writer: Mutex::new(writer),
                updates,
            }),
            receiver,
        ))
    }

    pub fn running(&self) -> bool {
        self.live.load(Ordering::Acquire)
    }
    pub fn writable(&self) -> bool {
        self.writer.lock().unwrap().is_some()
    }

    pub fn retire(&self) {
        let _documents = self.documents.lock().unwrap();
        self.live.store(false, Ordering::Release);
        self.search.cancel(None);
        self.writer.lock().unwrap().take();
        self.refresh();
    }

    pub fn require_live(&self) -> Result<()> {
        if self.running() {
            Ok(())
        } else {
            Err(Error::new("session", "工作区已切换"))
        }
    }

    pub fn require_writer(&self) -> Result<()> {
        self.require_live()?;
        if self.writable() {
            Ok(())
        } else {
            Err(Error::new("locked", "另一窗口正在写入这个笔记库"))
        }
    }

    pub fn info(&self) -> VaultInfo {
        VaultInfo {
            vault_id: self.id,
            session_id: self.session,
            name: self.root_path.file_name().map_or_else(
                || "笔记库".to_owned(),
                |name| name.to_string_lossy().into_owned(),
            ),
            path: self.root_path.to_string_lossy().into_owned(),
            writable: self.writable(),
            preferences: self.preferences.lock().unwrap().clone(),
        }
    }

    pub fn set_preferences(&self, update: impl FnOnce(&mut Preferences)) -> Result<Preferences> {
        let mut preferences = self.preferences.lock().unwrap();
        let mut next = preferences.clone();
        update(&mut next);
        if self.writable() {
            files::atomic_json(&self.metadata.join("preferences.json"), &next)?;
        }
        *preferences = next.clone();
        Ok(next)
    }

    pub fn remember(&self, doc: &Document) -> Result<()> {
        self.set_preferences(|preferences| {
            preferences.last_path = Some(doc.path.clone());
            preferences.draft_id = Some(doc.draft_id);
            preferences.recent.retain(|path| path != &doc.path);
            preferences.recent.insert(0, doc.path.clone());
            preferences.recent.truncate(80);
        })?;
        Ok(())
    }

    pub fn refresh(&self) {
        let _ = self.updates.try_send(());
    }

    pub fn list_dir(&self, path: &str, after: usize) -> Result<DirectoryPage> {
        let dir = files::dir_at(&self.root, path)?;
        let (entries, _) = files::entries(&dir, path)?;
        let mut page = DirectoryPage {
            notes: vec![],
            folders: vec![],
            next: None,
        };
        for entry in entries.iter().skip(after).take(100) {
            if entry.is_dir {
                page.folders.push(entry.path.clone());
            } else {
                let (time, _) = stamp(&dir, &entry.path).unwrap_or_default();
                page.notes
                    .push(Note::fallback(entry.path.clone(), time / 1_000_000));
            }
        }
        if entries.len() > after.saturating_add(100) {
            page.next = Some(after + 100);
        }
        Ok(page)
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Location {
    pub id: Uuid,
    pub identity: String,
    pub path: PathBuf,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Settings {
    pub active: Option<Uuid>,
    pub locations: Vec<Location>,
}

impl Settings {
    pub fn path(data: &Path) -> PathBuf {
        data.join("libraries.json")
    }
}

type Stamp = (u64, u64);

fn stamp(dir: &Dir, path: &str) -> Result<Stamp> {
    let meta = files::normal_metadata(dir, files::basename(path))?;
    let modified = meta
        .modified()?
        .into_std()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    Ok((modified.as_nanos() as u64, meta.len()))
}

const METADATA: TableDefinition<&str, &[u8]> = TableDefinition::new("markdown-structure-v1");

#[derive(Deserialize, Serialize)]
struct Cached {
    note: Note,
    stamp: Stamp,
}

fn read_cache(db: &Database) -> Option<HashMap<String, Cached>> {
    let read = db.begin_read().ok()?;
    let table = read.open_table(METADATA).ok()?;
    let value = table.get("entries").ok()??;
    serde_json::from_slice(value.value()).ok()
}

fn write_cache(
    db: &Database,
    entries: &HashMap<String, Cached>,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let tx = db.begin_write()?;
    {
        tx.open_table(METADATA)?
            .insert("entries", serde_json::to_vec(entries)?.as_slice())?;
    }
    tx.commit()?;
    Ok(())
}

pub fn walk(
    root: &Dir,
    mut live: impl FnMut() -> bool,
    mut visit: impl FnMut(&Dir, files::Entry),
) -> u32 {
    let mut directories = vec![String::new()];
    let mut skipped = 0;
    while let Some(path) = directories.pop() {
        if !live() {
            break;
        }
        match files::dir_at(root, &path).and_then(|dir| {
            files::entries(&dir, &path).map(|(entries, skipped)| (dir, entries, skipped))
        }) {
            Ok((dir, entries, failures)) => {
                skipped += failures;
                for entry in entries {
                    if !live() {
                        return skipped;
                    }
                    if entry.is_dir {
                        directories.push(entry.path.clone());
                    }
                    visit(&dir, entry);
                }
            }
            Err(_) => skipped += 1,
        }
    }
    skipped
}

fn scan(
    vault: &Vault,
    mut before: HashMap<String, Cached>,
) -> Option<(Catalog, HashMap<String, Cached>)> {
    let mut catalog = Catalog::default();
    let mut current = HashMap::new();
    let failures = walk(
        &vault.root,
        || vault.running(),
        |dir, entry| {
            if entry.is_dir {
                catalog.folders.push(entry.path);
                return;
            }
            let path = entry.path;
            let Ok(stamp) = stamp(dir, &path) else {
                catalog.skipped += 1;
                return;
            };
            let cached = before.remove(&path).filter(|cached| cached.stamp == stamp);
            let cached = cached.unwrap_or_else(|| {
                let mut note = Note::fallback(path.clone(), stamp.0 / 1_000_000);
                match files::read_bytes(
                    dir,
                    files::basename(&path),
                    crate::documents::DOCUMENT_LIMIT,
                )
                .and_then(|bytes| crate::documents::decode(&bytes).map(|(text, _)| (bytes, text)))
                {
                    Ok((bytes, text)) => {
                        note.revision = Some(files::hash(&bytes));
                        note.structure = markdown::parse_structure(&text);
                    }
                    Err(_) => catalog.skipped += 1,
                }
                Cached { note, stamp }
            });
            catalog.notes.push(cached.note.clone());
            if cached.note.revision.is_some() {
                current.insert(path, cached);
            }
        },
    );
    if !vault.running() {
        return None;
    }
    catalog.skipped += failures;
    catalog.folders.sort();
    catalog.notes.sort_by(|a, b| {
        b.modified
            .cmp(&a.modified)
            .then_with(|| a.path.cmp(&b.path))
    });
    Some((catalog, current))
}

pub fn start_index(
    vault: &Arc<Vault>,
    receiver: Receiver<()>,
    changed: impl Fn(Uuid) + Send + 'static,
) {
    let weak = Arc::downgrade(vault);
    thread::spawn(move || {
        let Some(first) = weak.upgrade() else { return };
        let sender = first.updates.clone();
        let mut watcher =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                if !matches!(event, Ok(ref event) if matches!(event.kind, EventKind::Access(_))) {
                    let _ = sender.try_send(());
                }
            })
            .ok();
        if let Some(handle) = &mut watcher {
            if handle
                .watch(&first.root_path, RecursiveMode::Recursive)
                .is_err()
            {
                watcher = None;
            }
        }
        let cache = first.cache.clone();
        let database = first
            .writable()
            .then(|| {
                fs::create_dir_all(cache.parent().unwrap()).ok()?;
                match Database::create(&cache) {
                    Ok(db) => Some(db),
                    Err(
                        redb::DatabaseError::UpgradeRequired(_)
                        | redb::DatabaseError::RepairAborted
                        | redb::DatabaseError::Storage(redb::StorageError::Corrupted(_)),
                    ) => {
                        fs::remove_file(&cache).ok()?;
                        Database::create(&cache).ok()
                    }
                    Err(_) => None,
                }
            })
            .flatten();
        let mut entries = database.as_ref().and_then(read_cache).unwrap_or_default();
        drop(first);
        loop {
            let Some(vault) = weak.upgrade().filter(|vault| vault.running()) else {
                break;
            };
            let Some((catalog, after)) = scan(&vault, entries) else {
                break;
            };
            entries = after;
            *vault.catalog.lock().unwrap() = catalog;
            changed(vault.session);
            if let Some(db) = &database {
                let _ = write_cache(db, &entries);
            }
            drop(vault);
            // Bounded notifications collapse external changes to one reconciliation.
            let timeout = if watcher.is_some() {
                Duration::from_secs(120)
            } else {
                Duration::from_secs(8)
            };
            let _ = receiver.recv_timeout(timeout);
            if weak.strong_count() == 0 {
                break;
            }
            thread::sleep(Duration::from_millis(120));
            while receiver.try_recv().is_ok() {}
        }
    });
}
