use crate::{
    documents::{self, Document, Documents},
    files::{self, Error, Result},
    history::History,
    markdown::{self, Structure},
    search::{MetadataKeys, SearchSlot},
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
        atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc, Mutex, OnceLock, RwLock,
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
    pub fn order_folders(&mut self, parent: &str, order: Vec<String>) {
        self.folder_order.retain(|path| files::parent_path(path) != parent);
        self.folder_order.extend(order);
    }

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

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub path: String,
    pub modified: u64,
    #[serde(flatten)]
    pub structure: Structure,
    pub revision: Option<String>,
    #[serde(skip)]
    pub(crate) version: Option<FileVersion>,
    #[serde(skip)]
    pub(crate) search_keys: OnceLock<MetadataKeys>,
}

impl PartialEq for Note {
    fn eq(&self, other: &Self) -> bool {
        self.path == other.path
            && self.modified == other.modified
            && self.structure == other.structure
            && self.revision == other.revision
    }
}

impl Note {
    pub(crate) fn fallback(path: String, modified: u64) -> Self {
        Self {
            path,
            modified,
            structure: Structure::default(),
            revision: None,
            version: None,
            search_keys: OnceLock::new(),
        }
    }
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub generation: u64,
    pub notes: Arc<Vec<Arc<Note>>>,
    pub folders: Arc<Vec<String>>,
    pub indexing: bool,
    pub skipped: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryPage {
    pub notes: Vec<Note>,
    pub folders: Vec<String>,
    pub next: Option<DirectoryCursor>,
}

#[derive(Deserialize, Serialize)]
pub struct DirectoryCursor {
    offset: usize,
    membership: String,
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
    pub documents: RwLock<Documents>,
    open_note: Mutex<()>,
    pub history: History,
    pub(crate) orphan_review: Mutex<HashMap<String, crate::backup::ImageRevision>>,
    pub(crate) backup_rotation: Mutex<()>,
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

#[derive(Serialize, Deserialize)]
struct PendingRelocation {
    from: String,
    to: String,
    identity: String,
    draft: Option<Uuid>,
    order: Option<Vec<String>>,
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
        let preferences_path = metadata.join("preferences.json");
        let preferences = if writer.is_some() {
            files::read_json_or_default(&preferences_path)?
        } else {
            match files::read_json(&preferences_path) {
                Ok(saved) => saved.unwrap_or_default(),
                Err(error) if error.code == "record" => Preferences::default(),
                Err(error) => return Err(error),
            }
        };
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
                documents: RwLock::new(Documents::new(metadata.join("drafts"), history.clone())),
                open_note: Mutex::new(()),
                history,
                orphan_review: Mutex::new(HashMap::new()),
                backup_rotation: Mutex::new(()),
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

    pub(crate) fn backup_records_path(&self) -> PathBuf {
        self.metadata.join("automatic-backups.json")
    }

    fn relocation_path(&self) -> PathBuf {
        self.metadata.join("relocation.json")
    }

    fn relocation_identity(&self, path: &str, note: bool) -> Result<Option<String>> {
        let result: Result<Option<String>> = (|| {
            files::validate_path(path)?;
            let name = files::basename(path);
            let parent = files::dir_at(&self.root, files::parent_path(path))?;
            // On case-insensitive filesystems both spellings can resolve to the same file.
            // Compare the stored directory entry before deciding which path was committed.
            let mut found = false;
            for entry in parent.entries()? {
                if entry?.file_name().to_str() == Some(name) {
                    found = true;
                    break;
                }
            }
            if !found {
                return Ok(None);
            }
            if note {
                Ok(Some(files::file_identity(&files::open_file(&parent, name)?)?))
            } else {
                let dir = files::dir_at(&self.root, path)?;
                Ok(Some(files::directory_identity(&dir, &self.root_path.join(path))?))
            }
        })();
        match result {
            Err(error) if error.code == "missing" => Ok(None),
            other => other,
        }
    }

    /// Records the metadata change before attempting the filesystem move. The caller holds
    /// the document lock until both parts finish, or until the durable record can be retried.
    pub(crate) fn prepare_relocation(&self, from: &str, to: &str, draft: Option<Uuid>, order: Option<Vec<String>>) -> Result<()> {
        self.finish_relocation()?;
        files::validate_path(to)?;
        let identity = self.relocation_identity(from, draft.is_some())?
            .ok_or_else(|| Error::new("missing", "error.missingOnDisk"))?;
        files::atomic_json(&self.relocation_path(), &PendingRelocation {
            from: from.to_owned(), to: to.to_owned(), identity, draft, order,
        })
    }

    pub(crate) fn finish_relocation(&self) -> Result<()> {
        let path = self.relocation_path();
        let Some(moved): Option<PendingRelocation> = files::read_json(&path)? else { return Ok(()) };
        let note = moved.draft.is_some();
        let original = self.relocation_identity(&moved.from, note)?;
        if original.as_deref() != Some(&moved.identity) {
            if self.relocation_identity(&moved.to, note)?.as_deref() != Some(&moved.identity) {
                return Err(Error::conflict("error.changedWhileMoving"));
            }
            if note {
                self.history.relocate(&moved.from, &moved.to)?;
            } else {
                self.history.relocate_folder(&moved.from, &moved.to)?;
            }
            self.set_preferences(|prefs| {
                if let Some(draft) = moved.draft {
                    for paths in [&mut prefs.favorites, &mut prefs.recent] {
                        for path in paths.iter_mut().filter(|path| **path == moved.from) {
                            path.clone_from(&moved.to);
                        }
                    }
                    if prefs.last_path.as_deref() == Some(&moved.from) {
                        prefs.last_path = Some(moved.to.clone());
                        prefs.draft_id = Some(draft);
                    }
                } else {
                    prefs.relocate_folder(&moved.from, Some(&moved.to));
                    if let Some(order) = moved.order {
                        prefs.order_folders(files::parent_path(&moved.to), order);
                    }
                }
            })?;
        }
        fs::remove_file(path)?;
        files::sync_dir(&files::root_handle(&self.metadata)?)?;
        Ok(())
    }

    pub fn retire(&self) {
        let _documents = self.documents.write().unwrap();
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

    pub(crate) fn read_document(&self, path: &str, draft: Option<Uuid>, peek: bool) -> Result<Document> {
        let _opening = self.open_note.lock().unwrap();
        let finish = |document: Document| {
            if !peek { let _ = self.remember(&document); }
            Ok(document)
        };
        {
            let docs = self.documents.read().unwrap();
            self.require_live()?;
            if docs.drafts_absent() {
                files::validate_note(path)?;
                return finish(documents::read_disk(&self.root, path, self.writable())?);
            }
        }
        // Recovery can settle an interrupted write or quarantine a record. Recheck
        // the session and the files after acquiring exclusive access.
        let mut docs = self.documents.write().unwrap();
        self.require_live()?;
        finish(docs.read(&self.root, path, self.writable(), draft)?)
    }

    pub(crate) fn backup_can_share_reads(&self, dest: &Path) -> bool {
        let Ok(root) = fs::canonicalize(&self.root_path) else { return false };
        let Some(destination_dir) = dest.parent().and_then(|dir| fs::canonicalize(dir).ok()) else { return false };
        if destination_dir.starts_with(&root) { return false; }
        let mut path = self.metadata.as_path();
        loop {
            match fs::canonicalize(path) {
                Ok(parent) => return !parent.starts_with(&root) && !root.starts_with(&parent)
                    && !destination_dir.starts_with(parent),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    let Some(parent) = path.parent() else { return false };
                    path = parent;
                }
                Err(_) => return false,
            }
        }
    }

    pub fn refresh(&self) {
        self.pending.lock().unwrap().full = true;
        let _ = self.updates.try_send(());
    }

    pub fn refresh_notes(&self, paths: impl IntoIterator<Item = String>) {
        let mut pending = self.pending.lock().unwrap();
        for path in paths {
            pending.notes.entry(path).or_insert(false);
        }
        let _ = self.updates.try_send(());
    }

    pub fn catalog_snapshot(&self, generation: Option<u64>) -> Option<Catalog> {
        let catalog = self.catalog.lock().unwrap();
        if !catalog.indexing && generation == Some(catalog.generation) {
            None
        } else {
            Some(catalog.clone())
        }
    }

    pub fn move_folder(&self, from: &str, to: &str) -> Result<u64> {
        let mut catalog = self.catalog.lock().unwrap();
        crate::documents::move_folder(&self.root, &self.root_path, from, to)?;
        // Publish the move with the rename so a read cannot briefly return the old tree.
        let follow = |path: &str| {
            files::descendant_suffix(path, from)
                .or_else(|| (path == from).then_some(""))
                .map(|suffix| format!("{to}{suffix}"))
        };
        let folders = Arc::make_mut(&mut catalog.folders);
        for folder in folders.iter_mut() {
            if let Some(moved) = follow(folder) {
                *folder = moved;
            }
        }
        folders.sort_unstable();
        let notes = Arc::make_mut(&mut catalog.notes);
        for note in notes.iter_mut() {
            if let Some(moved) = follow(&note.path) {
                let note = Arc::make_mut(note);
                note.path = moved;
                note.search_keys.take();
            }
        }
        notes.sort_by(|a, b| note_order(a, b));
        catalog.generation += 1;
        Ok(catalog.generation)
    }

    pub fn list_dir(&self, path: &str, after: Option<DirectoryCursor>) -> Result<DirectoryPage> {
        let dir = files::dir_at(&self.root, path)?;
        let (entries, skipped) = files::entries(&dir, path)?;
        let mut digest = blake3::Hasher::new();
        digest.update(self.session.as_bytes());
        digest.update(path.as_bytes());
        digest.update(&[0]);
        digest.update(&skipped.to_le_bytes());
        for entry in &entries {
            digest.update(&[u8::from(entry.is_dir)]);
            digest.update(entry.path.as_bytes());
            digest.update(&[0]);
        }
        let membership = digest.finalize().to_hex().to_string();
        let after = match after {
            None => 0,
            Some(cursor) if cursor.membership == membership => cursor.offset,
            Some(_) => return Err(Error::new("directory", "error.directoryPageChanged")),
        };
        let mut page = DirectoryPage {
            notes: vec![],
            folders: vec![],
            next: None,
        };
        for entry in entries.iter().skip(after).take(100) {
            if entry.is_dir {
                page.folders.push(entry.path.clone());
            } else {
                let time = file_version(&dir, &entry.path).map_or(0, |version| version.stamp.0);
                page.notes
                    .push(Note::fallback(entry.path.clone(), time / 1_000_000));
            }
        }
        if entries.len() > after.saturating_add(100) {
            page.next = Some(DirectoryCursor { offset: after + 100, membership });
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

impl Location {
    pub fn matches(&self, _path: &Path, identity: &str) -> bool {
        if self.identity == identity {
            return true;
        }
        #[cfg(windows)]
        return self.identity == _path.to_string_lossy().to_lowercase();
        #[cfg(not(windows))]
        false
    }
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
            Ok(Some(settings)) => return Ok(settings),
            Ok(None) => (),
            Err(error) if error.code == "record" => files::quarantine(&path)?,
            Err(error) => return Err(error),
        }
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
}

type Stamp = (u64, u64);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) struct FileChange {
    pub device: u64,
    pub inode: u64,
    pub seconds: i64,
    pub nanos: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FileVersion {
    pub stamp: Stamp,
    pub change: Option<FileChange>,
}

impl FileVersion {
    // Size and mtime alone cannot distinguish an equal-size rewrite that preserved its timestamp.
    pub fn can_reuse(self) -> bool {
        self.change.is_some_and(|change| change.nanos != 0)
    }
}

pub(crate) fn file_version(dir: &Dir, path: &str) -> Result<FileVersion> {
    let meta = files::normal_metadata(dir, files::basename(path))?;
    let modified = meta
        .modified()?
        .into_std()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    #[cfg(unix)]
    let change = {
        use cap_std::fs::MetadataExt;
        Some(FileChange {
            device: meta.dev(),
            inode: meta.ino(),
            seconds: meta.ctime(),
            nanos: meta.ctime_nsec(),
        })
    };
    #[cfg(not(unix))]
    let change = None;
    Ok(FileVersion {
        stamp: (modified.as_nanos() as u64, meta.len()),
        change,
    })
}

const METADATA: TableDefinition<&str, &[u8]> = TableDefinition::new("markdown-notes-v4");
// Rebuild cached Structures when the Markdown parser's output changes.
const OUTDATED: [TableDefinition<&str, &[u8]>; 3] = [
    TableDefinition::new("markdown-notes-v3"),
    TableDefinition::new("markdown-notes-v2"),
    TableDefinition::new("markdown-structure-v1"),
];

#[derive(Deserialize, Serialize)]
struct Cached {
    note: Arc<Note>,
    stamp: Stamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    change: Option<FileChange>,
}

impl Cached {
    fn version(&self) -> FileVersion {
        FileVersion { stamp: self.stamp, change: self.change }
    }
}

fn read_cache(db: &Database) -> Option<HashMap<String, Cached>> {
    let read = db.begin_read().ok()?;
    let table = read.open_table(METADATA).ok()?;
    table
        .iter()
        .ok()?
        .map(|row| {
            let (path, value) = row.ok()?;
            let mut cached: Cached = serde_json::from_slice(value.value()).ok()?;
            let version = cached.version();
            Arc::get_mut(&mut cached.note)?.version = Some(version);
            Some((path.value().to_owned(), cached))
        })
        .collect()
}

fn write_cache<'a>(
    db: &Database,
    reset: bool,
    entries: impl IntoIterator<Item = &'a Cached>,
    removed: &[String],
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
        for path in removed {
            table.remove(path.as_str())?;
        }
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

pub(crate) fn read_indexed_note(
    dir: &Dir,
    path: &str,
    version: FileVersion,
    previous: Option<&Arc<Note>>,
    bytes: &mut Vec<u8>,
) -> Arc<Note> {
    let previous = previous.filter(|note| note.version == Some(version) && note.revision.is_some());
    if let Some(note) = previous.filter(|_| version.can_reuse()) {
        return note.clone();
    }
    let mut note = Note::fallback(path.to_owned(), version.stamp.0 / 1_000_000);
    note.version = Some(version);
    if files::read_bytes_into(dir, files::basename(path), crate::documents::DOCUMENT_LIMIT, bytes).is_ok() {
        let revision = files::hash(bytes);
        if let Some(note) = previous.filter(|note| note.revision.as_deref() == Some(&revision)) {
            return note.clone();
        }
        if let Ok((text, _)) = crate::documents::decode_any(bytes) {
            note.revision = Some(revision);
            note.structure = markdown::parse_structure(&text);
        }
    }
    Arc::new(note)
}

fn read_note(dir: &Dir, path: &str, version: FileVersion, previous: Option<&Cached>, bytes: &mut Vec<u8>) -> Cached {
    Cached {
        note: read_indexed_note(dir, path, version, previous.map(|cached| &cached.note), bytes),
        stamp: version.stamp,
        change: version.change,
    }
}

pub(crate) fn note_order(a: &Note, b: &Note) -> std::cmp::Ordering {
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

#[derive(Default)]
struct DirectoryVersions {
    folders: Vec<String>,
    notes: Vec<(String, FileVersion)>,
    skipped: u32,
    reliable: bool,
    #[cfg(target_os = "macos")]
    stamp: Option<(String, crate::catalog_versions::DirectoryStamp)>,
}

pub(crate) struct VersionSnapshot {
    complete: bool,
    folders: HashSet<String>,
    notes: HashMap<String, FileVersion>,
    skipped: u32,
    #[cfg(target_os = "macos")]
    directories: Vec<(String, crate::catalog_versions::DirectoryStamp)>,
}

impl VersionSnapshot {
    pub fn new() -> Self {
        Self {
            complete: cfg!(target_os = "macos"),
            folders: HashSet::new(),
            notes: HashMap::new(),
            skipped: 0,
            #[cfg(target_os = "macos")]
            directories: Vec::new(),
        }
    }

    pub fn into_fast_stamp(mut self) -> Option<Self> {
        if !self.complete {
            return None;
        }
        // Repeated search checks only use the APFS stamps. Drop the portable verification copy.
        self.folders = HashSet::new();
        self.notes = HashMap::new();
        Some(self)
    }

    /// Two observations that agree protect publication against a move between directory reads.
    pub fn verified(&self, root: &Dir, workers: usize, live: &(impl Fn() -> bool + Sync)) -> bool {
        if self.matches(root, workers, live) {
            return true;
        }
        if !live() {
            return false;
        }
        let mut folders = HashSet::new();
        let mut notes = HashMap::new();
        let skipped = walk_versions(
            root,
            workers,
            live,
            |path| { folders.insert(path.to_owned()); },
            |_, path, version, _| { notes.insert(path.to_owned(), version); },
            None,
        );
        live() && skipped == self.skipped && folders == self.folders && notes == self.notes
    }

    pub fn matches(&self, root: &Dir, workers: usize, live: &(impl Fn() -> bool + Sync)) -> bool {
        #[cfg(target_os = "macos")]
        {
            if !self.complete {
                return false;
            }
            let next = AtomicUsize::new(0);
            let matched = AtomicBool::new(true);
            let verify = || {
                let mut reader = crate::catalog_versions::DirectoryBuffer::default();
                while matched.load(Ordering::Relaxed) && live() {
                    let Some((path, stamp)) = self.directories.get(next.fetch_add(1, Ordering::Relaxed)) else {
                        break;
                    };
                    if !files::dir_at(root, path).is_ok_and(|dir| reader.matches(&dir, stamp)) {
                        matched.store(false, Ordering::Relaxed);
                        break;
                    }
                }
            };
            let width = workers.min(self.directories.len());
            thread::scope(|scope| {
                for _ in 1..width {
                    scope.spawn(&verify);
                }
                verify();
            });
            return matched.load(Ordering::Relaxed) && live();
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (root, workers, live);
            false
        }
    }
}

#[derive(Default)]
struct VersionReader {
    #[cfg(target_os = "macos")]
    bulk: crate::catalog_versions::DirectoryBuffer,
}

impl VersionReader {
    fn read(&mut self, root: &Dir, path: &str, capture: bool) -> Option<(Dir, DirectoryVersions)> {
        let dir = files::dir_at(root, path).ok()?;
        #[cfg(target_os = "macos")]
        {
            let mut stamp = capture.then(crate::catalog_versions::DirectoryStamp::default);
            if let Some((folders, notes, skipped)) = self.bulk.read(&dir, path, stamp.as_mut()) {
                return Some((dir, DirectoryVersions {
                    folders, notes, skipped, reliable: true,
                    stamp: stamp.map(|stamp| (path.to_owned(), stamp)),
                }));
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = capture;
        let (entries, skipped) = files::entries(&dir, path).ok()?;
        let mut listing = DirectoryVersions { skipped, ..DirectoryVersions::default() };
        for entry in entries {
            if entry.is_dir {
                listing.folders.push(entry.path);
            } else {
                match file_version(&dir, &entry.path) {
                    Ok(version) => listing.notes.push((entry.path, version)),
                    Err(_) => listing.skipped += 1,
                }
            }
        }
        Some((dir, listing))
    }

    fn subtree(
        &mut self, root: &Dir, path: String, capture: bool, live: &impl Fn() -> bool,
        mut listed: impl FnMut(Option<(Dir, DirectoryVersions)>),
    ) {
        let mut directories = vec![path];
        while let Some(path) = directories.pop().filter(|_| live()) {
            let directory = self.read(root, &path, capture);
            if let Some((_, listing)) = &directory {
                directories.extend(listing.folders.iter().cloned());
            }
            listed(directory);
        }
    }
}

/// Visit current file versions without repeating a metadata syscall for each APFS entry.
/// Visit order is unspecified. The catalog and search index each apply their own order.
pub(crate) fn walk_versions(
    root: &Dir,
    workers: usize,
    live: impl Fn() -> bool + Sync,
    mut folder: impl FnMut(&str),
    mut visit: impl FnMut(&Dir, &str, FileVersion, bool),
    mut snapshot: Option<&mut VersionSnapshot>,
) -> u32 {
    if !live() { return 0; }
    let mut reader = VersionReader::default();
    let capture = snapshot.is_some();
    let Some((top, listing)) = reader.read(root, "", capture) else {
        if let Some(snapshot) = snapshot {
            snapshot.complete = false;
            snapshot.skipped = 1;
        }
        return 1;
    };
    let parallel = workers > 1 && listing.reliable && listing.folders.len() > 1;
    let mut skipped = 0;
    let mut consume = |directory: Option<(Dir, DirectoryVersions)>| {
        let Some((dir, listing)) = directory else {
            if let Some(snapshot) = snapshot.as_deref_mut() {
                snapshot.complete = false;
            }
            skipped += 1;
            return;
        };
        if let Some(snapshot) = snapshot.as_deref_mut() {
            snapshot.folders.extend(listing.folders.iter().cloned());
            snapshot.notes.extend(listing.notes.iter().cloned());
            #[cfg(target_os = "macos")]
            if let Some(stamp) = listing.stamp {
                snapshot.directories.push(stamp);
            } else {
                snapshot.complete = false;
            }
        }
        skipped += listing.skipped;
        for path in &listing.folders { folder(path); }
        for (path, version) in listing.notes {
            if !live() { break; }
            visit(&dir, &path, version, listing.reliable);
        }
    };
    let branches = listing.folders.clone();
    consume(Some((top, listing)));
    if parallel {
        // Restrict parallel disk work to large local libraries and keep directory results bounded.
        let (send, recv) = mpsc::sync_channel(4);
        let next = AtomicUsize::new(0);
        thread::scope(|scope| {
            for _ in 0..branches.len().min(workers) {
                let (send, next, branches, live) = (send.clone(), &next, &branches, &live);
                scope.spawn(move || {
                    let mut reader = VersionReader::default();
                    while let Some(path) = branches.get(next.fetch_add(1, Ordering::Relaxed)).filter(|_| live()) {
                        reader.subtree(root, path.clone(), capture, live, |value| { let _ = send.send(value); });
                    }
                });
            }
            drop(send);
            for directory in recv {
                consume(directory);
            }
        });
    } else {
        for path in branches {
            reader.subtree(root, path, capture, &live, &mut consume);
        }
    }
    if let Some(snapshot) = snapshot {
        snapshot.skipped = skipped;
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

#[derive(Default)]
struct CacheChanges {
    updated: Vec<String>,
    removed: Vec<String>,
}

fn scan(
    vault: &Vault,
    before: &HashMap<String, Cached>,
) -> Option<(Catalog, HashMap<String, Cached>, CacheChanges)> {
    let (mut notes, mut folders, mut skipped) = (Vec::new(), Vec::new(), 0);
    let mut current = HashMap::new();
    let mut changes = CacheChanges::default();
    let mut bytes = Vec::new();
    let workers = if before.len() >= 8192 { 4 } else { 1 };
    let mut snapshot = VersionSnapshot::new();
    let failures = walk_versions(
        &vault.root,
        workers,
        || vault.running(),
        |path| folders.push(path.to_owned()),
        |dir, path, version, _| {
            let previous = before.get(path);
            let cached = read_note(dir, path, version, previous, &mut bytes);
            notes.push(cached.note.clone());
            if cached.note.revision.is_some() {
                if previous.is_none_or(|old| !Arc::ptr_eq(&old.note, &cached.note)) {
                    changes.updated.push(path.to_owned());
                }
                current.insert(path.to_owned(), cached);
            } else {
                skipped += 1;
            }
        },
        Some(&mut snapshot),
    );
    if !snapshot.verified(&vault.root, workers, &|| vault.running()) {
        return None;
    }
    folders.sort();
    notes.sort_by(|a, b| note_order(a, b));
    changes.removed.extend(before.keys().filter(|path| !current.contains_key(*path)).cloned());
    let catalog = Catalog {
        notes: Arc::new(notes),
        folders: Arc::new(folders),
        skipped: skipped + failures,
        ..Catalog::default()
    };
    Some((catalog, current, changes))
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
    let documents = vault.documents.write().unwrap();
    if vault.require_writer().is_err() {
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
    // A rename or removal may report a path that still opens under a different spelling.
    notes: HashMap<String, bool>,
    assets: HashSet<String>,
}

impl Pending {
    fn record(&mut self, event: &notify::Event, root: &Path) {
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        let relevant = affects_catalog(event, root);
        let may_rename = matches!(
            event.kind,
            EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
        );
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
                *self.notes.entry(relative).or_default() |= may_rename;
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
    pub note: Arc<Note>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogPatch {
    pub session_id: Uuid,
    pub generation: u64,
    pub updated: Vec<NotePosition>,
    pub removed: Vec<String>,
}

#[derive(Clone, Serialize)]
pub struct NotePosition {
    pub index: usize,
    pub note: Arc<Note>,
}

pub enum IndexEvent {
    Library(Uuid),
    Note(NoteUpdate),
    Patch(CatalogPatch),
    Assets(Uuid, Vec<String>),
}

const MAX_INCREMENTAL_NOTES: usize = 512;

fn update_notes<'a>(
    vault: &Vault,
    entries: &mut HashMap<String, Cached>,
    generation: &mut u64,
    paths: impl IntoIterator<Item = (&'a str, bool)>,
) -> Option<(Option<IndexEvent>, CacheChanges)> {
    let mut bytes = Vec::new();
    // Resolve all the paths first. An unreadable or ambiguous entry leaves the whole batch
    // for reconciliation, including any change to folder membership or skipped counts.
    let mut pending = HashMap::new();
    let mut parents = HashSet::new();
    for (path, may_rename) in paths {
        let dir = files::note_parent(&vault.root, path).ok()?;
        let old = entries.get(path);
        if may_rename || old.is_none() {
            parents.insert(files::parent_path(path));
        }
        let Some(old) = old else { continue };
        match file_version(&dir, path) {
            Ok(current) if current.can_reuse() && old.version() == current => (),
            Ok(current) => {
                let entry = read_note(&dir, path, current, Some(old), &mut bytes);
                entry.note.revision.as_ref()?;
                if old.version() != current || old.note != entry.note {
                    pending.insert(path.to_owned(), Some(entry));
                }
            }
            Err(error) if error.code == "missing" => {
                parents.insert(files::parent_path(path));
            }
            Err(_) => return None,
        }
    }
    // Check actual directory names for membership changes. On case-insensitive volumes the
    // previous spelling may still open after a rename, and a watcher may report only one side.
    let mut listed = HashMap::new();
    let mut membership_changed = false;
    for parent in parents {
        let dir = files::dir_at(&vault.root, parent).ok()?;
        let (children, skipped) = files::entries(&dir, parent).ok()?;
        if skipped != 0 {
            return None;
        }
        let mut notes = HashSet::new();
        let mut folders = Vec::new();
        for child in children {
            if child.is_dir {
                folders.push(child.path);
            } else {
                if !entries.contains_key(&child.path) {
                    if pending.len() >= MAX_INCREMENTAL_NOTES {
                        return None;
                    }
                    let entry = read_note(&dir, &child.path, file_version(&dir, &child.path).ok()?, None, &mut bytes);
                    entry.note.revision.as_ref()?;
                    pending.insert(child.path.clone(), Some(entry));
                    membership_changed = true;
                }
                notes.insert(child.path);
            }
        }
        listed.insert(parent, (notes, folders));
    }
    if !listed.is_empty() {
        for path in entries.keys() {
            if listed
                .get(files::parent_path(path))
                .is_some_and(|(notes, _)| !notes.contains(path))
            {
                if pending.len() >= MAX_INCREMENTAL_NOTES {
                    return None;
                }
                pending.insert(path.clone(), None);
                membership_changed = true;
            }
        }
    }

    let mut changes = CacheChanges::default();
    if pending.is_empty() && listed.is_empty() {
        return Some((None, changes));
    }
    let mut catalog = vault.catalog.lock().unwrap();
    if catalog.generation != *generation || catalog.indexing || !vault.running() {
        return None;
    }
    let folder_exists = |path: &str| {
        catalog
            .folders
            .binary_search_by(|folder| folder.as_str().cmp(path))
            .is_ok()
    };
    if (membership_changed && catalog.skipped > 0)
        || listed.iter().any(|(&parent, (_, folders))| {
            (!parent.is_empty() && !folder_exists(parent))
                || !catalog
                    .folders
                    .iter()
                    .filter(|path| files::parent_path(path) == parent)
                    .eq(folders)
        })
    {
        return None;
    }
    if pending.is_empty() {
        return Some((None, changes));
    }

    let batch = pending.len() > 1;
    let notes = Arc::make_mut(&mut catalog.notes);
    if batch {
        notes.retain(|note| !pending.contains_key(&note.path));
    } else if let Some(old) = pending.keys().next().and_then(|path| entries.get(path)) {
        let at = notes.binary_search_by(|note| note_order(note, &old.note)).ok()?;
        notes.remove(at);
    }

    for (path, entry) in pending {
        if let Some(entry) = entry {
            if batch {
                notes.push(entry.note.clone());
            } else {
                let at = notes.partition_point(|note| note_order(note, &entry.note).is_lt());
                notes.insert(at, entry.note.clone());
            }
            entries.insert(path.clone(), entry);
            changes.updated.push(path);
        } else {
            entries.remove(&path);
            changes.removed.push(path);
        }
    }
    if batch {
        notes.sort_by(|a, b| note_order(a, b));
    }
    catalog.generation += 1;
    *generation = catalog.generation;
    let mut updated: Vec<_> = changes
        .updated
        .iter()
        .map(|path| {
            let note = &entries[path].note;
            let index = catalog.notes.binary_search_by(|item| note_order(item, note)).unwrap();
            NotePosition { index, note: note.clone() }
        })
        .collect();

    let event = if updated.len() == 1 && changes.removed.is_empty() {
        let NotePosition { index, note } = updated.pop().unwrap();
        IndexEvent::Note(NoteUpdate {
            session_id: vault.session,
            generation: *generation,
            index,
            note,
        })
    } else {
        updated.sort_unstable_by_key(|position| position.index);
        changes.removed.sort_unstable();
        IndexEvent::Patch(CatalogPatch {
            session_id: vault.session,
            generation: *generation,
            updated,
            removed: changes.removed.clone(),
        })
    };
    Some((Some(event), changes))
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
        let cached = database.as_ref().and_then(read_cache);
        let mut reset_cache = cached.is_none();
        let mut entries = cached.unwrap_or_default();
        let mut generation = 0;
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
            reconcile |= pending.full || pending.notes.len() > MAX_INCREMENTAL_NOTES;
            let mut cache_changes = CacheChanges::default();
            if !reconcile {
                match update_notes(
                    &vault,
                    &mut entries,
                    &mut generation,
                    pending.notes.iter().map(|(path, &may_rename)| (path.as_str(), may_rename)),
                ) {
                    Some((event, changes)) => {
                        cache_changes = changes;
                        if let Some(event) = event {
                            changed(event);
                        }
                    }
                    None => reconcile = true,
                }
            }
            if reconcile {
                let before = vault.catalog.lock().unwrap().generation;
                let Some((mut catalog, after, changes)) = scan(&vault, &entries) else {
                    if !vault.running() {
                        break;
                    }
                    thread::sleep(Duration::from_millis(50));
                    continue;
                };
                entries = after;
                let mut shown = vault.catalog.lock().unwrap();
                // A folder may have moved while this scan was walking its old path.
                if shown.generation != before {
                    reset_cache = true;
                    continue;
                }
                catalog.generation = before;
                let differs = *shown != catalog;
                if differs || !shown.notes.iter().zip(catalog.notes.iter()).all(|(a, b)| Arc::ptr_eq(a, b)) {
                    catalog.generation += u64::from(differs);
                    *shown = catalog;
                }
                generation = shown.generation;
                drop(shown);
                if differs {
                    changed(IndexEvent::Library(vault.session));
                }
                cache_changes = changes;
            }
            if let Some(db) = &database {
                if reset_cache {
                    reset_cache = write_cache(db, true, entries.values(), &[]).is_err();
                } else if !cache_changes.updated.is_empty() || !cache_changes.removed.is_empty() {
                    reset_cache = write_cache(
                        db,
                        false,
                        cache_changes.updated.iter().map(|path| &entries[path]),
                        &cache_changes.removed,
                    ).is_err();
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
    use crate::tests::set_modified;

    mod properties {
        include!("tests/library_properties.rs");
    }
    use notify::event::{CreateKind, DataChange, ModifyKind, RemoveKind};

    #[test]
    fn rejects_a_snapshot_that_saw_a_note_before_an_external_move() {
        let run = tempfile::tempdir().unwrap();
        let vault = crate::tests::pbt::vault_at(run.path());
        fs::create_dir(vault.root_path.join("one")).unwrap();
        fs::create_dir(vault.root_path.join("two")).unwrap();
        let from = vault.root_path.join("one/x.md");
        let to = vault.root_path.join("two/x.md");
        fs::write(&from, "# Moving").unwrap();
        let mut snapshot = VersionSnapshot::new();
        walk_versions(
            &vault.root, 1, || true, |_| {},
            |_, path, _, _| {
                if path == "one/x.md" {
                    fs::rename(&from, &to).unwrap();
                }
            }, Some(&mut snapshot),
        );
        assert!(snapshot.notes.contains_key("one/x.md"));
        assert!(!snapshot.verified(&vault.root, 1, &|| true));
        let (catalog, _, _) = scan(&vault, &HashMap::new()).unwrap();
        assert_eq!(catalog.notes.iter().map(|note| note.path.as_str()).collect::<Vec<_>>(), ["two/x.md"]);
    }

    #[test]
    fn weak_versions_recheck_bytes_even_when_size_and_time_are_equal() {
        let run = tempfile::tempdir().unwrap();
        let root = files::root_handle(run.path()).unwrap();
        let path = run.path().join("same.md");
        fs::write(&path, "# Old").unwrap();
        let version = FileVersion { stamp: (0, 5), change: None };
        let mut bytes = Vec::new();
        let before = read_indexed_note(&root, "same.md", version, None, &mut bytes);
        assert!(Arc::ptr_eq(&before, &read_indexed_note(&root, "same.md", version, Some(&before), &mut bytes)));
        fs::write(&path, "# New").unwrap();
        let after = read_indexed_note(&root, "same.md", version, Some(&before), &mut bytes);
        assert_eq!(after.structure.title, "New");
        assert_ne!(after.revision, before.revision);
    }

    #[test]
    fn a_directory_cursor_cannot_continue_after_membership_changes() {
        let run = tempfile::tempdir().unwrap();
        let vault = crate::tests::pbt::vault_at(run.path());
        for index in 0..103 {
            fs::write(vault.root_path.join(format!("note-{index:03}.md")), "").unwrap();
        }
        let first = vault.list_dir("", None).unwrap();
        assert_eq!(first.notes.len(), 100);
        let next = first.next.unwrap();
        let copy = serde_json::from_value(serde_json::to_value(&next).unwrap()).unwrap();
        let second = vault.list_dir("", Some(copy)).unwrap();
        assert_eq!(second.notes[0].path, "note-100.md");
        assert!(second.next.is_none());

        fs::write(vault.root_path.join("added.md"), "").unwrap();
        let error = vault.list_dir("", Some(next)).err().unwrap();
        assert_eq!(error.message_key, "error.directoryPageChanged");
        let page = vault.list_dir("", None).unwrap();
        assert_eq!(page.notes[0].path, "added.md");
        assert_eq!(vault.list_dir("", page.next).unwrap().notes[0].path, "note-099.md");
    }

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
        let (catalog, mut entries, _) = scan(&vault, &HashMap::new()).unwrap();
        *vault.catalog.lock().unwrap() = catalog;
        let db = Database::create(run.path().join("cache.redb")).unwrap();
        let old = db.begin_write().unwrap();
        for table in OUTDATED {
            old.open_table(table).unwrap().insert("entries", b"{}".as_slice()).unwrap();
        }
        old.commit().unwrap();
        // Structures cached by an earlier version are rebuilt, and their tables dropped.
        assert!(read_cache(&db).is_none());
        write_cache(&db, true, entries.values(), &[]).unwrap();
        let read = db.begin_read().unwrap();
        assert!(OUTDATED.into_iter().all(|table| read.open_table(table).is_err()));
        drop(read);
        fs::write(path.join("a.md"), "# New title\n#tag").unwrap();
        let mut generation = 0;
        let (Some(IndexEvent::Note(delta)), changes) =
            update_notes(&vault, &mut entries, &mut generation, [("a.md", false)]).unwrap()
        else {
            panic!("expected a single changed note");
        };
        assert_eq!(delta.note.path, "a.md");
        assert_eq!(delta.note.structure.tags, ["tag"]);
        assert_eq!(delta.generation, 1);
        assert_eq!(
            vault.catalog.lock().unwrap().notes[delta.index].path,
            "a.md"
        );
        assert!(update_notes(&vault, &mut entries, &mut generation, [("a.md", false)])
            .unwrap().0.is_none());
        assert_eq!(changes.updated, ["a.md"]);
        write_cache(&db, false, [&entries["a.md"]], &changes.removed).unwrap();
        let cached = read_cache(&db).unwrap();
        assert_eq!(cached.len(), 2);
        assert!(cached["a.md"].note == delta.note && cached["b.md"].note == entries["b.md"].note);
        fs::rename(path.join("a.md"), path.join("rename-temp")).unwrap();
        fs::rename(path.join("rename-temp"), path.join("A.md")).unwrap();
        fs::write(path.join("A.md"), "# Renamed and edited").unwrap();
        let (Some(IndexEvent::Patch(delta)), changes) =
            update_notes(&vault, &mut entries, &mut generation, [("a.md", true)]).unwrap()
        else {
            panic!("expected the old name removed and the new name inserted");
        };
        assert_eq!(delta.removed, ["a.md"]);
        assert_eq!(delta.updated[0].note.path, "A.md");
        assert_eq!(delta.updated[0].note.structure.title, "Renamed and edited");
        write_cache(&db, false, [&entries["A.md"]], &changes.removed).unwrap();
        let cached = read_cache(&db).unwrap();
        assert_eq!(cached.len(), 2);
        assert!(!cached.contains_key("a.md"));
        assert!(cached["A.md"].note == delta.updated[0].note);
        assert!(cached["b.md"].note == entries["b.md"].note);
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
            set_modified(&file, old).unwrap();
            file
        };
        let name = |kind: &str| files::hidden_name(Uuid::new_v4(), kind);
        let image = leftover(&name("img"), Some(b"png"));
        let empty = leftover(&name("trash"), None);
        let duplicate = leftover(&name("write"), Some("正文".as_bytes()));
        let unknown = leftover(&name("write"), Some("可能是唯一的一份".as_bytes()));
        let holding = leftover(&name("trash"), None);
        fs::write(holding.join("被移走.md"), "x").unwrap();
        set_modified(&holding, old).unwrap();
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
