use crate::{
    documents::{Document, Documents},
    files::{self, Error, Result},
    history::History,
    markdown::{self, Structure},
    search::SearchSlot,
};
use cap_std::fs::Dir;
use notify::{event::ModifyKind, EventKind, RecursiveMode, Watcher};
use redb::{Database, ReadableTable, TableDefinition};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant, UNIX_EPOCH},
};
use uuid::Uuid;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    pub recent: Vec<String>,
    pub favorites: Vec<String>,
    pub last_path: Option<String>,
    pub draft_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folder_order: Vec<String>,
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
        self.folder_order.retain_mut(|path| {
            let suffix = files::descendant_suffix(path, folder)
                .or_else(|| (path == folder).then_some(""));
            let Some(suffix) = suffix else { return true };
            let Some(destination) = to else { return false };
            *path = format!("{destination}{suffix}");
            true
        });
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

#[derive(Clone, Deserialize, PartialEq, Serialize)]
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

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub generation: u64,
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
    pub history: History,
    /// Hidden files found in the library that may hold the only copy of some text.
    pub leftovers: AtomicU32,
    pub search: SearchSlot,
    pub search_work: Mutex<()>,
    pub catalog: Mutex<Catalog>,
    pub preferences: Mutex<Preferences>,
    metadata: PathBuf,
    cache: PathBuf,
    writer: Mutex<Option<fs::File>>,
    updates: SyncSender<()>,
    pending: Mutex<Pending>,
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
        let preferences = files::read_json_or_default(&metadata.join("preferences.json"))?;
        let history = History::new(metadata.join("history"));
        let (updates, receiver) = mpsc::sync_channel(1);
        Ok((
            Arc::new(Self {
                root,
                root_path,
                id,
                session: Uuid::new_v4(),
                identity,
                live: AtomicBool::new(true),
                documents: Mutex::new(Documents::new(metadata.join("drafts"), history.clone())),
                history,
                leftovers: AtomicU32::new(0),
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
                pending: Mutex::new(Pending::default()),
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
            Err(Error::new("session", "error.sessionChanged"))
        }
    }

    pub fn require_writer(&self) -> Result<()> {
        self.require_live()?;
        if self.writable() {
            Ok(())
        } else {
            Err(Error::new("locked", "error.libraryLocked"))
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

    /// Notes where this library lives next to its drafts, so that the list of libraries can be
    /// rebuilt, with the same ids, if it is ever lost.
    pub fn note_location(&self) {
        if !self.writable() {
            return;
        }
        let path = self.metadata.join("location.json");
        let location = Location {
            id: self.id,
            identity: self.identity.clone(),
            path: self.root_path.clone(),
        };
        if files::read_json(&path).ok().flatten() != Some(location.clone()) {
            let _ = files::atomic_json(&path, &location);
        }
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
        self.pending.lock().unwrap().full = true;
        let _ = self.updates.try_send(());
    }

    pub fn refresh_note(&self, path: String) {
        self.pending.lock().unwrap().notes.insert(path);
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

#[derive(Clone, Deserialize, PartialEq, Serialize)]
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

    /// A damaged list is set aside and rebuilt from what each library recorded about itself.
    pub fn load(data: &Path) -> Result<Self> {
        let path = Self::path(data);
        match files::read_json(&path) {
            Ok(settings) => Ok(settings.unwrap_or_default()),
            Err(error) if error.code == "record" => {
                files::quarantine(&path);
                let mut settings = Self::default();
                for entry in fs::read_dir(data.join("libraries")).into_iter().flatten().flatten() {
                    let location: Option<Location> =
                        files::read_json(&entry.path().join("location.json")).ok().flatten();
                    settings.locations.extend(location.filter(|location| {
                        entry.file_name().to_str() == Some(&location.id.to_string())
                    }));
                }
                Ok(settings)
            }
            Err(error) => Err(error),
        }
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

const METADATA: TableDefinition<&str, &[u8]> = TableDefinition::new("markdown-notes-v3");
// Structures cached before inline tags were collected. They are dropped, not migrated.
const OUTDATED: [TableDefinition<&str, &[u8]>; 2] = [
    TableDefinition::new("markdown-notes-v2"),
    TableDefinition::new("markdown-structure-v1"),
];

#[derive(Deserialize, Serialize)]
struct Cached {
    note: Note,
    stamp: Stamp,
}

fn read_cache(db: &Database) -> Option<HashMap<String, Cached>> {
    let read = db.begin_read().ok()?;
    let table = read.open_table(METADATA).ok()?;
    table
        .iter()
        .ok()?
        .map(|row| {
            let (path, value) = row.ok()?;
            Some((
                path.value().to_owned(),
                serde_json::from_slice(value.value()).ok()?,
            ))
        })
        .collect()
}

fn write_cache<'a>(
    db: &Database,
    reset: bool,
    entries: impl IntoIterator<Item = &'a Cached>,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let tx = db.begin_write()?;
    if reset {
        tx.delete_table(METADATA)?;
        for table in OUTDATED {
            tx.delete_table(table)?;
        }
    }
    {
        let mut table = tx.open_table(METADATA)?;
        for entry in entries {
            table.insert(
                entry.note.path.as_str(),
                serde_json::to_vec(entry)?.as_slice(),
            )?;
        }
    }
    tx.commit()?;
    Ok(())
}

fn read_note(dir: &Dir, path: &str, stamp: Stamp) -> Cached {
    let mut note = Note::fallback(path.to_owned(), stamp.0 / 1_000_000);
    if let Ok(bytes) =
        files::read_bytes(dir, files::basename(path), crate::documents::DOCUMENT_LIMIT)
    {
        if let Ok((text, _)) = crate::documents::decode_any(&bytes) {
            note.revision = Some(files::hash(&bytes));
            note.structure = markdown::parse_structure(&text);
        }
    }
    Cached { note, stamp }
}

fn note_order(a: &Note, b: &Note) -> std::cmp::Ordering {
    b.modified
        .cmp(&a.modified)
        .then_with(|| a.path.cmp(&b.path))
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

/// Whether a watcher event can change what the catalog shows. Saves, drafts and attachments
/// touch hidden names and non-Markdown files, none of which the catalog lists.
fn affects_catalog(event: &notify::Event, root: &Path) -> bool {
    if matches!(event.kind, EventKind::Access(_)) {
        return false;
    }
    let removed_or_renamed = matches!(
        event.kind,
        EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
    );
    event.paths.is_empty()
        || event.paths.iter().any(|path| {
            let Ok(inside) = path.strip_prefix(root) else {
                return true;
            };
            let listed = inside
                .components()
                .all(|part| part.as_os_str().to_str().is_none_or(files::eligible_name));
            listed
                && match path.extension() {
                    None => true,
                    Some(extension) => {
                        extension.eq_ignore_ascii_case("md")
                            || path.is_dir()
                            || (removed_or_renamed && !path.exists())
                    }
                }
        })
}

// The third value says whether the structure cache differs from what was loaded.
fn scan(
    vault: &Vault,
    mut before: HashMap<String, Cached>,
) -> Option<(Catalog, HashMap<String, Cached>, bool)> {
    let mut catalog = Catalog::default();
    let mut current = HashMap::new();
    let mut reread = false;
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
                let entry = read_note(dir, &path, stamp);
                if entry.note.revision.is_some() {
                    reread = true;
                } else {
                    catalog.skipped += 1;
                }
                entry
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
    catalog.notes.sort_by(note_order);
    // Whatever is left in `before` was deleted, moved or changed since the cache was written.
    let stale = reread || !before.is_empty();
    Some((catalog, current, stale))
}

const LEFTOVER_AGE: Duration = Duration::from_secs(24 * 60 * 60);

/// Clears what interrupted saves, pastes and trash moves left in the library more than a day
/// ago. Returns how many hidden files it kept because they may be the only copy of some text.
fn sweep(vault: &Vault) -> u32 {
    let mut kept = 0;
    let mut directories = vec![String::new()];
    while let Some(path) = directories.pop() {
        if !vault.running() {
            break;
        }
        let Ok(dir) = files::dir_at(&vault.root, &path) else {
            continue;
        };
        let Ok(entries) = dir.entries() else { continue };
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let is_dir = entry.file_type().is_ok_and(|kind| kind.is_dir());
            // An aside file of an interrupted fallback swap may hold a note's only copy.
            if name.starts_with(".nolora-") && name.ends_with(".swap") {
                kept += 1;
                continue;
            }
            let leftover = name
                .strip_prefix(".nolora-")
                .and_then(|rest| rest.rsplit_once('.'))
                .filter(|(id, _)| Uuid::parse_str(id).is_ok())
                .map(|(_, kind)| kind);
            if let Some(kind) = leftover {
                kept += u32::from(keeps_leftover(vault, &dir, &name, kind));
            } else if is_dir && files::eligible_name(&name) {
                directories.push(files::join(&path, &name));
            }
        }
    }
    kept
}

// Removes one old leftover when nothing can depend on it. True when it was kept as possible
// user content; false when it is gone, still in use or too recent to judge.
fn keeps_leftover(vault: &Vault, dir: &Dir, name: &str, kind: &str) -> bool {
    let Ok(meta) = dir.symlink_metadata(name) else {
        return false;
    };
    let old = meta
        .modified()
        .ok()
        .and_then(|time| time.into_std().elapsed().ok())
        .is_some_and(|age| age > LEFTOVER_AGE);
    if !old {
        return false;
    }
    match kind {
        // A staged copy of bytes that were pasted or picked and never linked from a note.
        "img" if meta.is_file() => {
            let _ = dir.remove_file(name);
            false
        }
        // The staging folder of a trash move. One that still holds the note cannot be removed.
        "trash" if meta.is_dir() => dir.remove_dir(name).is_err(),
        "trash" => true,
        "write" | "backup" if meta.is_file() => {
            // Saves hold this lock from the pending record to its end, so the answer is current.
            let documents = vault.documents.lock().unwrap();
            match documents.pending_names() {
                Some(names) if names.contains(name) => false,
                // No record explains the file. It goes only when it is empty or a note beside
                // it has the same bytes; anything else may be text a save displaced.
                Some(_) if meta.len() == 0 || duplicates_a_note(dir, name, meta.len()) => {
                    let _ = dir.remove_file(name);
                    false
                }
                _ => true,
            }
        }
        _ => false,
    }
}

fn duplicates_a_note(dir: &Dir, name: &str, size: u64) -> bool {
    let Ok(Some(revision)) = files::revision(dir, name) else {
        return false;
    };
    files::entries(dir, "").is_ok_and(|(entries, _)| {
        entries.iter().filter(|entry| !entry.is_dir).any(|entry| {
            files::normal_metadata(dir, &entry.path).is_ok_and(|meta| meta.len() == size)
                && files::revision(dir, &entry.path).ok().flatten().as_ref() == Some(&revision)
        })
    })
}

#[derive(Default)]
struct Pending {
    full: bool,
    notes: HashSet<String>,
    assets: HashSet<String>,
}

impl Pending {
    fn record(&mut self, event: &notify::Event, root: &Path) {
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        let relevant = affects_catalog(event, root);
        if event.paths.is_empty() || event.need_rescan() {
            self.full = true;
        }
        for path in &event.paths {
            let Some(relative) = path.strip_prefix(root).ok().and_then(Path::to_str) else {
                self.full = true;
                continue;
            };
            let relative = relative.replace(std::path::MAIN_SEPARATOR, "/");
            if !relative.is_empty() && files::validate_path(&relative).is_err() {
                continue;
            }
            if crate::backup::is_image_name(&relative) {
                self.assets.insert(relative.clone());
            }
            if files::markdown_name(&relative) {
                self.notes.insert(relative);
            } else if relevant && (path.is_dir() || !path.exists() || relative.is_empty()) {
                self.full = true;
            }
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteUpdate {
    pub session_id: Uuid,
    pub generation: u64,
    pub index: usize,
    pub note: Note,
}

pub enum IndexEvent {
    Library(Uuid),
    Note(NoteUpdate),
    Assets(Uuid, Vec<String>),
}

// Folder changes, new paths and unreadable notes need a scan to reconcile folders and skipped counts.
fn update_note(
    vault: &Vault,
    entries: &mut HashMap<String, Cached>,
    path: &str,
) -> Option<Option<NoteUpdate>> {
    let old = entries.get(path)?;
    let dir = files::note_parent(&vault.root, path).ok()?;
    let current = stamp(&dir, path).ok()?;
    if old.stamp == current {
        return Some(None);
    }
    let entry = read_note(&dir, path, current);
    entry.note.revision.as_ref()?;
    let mut catalog = vault.catalog.lock().unwrap();
    let prior = catalog
        .notes
        .binary_search_by(|item| note_order(item, &old.note))
        .ok()?;
    catalog.notes.remove(prior);
    let index = catalog
        .notes
        .partition_point(|item| note_order(item, &entry.note).is_lt());
    catalog.notes.insert(index, entry.note.clone());
    catalog.generation += 1;
    let event = NoteUpdate {
        session_id: vault.session,
        generation: catalog.generation,
        index,
        note: entry.note.clone(),
    };
    entries.insert(path.to_owned(), entry);
    Some(Some(event))
}

pub fn start_index(
    vault: &Arc<Vault>,
    receiver: Receiver<()>,
    changed: impl Fn(IndexEvent) + Send + 'static,
) {
    let weak = Arc::downgrade(vault);
    thread::spawn(move || {
        let Some(first) = weak.upgrade() else { return };
        let watching = weak.clone();
        let watched = first.root_path.clone();
        let mut watcher =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                let Some(vault) = watching.upgrade() else {
                    return;
                };
                let mut pending = vault.pending.lock().unwrap();
                match event {
                    Ok(event) => pending.record(&event, &watched),
                    Err(_) => pending.full = true,
                }
                if pending.full || !pending.notes.is_empty() || !pending.assets.is_empty() {
                    let _ = vault.updates.try_send(());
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
                let mut opened = Database::create(&cache);
                // The folder was reopened at a new path and the retired session has yet to let go.
                for _ in 0..20 {
                    if !matches!(opened, Err(redb::DatabaseError::DatabaseAlreadyOpen)) {
                        break;
                    }
                    thread::sleep(Duration::from_millis(50));
                    opened = Database::create(&cache);
                }
                match opened {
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
        if first.writable() {
            let sweeping = weak.clone();
            thread::spawn(move || {
                if let Some(vault) = sweeping.upgrade() {
                    vault.leftovers.store(sweep(&vault), Ordering::Release);
                }
            });
        }
        drop(first);
        let mut reconcile = true;
        loop {
            let Some(vault) = weak.upgrade().filter(|vault| vault.running()) else {
                break;
            };
            let pending = std::mem::take(&mut *vault.pending.lock().unwrap());
            if !pending.assets.is_empty() {
                changed(IndexEvent::Assets(
                    vault.session,
                    pending.assets.into_iter().collect(),
                ));
            }
            reconcile |= pending.full || pending.notes.len() > 64;
            if !reconcile {
                let mut written = Vec::new();
                for path in &pending.notes {
                    match update_note(&vault, &mut entries, path) {
                        Some(Some(update)) => {
                            changed(IndexEvent::Note(update));
                            written.push(path);
                        }
                        Some(None) => (),
                        None => {
                            reconcile = true;
                        }
                    }
                }
                if !written.is_empty() {
                    if let Some(db) = &database {
                        let _ = write_cache(
                            db,
                            false,
                            written.into_iter().filter_map(|path| entries.get(path)),
                        );
                    }
                }
            }
            if reconcile {
                let Some((mut catalog, after, stale)) = scan(&vault, entries) else {
                    break;
                };
                entries = after;
                let mut shown = vault.catalog.lock().unwrap();
                catalog.generation = shown.generation;
                let differs = *shown != catalog;
                if differs {
                    catalog.generation += 1;
                    *shown = catalog;
                }
                drop(shown);
                if differs {
                    changed(IndexEvent::Library(vault.session));
                }
                if stale {
                    if let Some(db) = &database {
                        let _ = write_cache(db, true, entries.values());
                    }
                }
            }
            drop(vault);
            let timeout = Duration::from_secs(if watcher.is_some() { 120 } else { 8 });
            reconcile = match receiver.recv_timeout(timeout) {
                Ok(()) => {
                    // An atomic save generates both filesystem events and a confirmation. Let the
                    // document finish syncing before the index starts its own cache transaction.
                    // A sync client or a checkout keeps the events coming: wait for a pause, up
                    // to half a second, so a burst costs one pass over the library, not several.
                    let burst = Instant::now();
                    loop {
                        thread::sleep(Duration::from_millis(32));
                        let mut more = false;
                        while receiver.try_recv().is_ok() {
                            more = true;
                        }
                        if !more || burst.elapsed() >= Duration::from_millis(500) {
                            break;
                        }
                    }
                    false
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if watcher.is_none() {
                        if let Some(vault) = weak.upgrade() {
                            changed(IndexEvent::Assets(vault.session, Vec::new()));
                        }
                    }
                    true
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            };
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, ModifyKind, RemoveKind};

    fn event(kind: EventKind, paths: Vec<PathBuf>) -> notify::Event {
        notify::Event {
            kind,
            paths,
            attrs: Default::default(),
        }
    }

    #[test]
    fn saves_update_one_sorted_row_and_persist_one_cache_entry() {
        let run = tempfile::tempdir().unwrap();
        let path = run.path().join("vault");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("a.md"), "# A").unwrap();
        fs::write(path.join("b.md"), "# B").unwrap();
        let root = files::root_handle(&path).unwrap();
        let identity = files::directory_identity(&root, &path).unwrap();
        let (vault, _wake) = Vault::new(
            path.clone(),
            root,
            identity,
            Uuid::new_v4(),
            &run.path().join("data"),
            &run.path().join("cache"),
        )
        .unwrap();
        let (catalog, mut entries, _) = scan(&vault, HashMap::new()).unwrap();
        *vault.catalog.lock().unwrap() = catalog;
        let db = Database::create(run.path().join("cache.redb")).unwrap();
        let old = db.begin_write().unwrap();
        for table in OUTDATED {
            old.open_table(table).unwrap().insert("entries", b"{}".as_slice()).unwrap();
        }
        old.commit().unwrap();
        // Structures cached by an earlier version are rebuilt, and their tables dropped.
        assert!(read_cache(&db).is_none());
        write_cache(&db, true, entries.values()).unwrap();
        let read = db.begin_read().unwrap();
        assert!(OUTDATED.into_iter().all(|table| read.open_table(table).is_err()));
        drop(read);
        fs::write(path.join("a.md"), "# New title\n#tag").unwrap();
        let delta = update_note(&vault, &mut entries, "a.md").unwrap().unwrap();
        assert_eq!(delta.note.path, "a.md");
        assert_eq!(delta.note.structure.tags, ["tag"]);
        assert_eq!(delta.generation, 1);
        assert_eq!(
            vault.catalog.lock().unwrap().notes[delta.index].path,
            "a.md"
        );
        assert!(update_note(&vault, &mut entries, "a.md").unwrap().is_none());
        write_cache(&db, false, [entries.get("a.md").unwrap()]).unwrap();
        let cached = read_cache(&db).unwrap();
        assert_eq!(cached.len(), 2);
        assert!(cached["a.md"].note == delta.note && cached["b.md"].note == entries["b.md"].note);
        fs::remove_file(path.join("a.md")).unwrap();
        assert!(update_note(&vault, &mut entries, "a.md").is_none());
    }

    #[test]
    fn sweep_clears_old_leftovers_and_keeps_what_may_be_text() {
        let run = tempfile::tempdir().unwrap();
        let path = fs::canonicalize(run.path()).unwrap().join("vault");
        fs::create_dir_all(path.join("子")).unwrap();
        fs::write(path.join("子/笔记.md"), "正文").unwrap();
        let root = files::root_handle(&path).unwrap();
        let identity = files::directory_identity(&root, &path).unwrap();
        let (vault, _wake) = Vault::new(
            path.clone(),
            root,
            identity,
            Uuid::new_v4(),
            &run.path().join("data"),
            &run.path().join("cache"),
        )
        .unwrap();
        let old = std::time::SystemTime::now() - Duration::from_secs(48 * 60 * 60);
        let leftover = |name: &str, bytes: Option<&[u8]>| {
            let file = path.join("子").join(name);
            match bytes {
                Some(bytes) => fs::write(&file, bytes).unwrap(),
                None => fs::create_dir(&file).unwrap(),
            }
            fs::File::open(&file).unwrap().set_modified(old).unwrap();
            file
        };
        let name = |kind: &str| files::hidden_name(Uuid::new_v4(), kind);
        let image = leftover(&name("img"), Some(b"png"));
        let empty = leftover(&name("trash"), None);
        let duplicate = leftover(&name("write"), Some("正文".as_bytes()));
        let unknown = leftover(&name("write"), Some("可能是唯一的一份".as_bytes()));
        let holding = leftover(&name("trash"), None);
        fs::write(holding.join("被移走.md"), "x").unwrap();
        fs::File::open(&holding).unwrap().set_modified(old).unwrap();
        let recent = path.join("子").join(name("img"));
        fs::write(&recent, "new").unwrap();

        assert_eq!(sweep(&vault), 2);
        assert!(!image.exists() && !empty.exists() && !duplicate.exists());
        assert!(unknown.exists() && holding.join("被移走.md").exists() && recent.exists());
        assert!(path.join("子/笔记.md").exists());
    }

    #[test]
    fn watcher_catches_deleted_dotted_folders_and_ignores_noise() {
        let run = tempfile::tempdir().unwrap();
        let root = run.path();
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::write(root.join("assets/a.png"), b"png").unwrap();

        // Removing or renaming a non-existent folder whose name contains a dot must still trigger a rescan.
        assert!(affects_catalog(
            &event(EventKind::Remove(RemoveKind::Folder), vec![root.join("v1.2")]),
            root,
        ));
        assert!(affects_catalog(
            &event(
                EventKind::Modify(ModifyKind::Name(notify::event::RenameMode::From)),
                vec![root.join("2026.11")],
            ),
            root,
        ));

        // Existing non-Markdown files and hidden housekeeping files are ignored.
        assert!(!affects_catalog(
            &event(EventKind::Modify(ModifyKind::Data(DataChange::Content)), vec![root.join("assets/a.png")]),
            root,
        ));
        assert!(!affects_catalog(
            &event(EventKind::Remove(RemoveKind::File), vec![root.join(".DS_Store")]),
            root,
        ));
        assert!(!affects_catalog(
            &event(EventKind::Access(notify::event::AccessKind::Any), vec![root.join("note.md")]),
            root,
        ));

        // Markdown files always count.
        assert!(affects_catalog(
            &event(EventKind::Create(CreateKind::File), vec![root.join("note.md")]),
            root,
        ));
    }
}
