use crate::{
    documents::{self, DOCUMENT_LIMIT},
    files::{self, Error, Result},
    library::Vault,
};
use cap_fs_ext::DirExt;
use cap_std::fs::Dir;
use percent_encoding::percent_decode_str;
use pulldown_cmark::{Event, Parser, Tag};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{BufWriter, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use unicode_normalization::UnicodeNormalization;

/// ZIP without the ZIP64 extension: sizes and offsets are 32-bit, the entry count 16-bit.
const ZIP_BYTE_LIMIT: u64 = u32::MAX as u64;
const ZIP_ENTRY_LIMIT: usize = u16::MAX as usize;
const ZIP_DIRECTORY_LIMIT: u64 = 1 << 26;
const SKIPPED_SAMPLE: usize = 20;
const IMAGE_EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "avif"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStats {
    pub path: String,
    pub assets_dir: String,
    pub notes: u32,
    pub folders: u32,
    pub images: u32,
    pub total_bytes: u64,
    pub orphan_images: u32,
    /// Hidden files left by interrupted operations that were kept because they may hold text.
    pub leftovers: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupResult {
    pub path: String,
    pub files: u32,
    pub bytes: u64,
    /// Entries left out of the archive (hidden items, symlinks, unreadable folders).
    pub skipped: u32,
    /// Up to 20 vault-relative examples of what was left out.
    pub skipped_paths: Vec<String>,
}

pub(crate) fn is_image_name(name: &str) -> bool {
    let Some(ext) = Path::new(name).extension().and_then(|e| e.to_str()) else {
        return false;
    };
    IMAGE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
}

/// One regular file found by the walk. Directories are reopened by path when the
/// file is read, so a large vault never holds one descriptor per file.
struct ScannedFile {
    parent: String,
    name: String,
    rel: String,
    size: u64,
    modified: i64,
}

#[derive(Default)]
struct Scan {
    folders: u32,
    total_bytes: u64,
    files: Vec<ScannedFile>,
    /// Every folder with its modification time.
    dirs: Vec<(String, i64)>,
    skipped: u32,
    skipped_paths: Vec<String>,
    unreadable: Vec<String>,
    first_read_error: Option<Error>,
}

impl Scan {
    fn skip(&mut self, path: String) {
        self.skipped = self.skipped.saturating_add(1);
        if self.skipped_paths.len() < SKIPPED_SAMPLE {
            self.skipped_paths.push(path);
        }
    }

    fn unreadable(&mut self, path: String, error: impl Into<Error>) {
        self.unreadable.push(path.clone());
        self.skip(path);
        self.first_read_error.get_or_insert_with(|| error.into());
    }
}

/// Housekeeping files that no one expects in a backup; leaving them out is not worth reporting.
fn unremarkable(name: &str) -> bool {
    name == ".DS_Store" || name == "Thumbs.db" || name == "desktop.ini" || name.starts_with(".nolora-")
}

fn modified_seconds(meta: &cap_std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|time| time.into_std().duration_since(UNIX_EPOCH).ok())
        .map_or(0, |elapsed| elapsed.as_secs() as i64)
}

/// Walks the vault without following symlinks. Everything that is left out is recorded.
fn scan_vault(root: &Dir) -> Result<Scan> {
    let mut scan = Scan::default();
    let mut stack = vec![String::new()];

    while let Some(parent) = stack.pop() {
        let dir = match files::dir_at(root, &parent) {
            Ok(dir) => dir,
            Err(error) if parent.is_empty() => return Err(error),
            Err(error) => {
                scan.unreadable(format!("{parent}/"), error);
                continue;
            }
        };
        let entries = match dir.entries() {
            Ok(entries) => entries,
            Err(error) if parent.is_empty() => return Err(error.into()),
            Err(error) => {
                scan.unreadable(format!("{parent}/"), error);
                continue;
            }
        };
        let mut children = Vec::new();
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    scan.unreadable(files::join(&parent, "（无法读取的项目）"), error);
                    continue;
                }
            };
            let Ok(name) = entry.file_name().into_string() else {
                scan.skip(files::join(&parent, "（文件名不是有效的 UTF-8）"));
                continue;
            };
            let kind = entry.file_type();
            if !files::eligible_name(&name) {
                if !unremarkable(&name) {
                    let suffix = if kind.is_ok_and(|kind| kind.is_dir()) { "/" } else { "" };
                    scan.skip(format!("{}{suffix}", files::join(&parent, &name)));
                }
                continue;
            }
            match kind {
                Ok(kind) if kind.is_dir() || kind.is_file() => children.push((name, kind.is_dir())),
                Err(error) if !unremarkable(&name) => scan.unreadable(files::join(&parent, &name), error),
                // Symlinks and special files are never followed out of the vault.
                _ => scan.skip(files::join(&parent, &name)),
            }
        }
        children.sort_by(|a, b| a.0.cmp(&b.0));

        for (name, is_dir) in children {
            let rel = files::join(&parent, &name);
            if is_dir {
                // A directory swapped for a link after listing is refused here.
                match dir.open_dir_nofollow(&name) {
                    Ok(child) => {
                        scan.folders = scan.folders.saturating_add(1);
                        let modified = child.dir_metadata().map_or(0, |meta| modified_seconds(&meta));
                        scan.dirs.push((rel.clone(), modified));
                        stack.push(rel);
                    }
                    Err(error) => scan.unreadable(format!("{rel}/"), error),
                }
                continue;
            }
            let meta = match files::normal_metadata(&dir, &name) {
                Ok(meta) => meta,
                Err(error) => {
                    if unremarkable(&name) {
                        scan.skip(rel);
                    } else {
                        scan.unreadable(rel, error);
                    }
                    continue;
                }
            };
            let modified = modified_seconds(&meta);
            let size = meta.len();
            scan.total_bytes = scan.total_bytes.saturating_add(size);
            scan.files.push(ScannedFile {
                parent: parent.clone(),
                name,
                rel,
                size,
                modified,
            });
        }
    }
    Ok(scan)
}

/// Reopens parent directories by path and keeps the last one, since files arrive grouped by folder.
struct DirCache<'a> {
    root: &'a Dir,
    current: Option<(String, Dir)>,
}

impl<'a> DirCache<'a> {
    fn new(root: &'a Dir) -> Self {
        Self { root, current: None }
    }

    fn get(&mut self, parent: &str) -> Result<&Dir> {
        if self.current.as_ref().is_none_or(|(path, _)| path != parent) {
            self.current = Some((parent.to_owned(), files::dir_at(self.root, parent)?));
        }
        Ok(&self.current.as_ref().unwrap().1)
    }
}

/// The form in which image names are compared: NFC and lower case, so links written
/// on another system or by another editor still count.
fn image_key(name: &str) -> String {
    name.nfc().collect::<String>().to_lowercase()
}

/// Marks every asset name that `text` mentions as a file name ending in an image extension.
/// `text` must already be in `image_key` form. A mention is any run of characters that ends
/// at the extension and starts at a path separator or after punctuation or white space, so
/// `assets/截图 1.png`, `<img src="a.png">` and a path inside a block's JSON are all found.
fn mark_references(text: &str, names: &HashSet<String>, found: &mut HashSet<String>) {
    for (dot, _) in text.match_indices('.') {
        let rest = &text[dot + 1..];
        let Some(extension) = IMAGE_EXTENSIONS.iter().find(|extension| rest.starts_with(**extension)) else {
            continue;
        };
        let end = dot + 1 + extension.len();
        if text[end..].chars().next().is_some_and(char::is_alphanumeric) {
            continue;
        }
        let mut start = dot;
        let mut boundaries = Vec::new();
        for (index, ch) in text[..dot].char_indices().rev() {
            if dot - index > 255 || matches!(ch, '/' | '\\' | ':' | '\n' | '\r' | '\0') {
                break;
            }
            start = index;
            if !ch.is_alphanumeric() {
                boundaries.push(index + ch.len_utf8());
            }
        }
        boundaries.push(start);
        for from in boundaries {
            let candidate = &text[from..end];
            if from < dot && !found.contains(candidate) && names.contains(candidate) {
                found.insert(candidate.to_owned());
            }
        }
    }
}

struct Assets {
    /// Vault-relative paths of images under `assets/` that no readable note mentions.
    orphans: Vec<String>,
    /// Notes whose text could not be read, so their references are unknown.
    unreadable: Vec<String>,
}

fn mark_image_links(text: &str, names: &HashSet<String>, found: &mut HashSet<String>) {
    mark_references(&image_key(text), names, found);
    if text.contains('%') {
        mark_references(
            &image_key(&percent_decode_str(text).decode_utf8_lossy()),
            names,
            found,
        );
    }
    // CommonMark decodes entities and punctuation escapes in destinations. Keep the raw
    // scan as well, for recoverable fragments and asset paths in embedded block data.
    for event in Parser::new(text) {
        if let Event::Start(Tag::Image { dest_url, .. } | Tag::Link { dest_url, .. }) = event {
            let target = percent_decode_str(&dest_url).decode_utf8_lossy();
            mark_references(&image_key(&target), names, found);
        }
    }
}

fn protect_drafts(mut orphans: Vec<String>, docs: &documents::Documents, repair: bool) -> Result<Vec<String>> {
    if orphans.is_empty() {
        return Ok(orphans);
    }
    let names = orphans
        .iter()
        .map(|path| image_key(files::basename(path)))
        .collect();
    let mut found = HashSet::new();
    docs.visit_drafts(repair, |draft| mark_image_links(&draft.text, &names, &mut found))?;
    // A draft record that could not be parsed still protects whatever its raw text mentions.
    for text in docs.quarantined()? {
        mark_image_links(&text, &names, &mut found);
    }
    orphans.retain(|path| !found.contains(&image_key(files::basename(path))));
    Ok(orphans)
}

fn find_orphan_assets(root: &Dir, scan: &Scan, mut scanned: Option<&mut HashSet<blake3::Hash>>) -> Assets {
    let images: Vec<(&ScannedFile, String)> = scan
        .files
        .iter()
        .filter(|item| item.rel.starts_with("assets/") && is_image_name(&item.name))
        .map(|item| (item, image_key(&item.name)))
        .collect();
    let names: HashSet<String> = images.iter().map(|(_, key)| key.clone()).collect();
    let (found, unreadable) = disk_image_references(root, scan, &names, |bytes| {
        if let Some(scanned) = scanned.as_deref_mut() {
            scanned.insert(blake3::hash(bytes));
        }
        false
    });
    Assets {
        orphans: images
            .into_iter()
            .filter(|(_, key)| !found.contains(key))
            .map(|(item, _)| item.rel.clone())
            .collect(),
        unreadable,
    }
}

fn disk_image_references(
    root: &Dir, scan: &Scan, names: &HashSet<String>, mut known_clear: impl FnMut(&[u8]) -> bool,
) -> (HashSet<String>, Vec<String>) {
    let mut found = HashSet::new();
    let mut unreadable = scan.unreadable.clone();
    if !names.is_empty() {
        let mut dirs = DirCache::new(root);
        let mut bytes = Vec::new();
        for item in scan.files.iter().filter(|item| files::markdown_name(&item.name)) {
            let read = dirs
                .get(&item.parent)
                .and_then(|dir| files::read_bytes_into(dir, &item.name, DOCUMENT_LIMIT, &mut bytes));
            if read.is_err() {
                unreadable.push(item.rel.clone());
                continue;
            }
            if known_clear(&bytes) {
                continue;
            }
            let Ok((text, _)) = documents::decode_any(&bytes) else {
                unreadable.push(item.rel.clone());
                continue;
            };
            mark_image_links(&text, names, &mut found);
            if found.len() == names.len() {
                break;
            }
        }
    }
    (found, unreadable)
}

pub fn collect_stats(vault: &Vault) -> Result<VaultStats> {
    let scan = scan_vault(&vault.root)?;
    let notes = scan
        .files
        .iter()
        .filter(|item| files::markdown_name(&item.name))
        .count() as u32;
    let images = scan
        .files
        .iter()
        .filter(|item| is_image_name(&item.name))
        .count() as u32;
    let disk_candidates = find_orphan_assets(&vault.root, &scan, None).orphans;
    let orphan_images = protect_drafts(disk_candidates, &vault.documents.write().unwrap(), vault.writable())?.len() as u32;
    let path = vault.root_path.to_string_lossy().into_owned();
    let assets_dir = PathBuf::from(&vault.root_path)
        .join("assets")
        .to_string_lossy()
        .into_owned();
    Ok(VaultStats {
        path,
        assets_dir,
        notes,
        folders: scan.folders,
        images,
        total_bytes: scan.total_bytes,
        orphan_images,
        leftovers: vault.leftovers.load(std::sync::atomic::Ordering::Acquire),
    })
}

/// Unreferenced images under `assets/`. Refuses to answer while any note is unreadable:
/// an image that only such a note uses would otherwise look unused.
fn disk_orphans(vault: &Vault, scanned: Option<&mut HashSet<blake3::Hash>>) -> Result<Vec<String>> {
    vault.require_live()?;
    let scan = scan_vault(&vault.root)?;
    let assets = find_orphan_assets(&vault.root, &scan, scanned);
    require_complete_scan(&assets.unreadable)?;
    Ok(assets.orphans)
}

fn require_complete_scan(unreadable: &[String]) -> Result<()> {
    if let Some(first) = unreadable.first() {
        return Err(Error::new("unreadable", "error.unreadableDuringCleanup")
            .with_param("count", unreadable.len())
            .with_param("name", first.as_str()));
    }
    Ok(())
}

#[derive(Deserialize, PartialEq, Eq, Serialize)]
pub(crate) struct ImageRevision {
    identity: String,
    digest: String,
}

fn image_revision(dir: &Dir, name: &str) -> Result<ImageRevision> {
    let file = files::open_file(dir, name)?;
    let identity = files::file_identity(&file)?;
    let digest = files::hash_reader(file)?;
    Ok(ImageRevision { identity, digest })
}

pub fn list_orphan_images(vault: &Vault) -> Result<Vec<String>> {
    vault.orphan_review.lock().unwrap().clear();
    let candidates = disk_orphans(vault, None)?;
    let docs = vault.documents.write().unwrap();
    vault.require_live()?;
    let mut reviewed = HashMap::new();
    let mut dirs = DirCache::new(&vault.root);
    let mut paths = Vec::new();
    for path in protect_drafts(candidates, &docs, vault.writable())? {
        let dir = dirs.get(files::parent_path(&path))?;
        let revision = image_revision(dir, files::basename(&path))?;
        reviewed.insert(path.clone(), revision);
        paths.push(path);
    }
    *vault.orphan_review.lock().unwrap() = reviewed;
    Ok(paths)
}

/// Moves to the trash the images in `only` that are still unreferenced right now.
pub fn clean_orphan_images(vault: &Vault, only: &[String]) -> Result<u32> {
    clean_orphan_images_with(vault, only, files::to_trash)
}

fn clean_orphan_images_with(vault: &Vault, only: &[String], dispose: impl Fn(&Path) -> Result<()>) -> Result<u32> {
    // Neither a draft checkpoint nor a save may add a reference between the check and the move.
    // Reading every note takes a while, so it is done without the lock first; the result
    // stands only if no checkpoint or save happened meanwhile, and is redone under the lock
    // otherwise.
    let seen = vault.documents.write().unwrap().writes();
    let mut scanned = HashSet::new();
    let mut candidates = disk_orphans(vault, Some(&mut scanned))?;
    let docs = vault.documents.write().unwrap();
    vault.require_writer()?;
    if docs.writes() != seen {
        scanned.clear();
        candidates = disk_orphans(vault, Some(&mut scanned))?;
    }
    let reviewed = std::mem::take(&mut *vault.orphan_review.lock().unwrap());
    let allowed: HashSet<&str> = only.iter().map(String::as_str).collect();
    let changed = || Error::new("cleanup_changed", "error.changedWhileMoving");
    let mut removed: u32 = 0;
    for orphan in protect_drafts(candidates, &docs, true)? {
        if !allowed.contains(orphan.as_str()) {
            continue;
        }
        let Some(revision) = reviewed.get(&orphan) else { continue };
        let name = files::basename(&orphan);
        let parent = files::dir_at(&vault.root, files::parent_path(&orphan))?;
        if !image_revision(&parent, name).is_ok_and(|now| now == *revision) {
            continue;
        }
        let result = documents::trash_file_with(&vault.root, &vault.root_path, &orphan, &revision.digest, |staging, absolute| {
            // The staged file is the one the user reviewed. Re-scan after staging so a
            // reference added externally during a long cleanup can still prevent disposal.
            if image_revision(staging, name)? != *revision {
                return Err(changed());
            }
            let scan = scan_vault(&vault.root)?;
            let names = HashSet::from([image_key(name)]);
            // Every readable body in the completed scan was clear of every returned
            // orphan. Re-open each note and re-parse anything with different bytes.
            let (found, unreadable) = disk_image_references(&vault.root, &scan, &names,
                |bytes| scanned.contains(&blake3::hash(bytes)));
            require_complete_scan(&unreadable)?;
            if !found.is_empty() {
                return Err(changed());
            }
            dispose(absolute).map_err(|_| {
                Error::new("trash", "error.partialImageCleanup").with_param("count", removed)
            })
        });
        match result {
            Ok(()) => removed = removed.saturating_add(1),
            Err(error) if error.code == "cleanup_changed" => (),
            Err(error) => return Err(error),
        }
    }
    Ok(removed)
}

fn crc32_update(crc: u32, bytes: &[u8]) -> u32 {
    let mut hasher = crc32fast::Hasher::new_with_initial(!crc);
    hasher.update(bytes);
    !hasher.finalize()
}

fn utc_civil(secs: i64) -> (i64, u32, u32, u32, u32, u32) {
    let days = secs.div_euclid(86_400);
    let rest = secs.rem_euclid(86_400) as u32;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe as i64 + era * 400 + i64::from(month <= 2);
    (year, month, day, rest / 3600, rest % 3600 / 60, rest % 60)
}

#[cfg(unix)]
fn local_civil(secs: i64) -> (i64, u32, u32, u32, u32, u32) {
    let time = secs as libc::time_t;
    // SAFETY: `tm` is plain data and `localtime_r` writes only into the buffer it is given.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    if unsafe { libc::localtime_r(&time, &mut tm) }.is_null() {
        return utc_civil(secs);
    }
    (
        i64::from(tm.tm_year) + 1900,
        tm.tm_mon as u32 + 1,
        tm.tm_mday as u32,
        tm.tm_hour as u32,
        tm.tm_min as u32,
        (tm.tm_sec as u32).min(59),
    )
}

#[cfg(not(unix))]
fn local_civil(secs: i64) -> (i64, u32, u32, u32, u32, u32) {
    utc_civil(secs)
}

/// MS-DOS (time, date) words as stored in ZIP headers. The format covers 1980 to 2107.
fn dos_datetime((year, month, day, hour, minute, second): (i64, u32, u32, u32, u32, u32)) -> (u16, u16) {
    if year < 1980 {
        return (0, (1 << 5) | 1);
    }
    let year = year.min(2107) as u32 - 1980;
    (
        ((hour << 11) | (minute << 5) | (second / 2)) as u16,
        ((year << 9) | (month << 5) | day) as u16,
    )
}

struct ZipRecord {
    name: Vec<u8>,
    crc: u32,
    size: u32,
    offset: u32,
    stamp: (u16, u16),
}

struct ZipWriter<W: Write + Seek> {
    out: W,
    written: u64,
    records: Vec<ZipRecord>,
    buffer: Vec<u8>,
}

impl<W: Write + Seek> ZipWriter<W> {
    fn new(out: W) -> Self {
        Self {
            out,
            written: 0,
            records: Vec::new(),
            buffer: vec![0; 128 * 1024],
        }
    }

    /// Small entries have their final header immediately, so adjacent notes share buffered
    /// writes. Larger entries stream through the same buffer and patch the header at the end.
    fn add(&mut self, archive_path: &str, mut data: impl Read, stamp: (u16, u16)) -> Result<String> {
        let too_large = || Error::new("size", "error.backupTooLarge");
        if self.records.len() >= ZIP_ENTRY_LIMIT {
            return Err(Error::new("size", "error.backupTooManyFiles"));
        }
        let name = archive_path.as_bytes();
        let name_len = u16::try_from(name.len()).map_err(|_| Error::new("path", "error.nameTooLong"))?;
        let offset = u32::try_from(self.written).map_err(|_| too_large())?;

        let mut filled = 0;
        while filled < self.buffer.len() {
            let count = data.read(&mut self.buffer[filled..])?;
            if count == 0 { break; }
            filled += count;
        }
        let mut size = filled as u64;
        let mut crc = crc32_update(u32::MAX, &self.buffer[..filled]);
        let mut digest = blake3::Hasher::new();
        digest.update(&self.buffer[..filled]);
        let mut header = Vec::with_capacity(30 + name.len());
        header.extend_from_slice(&0x0403_4B50u32.to_le_bytes());
        header.extend_from_slice(&20u16.to_le_bytes()); // version needed
        header.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 file name
        header.extend_from_slice(&0u16.to_le_bytes()); // stored
        header.extend_from_slice(&stamp.0.to_le_bytes());
        header.extend_from_slice(&stamp.1.to_le_bytes());
        header.extend_from_slice(&(!crc).to_le_bytes());
        header.extend_from_slice(&(filled as u32).to_le_bytes());
        header.extend_from_slice(&(filled as u32).to_le_bytes());
        header.extend_from_slice(&name_len.to_le_bytes());
        header.extend_from_slice(&0u16.to_le_bytes()); // extra length
        header.extend_from_slice(name);
        if self.written + header.len() as u64 + size > ZIP_BYTE_LIMIT {
            return Err(too_large());
        }
        self.out.write_all(&header)?;
        self.out.write_all(&self.buffer[..filled])?;
        if filled == self.buffer.len() {
            loop {
                let read = data.read(&mut self.buffer)?;
                if read == 0 { break; }
                size += read as u64;
                if self.written + header.len() as u64 + size > ZIP_BYTE_LIMIT {
                    return Err(too_large());
                }
                crc = crc32_update(crc, &self.buffer[..read]);
                digest.update(&self.buffer[..read]);
                self.out.write_all(&self.buffer[..read])?;
            }
        }
        let crc = !crc;
        let size = u32::try_from(size).map_err(|_| too_large())?;
        self.written += header.len() as u64 + u64::from(size);
        if size as usize != filled {
            self.out.seek(SeekFrom::Start(u64::from(offset) + 14))?;
            self.out.write_all(&crc.to_le_bytes())?;
            self.out.write_all(&size.to_le_bytes())?;
            self.out.write_all(&size.to_le_bytes())?;
            self.out.seek(SeekFrom::Start(self.written))?;
        }

        self.records.push(ZipRecord {
            name: name.to_vec(),
            crc,
            size,
            offset,
            stamp,
        });
        Ok(digest.finalize().to_hex().to_string())
    }

    /// Writes the central directory and returns the archive size and the output.
    fn finish(mut self) -> Result<(u64, W)> {
        let too_large = || Error::new("size", "error.backupTooLarge");
        let cd_offset = u32::try_from(self.written).map_err(|_| too_large())?;
        let cd_size = self.records.iter().map(|record| 46 + record.name.len() as u64).sum::<u64>();
        if cd_size > ZIP_DIRECTORY_LIMIT {
            return Err(Error::new("size", "error.backupIndexTooLarge"));
        }
        if self.written + cd_size + 22 > ZIP_BYTE_LIMIT {
            return Err(too_large());
        }
        for record in &self.records {
            let mut entry = Vec::with_capacity(46 + record.name.len());
            entry.extend_from_slice(&0x0201_4B50u32.to_le_bytes());
            entry.extend_from_slice(&20u16.to_le_bytes()); // version made by
            entry.extend_from_slice(&20u16.to_le_bytes()); // version needed
            entry.extend_from_slice(&0x0800u16.to_le_bytes());
            entry.extend_from_slice(&0u16.to_le_bytes());
            entry.extend_from_slice(&record.stamp.0.to_le_bytes());
            entry.extend_from_slice(&record.stamp.1.to_le_bytes());
            entry.extend_from_slice(&record.crc.to_le_bytes());
            entry.extend_from_slice(&record.size.to_le_bytes());
            entry.extend_from_slice(&record.size.to_le_bytes());
            entry.extend_from_slice(&(record.name.len() as u16).to_le_bytes());
            entry.extend_from_slice(&[0; 8]); // extra, comment, disk, internal attributes
            let directory = u32::from(record.name.ends_with(b"/")) << 4; // MS-DOS directory bit
            entry.extend_from_slice(&directory.to_le_bytes());
            entry.extend_from_slice(&record.offset.to_le_bytes());
            entry.extend_from_slice(&record.name);
            self.out.write_all(&entry)?;
        }
        let cd_size = cd_size as u32;
        let count = u16::try_from(self.records.len())
            .map_err(|_| Error::new("size", "error.backupTooManyFiles"))?;
        let mut eocd = Vec::with_capacity(22);
        eocd.extend_from_slice(&0x0605_4B50u32.to_le_bytes());
        eocd.extend_from_slice(&0u16.to_le_bytes());
        eocd.extend_from_slice(&0u16.to_le_bytes());
        eocd.extend_from_slice(&count.to_le_bytes());
        eocd.extend_from_slice(&count.to_le_bytes());
        eocd.extend_from_slice(&cd_size.to_le_bytes());
        eocd.extend_from_slice(&cd_offset.to_le_bytes());
        eocd.extend_from_slice(&0u16.to_le_bytes());
        self.out.write_all(&eocd)?;
        self.out.flush()?;
        Ok((self.written + u64::from(cd_size) + eocd.len() as u64, self.out))
    }
}

pub fn write_zip_backup(vault: &Vault, dest: &Path) -> Result<BackupResult> {
    write_zip(vault, dest, false)
}

fn write_zip(vault: &Vault, dest: &Path, automatic: bool) -> Result<BackupResult> {
    let documents = vault.documents.write().unwrap();
    vault.require_live()?;
    if !vault.backup_can_share_reads(dest) {
        return write_zip_contents(vault, dest, automatic, None);
    }
    // Clean opens may update navigation while the backup runs. Preserve the
    // navigation serialized before those opens, and keep every file mutation exclusive.
    let navigation = vault.preferences.lock().unwrap().clone();
    let _documents = std::sync::RwLockWriteGuard::downgrade(documents);
    write_zip_contents(vault, dest, automatic, Some(navigation))
}

fn write_zip_contents(vault: &Vault, dest: &Path, automatic: bool, navigation: Option<crate::library::Preferences>) -> Result<BackupResult> {
    let parent = dest
        .parent()
        .ok_or_else(|| Error::new("path", "error.invalidBackupDestination"))?;
    fs::create_dir_all(parent)?;
    let mut scan = scan_vault(&vault.root)?;
    if let Some(error) = scan.first_read_error.take().filter(|_| automatic) {
        return Err(error);
    }

    // A backup saved inside the vault must not swallow the archive it is replacing.
    let destination = dest
        .file_name()
        .and_then(|name| fs::canonicalize(parent).ok().map(|parent| parent.join(name)));
    if let Some(destination) = &destination {
        scan.files
            .retain(|item| &vault.root_path.join(&item.rel) != destination);
    }
    scan.files.sort_by(|a, b| a.rel.cmp(&b.rel));
    // A folder that holds no file and no folder gets an entry of its own; any other folder is
    // implied by the paths below it.
    let mut occupied: HashSet<&str> = scan.files.iter().map(|item| item.parent.as_str()).collect();
    occupied.extend(scan.dirs.iter().map(|(path, _)| files::parent_path(path)));
    let mut empty: Vec<&(String, i64)> = scan
        .dirs
        .iter()
        .filter(|(path, _)| !occupied.contains(path.as_str()))
        .collect();
    empty.sort();

    // Refuse before writing anything when the plain ZIP format cannot hold the vault.
    if scan.files.len() + empty.len() + 1 > ZIP_ENTRY_LIMIT {
        return Err(Error::new("size", "error.zipEntryLimit")
            .with_param("count", scan.files.len())
            .with_param("limit", ZIP_ENTRY_LIMIT));
    }
    let estimated = scan.files.iter().fold(22u64, |sum, item| {
        sum.saturating_add(item.size + 76 + 2 * item.rel.len() as u64)
    });
    let estimated = empty.iter().fold(estimated, |sum, (path, _)| {
        sum.saturating_add(78 + 2 * path.len() as u64)
    });
    if estimated > ZIP_BYTE_LIMIT {
        return Err(Error::new(
            "size",
            "error.libraryTooLargeToBackup",
        ));
    }

    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    let mut zip = ZipWriter::new(BufWriter::with_capacity(256 * 1024, temp.as_file_mut()));
    let mut dirs = DirCache::new(&vault.root);
    let mut missing = Vec::new();
    let mut archived = HashMap::new();

    for item in &scan.files {
        // Automatic backups must be complete before they can replace a known-good archive.
        let opened = dirs.get(&item.parent).and_then(|dir| {
            let version = crate::library::file_version(dir, &item.name)?;
            let file = files::open_file(dir, &item.name)?;
            let identity = files::file_identity(&file)?;
            Ok((version, file, identity))
        });
        match opened {
            Ok((version, file, identity)) => {
                let digest = zip.add(&item.rel, file, dos_datetime(local_civil(item.modified)))?;
                archived.insert(item.rel.as_str(), (version, ImageRevision { identity, digest }));
            }
            Err(error) if automatic && !unremarkable(&item.name) => return Err(error),
            Err(_) => missing.push(item.rel.clone()),
        }
    }
    for (path, modified) in empty {
        zip.add(&format!("{path}/"), std::io::empty(), dos_datetime(local_civil(*modified)))?;
    }

    let mut prefs = vault.preferences.lock().unwrap().clone();
    if let Some(navigation) = navigation {
        prefs.recent = navigation.recent;
        prefs.last_path = navigation.last_path;
        prefs.draft_id = navigation.draft_id;
    }
    if let Ok(meta_bytes) = serde_json::to_vec_pretty(&prefs) {
        let now = UNIX_EPOCH
            .elapsed()
            .map_or(0, |elapsed| elapsed.as_secs() as i64);
        zip.add(
            ".nolora-meta/preferences.json",
            meta_bytes.as_slice(),
            dos_datetime(local_civil(now)),
        )?;
    }

    let files = zip.records.iter().filter(|record| !record.name.ends_with(b"/")).count() as u32;
    let (total_bytes, writer) = zip.finish()?;
    drop(writer);
    verify_backup_snapshot(vault, &scan, destination.as_deref(), &archived)?;
    for path in missing {
        scan.skip(path);
    }
    temp.as_file().sync_all()?;
    if automatic {
        temp.persist_noclobber(dest).map_err(|error| error.error)?;
    } else {
        temp.persist(dest).map_err(|error| error.error)?;
    }
    files::sync_dir(&files::root_handle(parent)?)?;

    Ok(BackupResult {
        path: dest.to_string_lossy().into_owned(),
        files,
        bytes: total_bytes,
        skipped: scan.skipped,
        skipped_paths: scan.skipped_paths,
    })
}

fn verify_backup_snapshot(
    vault: &Vault,
    original: &Scan,
    destination: Option<&Path>,
    archived: &HashMap<&str, (crate::library::FileVersion, ImageRevision)>,
) -> Result<()> {
    let changed = || Error::conflict("error.filePathChanged");
    let mut latest = scan_vault(&vault.root)?;
    latest.files.retain(|item| destination != Some(vault.root_path.join(&item.rel).as_path()));
    latest.files.sort_by(|a, b| a.rel.cmp(&b.rel));
    if !original.files.iter().map(|item| &item.rel).eq(latest.files.iter().map(|item| &item.rel))
        || !original.dirs.iter().map(|item| &item.0).eq(latest.dirs.iter().map(|item| &item.0))
    {
        return Err(changed());
    }
    let mut dirs = DirCache::new(&vault.root);
    for item in latest.files {
        let dir = dirs.get(&item.parent)?;
        if let Some((version, included)) = archived.get(item.rel.as_str()) {
            if crate::library::file_version(dir, &item.name).ok().as_ref() != Some(version)
                || image_revision(dir, &item.name).ok().as_ref() != Some(included)
                || crate::library::file_version(dir, &item.name).ok().as_ref() != Some(version)
            {
                return Err(changed());
            }
        } else if files::open_file(dir, &item.name).is_ok() {
            return Err(changed());
        }
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
struct AutomaticBackup {
    path: PathBuf,
    revision: ImageRevision,
}

/// Writes a backup into `dir` without asking, then deletes this library's older automatic
/// backups there beyond the newest `keep`. Only unchanged archives recorded when this
/// library wrote them are eligible. Older builds did not record their backup ownership.
pub fn backup_to(vault: &Vault, dir: &Path, date: &str, keep: u32) -> Result<BackupResult> {
    let _backup = vault.backup_rotation.lock().unwrap();
    vault.require_live()?;
    if !dir.is_absolute() {
        return Err(Error::new("path", "error.invalidBackupFolder"));
    }
    let dir = fs::canonicalize(dir)
        .map_err(|_| Error::new("missing", "error.backupFolderUnavailable"))?;
    if !dir.is_dir() {
        return Err(Error::new("path", "error.backupDestinationNotFolder"));
    }
    // Inside the library every backup would swallow the ones before it.
    if dir.starts_with(&vault.root_path) {
        return Err(Error::new("path", "error.backupInsideLibrary"));
    }
    let prefix = format!("{}-backup-", vault.info().name);
    let suffix = format!("-{}.zip", &vault.id.simple().to_string()[..8]);
    let now = UNIX_EPOCH
        .elapsed()
        .map_or(0, |elapsed| elapsed.as_secs() as i64);
    let (_, _, _, hour, minute, second) = local_civil(now);
    let stamp = format!("{date}-{hour:02}{minute:02}{second:02}");
    let mut dest = dir.join(format!("{prefix}{stamp}{suffix}"));
    let mut serial = 1;
    while dest.symlink_metadata().is_ok() {
        serial += 1;
        dest = dir.join(format!("{prefix}{stamp}-{serial}{suffix}"));
    }
    // A read failure must keep the last complete automatic backup available.
    let result = write_zip(vault, &dest, true)?;
    let _documents = vault.documents.write().unwrap();
    if vault.require_writer().is_ok() {
        rotate_backups(vault, &dir, dest, keep)?;
    }
    Ok(result)
}

fn rotate_backups(vault: &Vault, path: &Path, dest: PathBuf, keep: u32) -> Result<()> {
    let manifest = vault.backup_records_path();
    let mut owned: Vec<AutomaticBackup> = files::read_json_or_default(&manifest)?;
    let dir = files::root_handle(path)?;
    let name = dest.file_name().and_then(|name| name.to_str())
        .ok_or_else(|| Error::new("path", "error.invalidBackupDestination"))?;
    let revision = image_revision(&dir, name)?;
    owned.retain(|backup| backup.path != dest);
    owned.push(AutomaticBackup { path: dest, revision });
    // Record the new archive before removing any old one.
    files::atomic_json(&manifest, &owned)?;

    let mut kept = 0u32;
    let mut remaining = Vec::new();
    for backup in owned.into_iter().rev() {
        if backup.path.parent() != Some(path) {
            remaining.push(backup);
            continue;
        }
        let Some(name) = backup.path.file_name().and_then(|name| name.to_str()) else { continue };
        let identity = files::open_file(&dir, name).and_then(|file| files::file_identity(&file));
        if !identity.is_ok_and(|current| current == backup.revision.identity) {
            continue;
        }
        if kept < keep.max(1) {
            kept += 1;
            remaining.push(backup);
            continue;
        }
        let staged = files::hidden_name(uuid::Uuid::new_v4(), "rotation");
        if !image_revision(&dir, name).is_ok_and(|current| current == backup.revision) {
            continue;
        }
        if files::relocate(&dir, path, name, &dir, path, &staged).is_err() {
            remaining.push(backup);
            continue;
        }
        if image_revision(&dir, &staged).is_ok_and(|current| current == backup.revision) {
            if dir.remove_file(&staged).is_ok() {
                continue;
            }
        }
        if files::relocate(&dir, path, &staged, &dir, path, name).is_err() {
            return Err(Error::conflict("error.fileKeptAt")
                .with_param("path", path.join(staged).to_string_lossy().into_owned()));
        }
        remaining.push(backup);
    }
    remaining.reverse();
    files::atomic_json(&manifest, &remaining)
}

#[derive(Debug, Serialize)]
pub struct Restored {
    pub path: String,
    pub files: u64,
}

struct Archived {
    path: String,
    directory: bool,
    offset: u64,
    size: u64,
    crc: u32,
    stamp: (u16, u16),
}

fn unreadable_archive() -> Error {
    Error::new("format", "error.foreignBackup")
}

/// Reads and checks the whole table of contents, so that nothing is created for an archive
/// that would be refused part of the way through.
fn read_archive(file: &mut fs::File) -> Result<Vec<Archived>> {
    let word = |bytes: &[u8], at: usize| u16::from_le_bytes([bytes[at], bytes[at + 1]]);
    let long = |bytes: &[u8], at: usize| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap());
    let length = file.metadata()?.len();
    // The end record is the last thing in the file, followed at most by a 64 KiB comment.
    let mut tail = vec![0; length.min(22 + u64::from(u16::MAX)) as usize];
    file.seek(SeekFrom::Start(length - tail.len() as u64))?;
    file.read_exact(&mut tail)?;
    let end = tail
        .windows(22)
        .rposition(|window| window.starts_with(b"PK\x05\x06"))
        .map(|at| &tail[at..at + 22])
        .ok_or_else(unreadable_archive)?;
    let (count, size, start) = (word(end, 10), u64::from(long(end, 12)), u64::from(long(end, 16)));
    if start == u64::from(u32::MAX) || start + size > length || size > ZIP_DIRECTORY_LIMIT {
        return Err(unreadable_archive());
    }
    let mut directory = vec![0; size as usize];
    file.seek(SeekFrom::Start(start))?;
    file.read_exact(&mut directory)?;

    let mut entries = Vec::with_capacity(usize::from(count));
    let (mut at, mut total) = (0, 0u64);
    for _ in 0..count {
        let header = directory.get(at..at + 46).ok_or_else(unreadable_archive)?;
        if !header.starts_with(b"PK\x01\x02") {
            return Err(unreadable_archive());
        }
        let name_end = at + 46 + usize::from(word(header, 28));
        let name = directory
            .get(at + 46..name_end)
            .and_then(|name| std::str::from_utf8(name).ok())
            .ok_or_else(unreadable_archive)?;
        at = name_end + usize::from(word(header, 30)) + usize::from(word(header, 32));
        if word(header, 8) & 1 != 0 || word(header, 10) != 0 {
            return Err(Error::new(
                "format",
                "error.compressedBackup",
            ));
        }
        let (size, offset) = (u64::from(long(header, 20)), u64::from(long(header, 42)));
        total += size;
        if size != u64::from(long(header, 24)) || offset + 30 + size > start || total > length {
            return Err(unreadable_archive());
        }
        // The app's own record of preferences belongs to the old library, not to its files.
        if name.starts_with(".nolora-meta/") {
            continue;
        }
        let path = name.strip_suffix('/').unwrap_or(name);
        // Unix mode bits in the high half of the attributes: a symbolic link.
        let link = (long(header, 38) >> 16) & 0o170000 == 0o120000;
        if link || files::validate_path(path).is_err() {
            return Err(Error::new("path", "error.invalidBackupEntry").with_param("name", name));
        }
        entries.push(Archived {
            path: path.to_owned(),
            directory: name.ends_with('/'),
            offset,
            size,
            crc: long(header, 16),
            stamp: (word(header, 12), word(header, 14)),
        });
    }
    // The exact maximum ZIP32 count is valid when this consumes the complete directory.
    // Reject a ZIP64 sentinel count for a larger directory rather than restoring a prefix.
    if at != directory.len() {
        return Err(unreadable_archive());
    }
    Ok(entries)
}

#[cfg(unix)]
fn dos_time((time, date): (u16, u16)) -> Option<std::time::SystemTime> {
    // SAFETY: `tm` is plain data, and `mktime` reads and normalizes only that buffer.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    tm.tm_year = i32::from(date >> 9) + 80;
    tm.tm_mon = i32::from((date >> 5) & 15) - 1;
    tm.tm_mday = i32::from(date & 31);
    tm.tm_hour = i32::from(time >> 11);
    tm.tm_min = i32::from((time >> 5) & 63);
    tm.tm_sec = i32::from(time & 31) * 2;
    tm.tm_isdst = -1;
    let seconds = unsafe { libc::mktime(&mut tm) };
    (seconds > 0).then(|| UNIX_EPOCH + std::time::Duration::from_secs(seconds as u64))
}

#[cfg(not(unix))]
fn dos_time(_: (u16, u16)) -> Option<std::time::SystemTime> {
    None
}

fn extract(file: &mut fs::File, entries: &[Archived], folder: &Path) -> Result<u64> {
    let damaged = || Error::new("format", "error.damagedBackup");
    // Every path is resolved beneath this handle and nothing existing is ever opened.
    let root = files::root_handle(folder)?;
    let mut options = cap_std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    let mut buffer = vec![0u8; 128 * 1024];
    let mut restored = 0;
    for entry in entries {
        if entry.directory {
            root.create_dir_all(&entry.path)?;
            continue;
        }
        let parent = files::parent_path(&entry.path);
        if !parent.is_empty() {
            root.create_dir_all(parent)?;
        }
        let mut header = [0u8; 30];
        file.seek(SeekFrom::Start(entry.offset))?;
        file.read_exact(&mut header)?;
        if !header.starts_with(b"PK\x03\x04") {
            return Err(damaged());
        }
        let name = i64::from(u16::from_le_bytes([header[26], header[27]]));
        let extra = i64::from(u16::from_le_bytes([header[28], header[29]]));
        file.seek(SeekFrom::Current(name + extra))?;
        let mut out = files::dir_at(&root, parent)?.open_with(files::basename(&entry.path), &options)?;
        let (mut left, mut crc) = (entry.size, 0xFFFF_FFFFu32);
        while left > 0 {
            let wanted = left.min(buffer.len() as u64) as usize;
            file.read_exact(&mut buffer[..wanted]).map_err(|_| damaged())?;
            crc = crc32_update(crc, &buffer[..wanted]);
            out.write_all(&buffer[..wanted])?;
            left -= wanted as u64;
        }
        if !crc != entry.crc {
            return Err(damaged());
        }
        if let Some(time) = dos_time(entry.stamp) {
            let _ = out.into_std().set_modified(time);
        }
        restored += 1;
    }
    Ok(restored)
}

/// Unpacks a backup into a new folder beside it, named after the archive. Nothing that
/// already exists is written to, and a failed restore leaves no folder behind.
pub fn restore_zip(archive: &Path) -> Result<Restored> {
    let mut file = fs::File::open(archive)?;
    let entries = read_archive(&mut file)?;
    let parent = archive
        .parent()
        .ok_or_else(|| Error::new("path", "error.invalidBackupPath"))?;
    let stem = archive
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("Nolora 备份");
    let mut folder = parent.join(stem);
    let mut serial = 1;
    loop {
        match fs::create_dir(&folder) {
            Ok(()) => break,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && serial < 1000 => {
                serial += 1;
                folder = parent.join(format!("{stem} {serial}"));
            }
            Err(e) => return Err(e.into()),
        }
    }
    match extract(&mut file, &entries, &folder) {
        Ok(files) => Ok(Restored {
            path: folder.to_string_lossy().into_owned(),
            files,
        }),
        Err(error) => {
            let _ = fs::remove_dir_all(&folder);
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn marked(text: &str, names: &[&str]) -> Vec<String> {
        let names: HashSet<String> = names.iter().map(|name| image_key(name)).collect();
        let mut found = HashSet::new();
        mark_references(&image_key(text), &names, &mut found);
        if text.contains('%') {
            let decoded = percent_decode_str(text).decode_utf8_lossy();
            mark_references(&image_key(&decoded), &names, &mut found);
        }
        let mut found: Vec<String> = found.into_iter().collect();
        found.sort();
        found
    }

    #[test]
    fn finds_image_references_however_they_are_written() {
        let names = ["截图 1.png", "a.png", "Photo.JPG", "20260101120000-ab12.webp", "unused.png"];
        assert_eq!(marked("![x](assets/截图%201.png)", &names), ["截图 1.png"]);
        assert_eq!(marked("![x](<../assets/截图 1.png>)", &names), ["截图 1.png"]);
        assert_eq!(
            marked("![x](assets/%E6%88%AA%E5%9B%BE%201.png)", &names),
            ["截图 1.png"]
        );
        assert_eq!(marked("<img src=\"assets/a.png\" width=3>", &names), ["a.png"]);
        assert_eq!(marked("see photo.jpg here", &names), ["photo.jpg"]);
        assert_eq!(
            marked("{\"image\":\"../assets/20260101120000-ab12.webp\"}", &names),
            ["20260101120000-ab12.webp"]
        );
        // Decomposed characters (macOS file names) match composed ones.
        assert_eq!(marked("![](assets/cafe\u{301}.png)", &["café.png"]), ["café.png"]);
        assert!(marked("a.pngx and banana.png and a.pn", &names).is_empty());
        assert!(marked("no images here.", &names).is_empty());
    }

    #[test]
    fn scans_cleans_and_backs_up_a_real_vault() {
        let run = tempfile::tempdir().unwrap();
        let root_path = fs::canonicalize(run.path()).unwrap().join("vault");
        let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
        fs::create_dir_all(root_path.join("assets")).unwrap();
        fs::create_dir_all(root_path.join("子目录")).unwrap();
        fs::create_dir_all(root_path.join(".obsidian")).unwrap();
        for name in ["截图 1.png", "used.png", "orphan.png", "keep-me.png"] {
            fs::write(root_path.join("assets").join(name), png).unwrap();
        }
        // Written by another editor: only the space is percent-encoded.
        fs::write(root_path.join("笔记.md"), "# 标题\n\n![图](assets/截图%201.png)\n").unwrap();
        fs::write(root_path.join("子目录/内页.md"), "<img src=\"../assets/used.png\">\n").unwrap();
        fs::write(root_path.join(".obsidian/app.json"), "{}").unwrap();
        fs::write(root_path.join(".DS_Store"), "x").unwrap();
        fs::write(root_path.join(".hidden.md"), "![](assets/orphan.png)").unwrap();
        fs::write(root_path.join("big.bin"), vec![9u8; 300_000]).unwrap();
        fs::write(root_path.join("旧备份.zip"), "previous archive").unwrap();
        #[cfg(unix)]
        {
            let outside = run.path().join("outside");
            fs::create_dir_all(&outside).unwrap();
            fs::write(outside.join("secret.md"), "outside the vault").unwrap();
            std::os::unix::fs::symlink(&outside, root_path.join("外链")).unwrap();
        }

        let root = files::root_handle(&root_path).unwrap();
        let identity = files::directory_identity(&root, &root_path).unwrap();
        let (vault, _updates) = Vault::new(
            root_path.clone(),
            root,
            identity,
            uuid::Uuid::new_v4(),
            &run.path().join("data"),
            &run.path().join("cache"),
        )
        .unwrap();

        let stats = collect_stats(&vault).unwrap();
        assert_eq!((stats.notes, stats.folders, stats.images), (2, 2, 4));
        assert_eq!(stats.orphan_images, 2);
        assert_eq!(
            list_orphan_images(&vault).unwrap(),
            ["assets/keep-me.png", "assets/orphan.png"]
        );

        // A previously offered candidate may have been added to a recoverable draft meanwhile.
        let draft = documents::Snapshot {
            path: "笔记.md".into(),
            draft_id: uuid::Uuid::new_v4(),
            edit_seq: 1,
            base_revision: Some(files::hash(&fs::read(root_path.join("笔记.md")).unwrap())),
            format: Default::default(),
            text: "![](assets/keep%2Dme.png)".into(),
        };
        vault
            .documents
            .write()
            .unwrap()
            .checkpoint(&vault.root, draft)
            .unwrap();
        assert_eq!(list_orphan_images(&vault).unwrap(), ["assets/orphan.png"]);
        assert_eq!(collect_stats(&vault).unwrap().orphan_images, 1);
        assert_eq!(
            clean_orphan_images(&vault, &["assets/keep-me.png".into()]).unwrap(),
            0
        );
        assert!(root_path.join("assets/keep-me.png").is_file());

        let damaged = run
            .path()
            .join("data/libraries")
            .join(vault.id.to_string())
            .join("drafts")
            .join(format!("{}.json", uuid::Uuid::new_v4()));
        // A damaged draft record is set aside instead of blocking every listing, and whatever
        // its raw text mentions stays protected.
        fs::write(&damaged, "{\"text\":\"![](assets/orphan.png)").unwrap();
        assert!(list_orphan_images(&vault).unwrap().is_empty());
        let aside = damaged.with_extension("json.corrupt");
        assert!(!damaged.exists() && aside.is_file());
        assert_eq!(vault.documents.write().unwrap().drafts().unwrap().len(), 1);
        assert_eq!(
            clean_orphan_images(&vault, &["assets/orphan.png".into()]).unwrap(),
            0
        );
        assert!(root_path.join("assets/orphan.png").is_file());
        fs::remove_file(aside).unwrap();
        assert_eq!(list_orphan_images(&vault).unwrap(), ["assets/orphan.png"]);

        // A note that cannot be read may reference anything: cleanup refuses to guess.
        fs::write(root_path.join("坏.md"), [0xffu8, 0xfe, 0x00]).unwrap();
        assert_eq!(list_orphan_images(&vault).unwrap_err().code, "unreadable");
        assert_eq!(
            clean_orphan_images(&vault, &["assets/orphan.png".to_owned()])
                .unwrap_err()
                .code,
            "unreadable"
        );
        assert!(root_path.join("assets/orphan.png").exists());

        // The destination sits inside the vault and replaces an older archive.
        let dest = root_path.join("旧备份.zip");
        let backup = write_zip_backup(&vault, &dest).unwrap();
        let mut skipped = backup.skipped_paths.clone();
        skipped.sort();
        let mut expected = vec![".hidden.md".to_owned(), ".obsidian/".to_owned()];
        if cfg!(unix) {
            expected.push("外链".to_owned());
        }
        assert_eq!(skipped, expected);
        assert_eq!(backup.skipped as usize, expected.len());
        // 3 notes, 4 images and big.bin, plus the preferences entry; not the archive itself.
        assert_eq!(backup.files, 9);

        let zip = fs::read(&dest).unwrap();
        assert_eq!(backup.bytes, zip.len() as u64);
        let eocd = &zip[zip.len() - 22..];
        assert_eq!(u16::from_le_bytes([eocd[10], eocd[11]]), 9);
        let mut at = u32::from_le_bytes(eocd[16..20].try_into().unwrap()) as usize;
        let mut names = Vec::new();
        for _ in 0..9 {
            assert_eq!(&zip[at..at + 4], b"PK\x01\x02");
            let date = u16::from_le_bytes([zip[at + 14], zip[at + 15]]);
            assert!(date >> 9 >= 2026 - 1980, "entries carry real modification dates");
            let crc = u32::from_le_bytes(zip[at + 16..at + 20].try_into().unwrap());
            let size = u32::from_le_bytes(zip[at + 20..at + 24].try_into().unwrap()) as usize;
            let name_len = u16::from_le_bytes([zip[at + 28], zip[at + 29]]) as usize;
            let offset = u32::from_le_bytes(zip[at + 42..at + 46].try_into().unwrap()) as usize;
            let name = std::str::from_utf8(&zip[at + 46..at + 46 + name_len]).unwrap().to_owned();
            // The local header repeats the name, and the stored bytes match the checksum.
            let local_name = u16::from_le_bytes([zip[offset + 26], zip[offset + 27]]) as usize;
            let data = &zip[offset + 30 + local_name..offset + 30 + local_name + size];
            assert_eq!(!crc32_update(0xFFFF_FFFF, data), crc, "{name}");
            if name == "big.bin" {
                assert_eq!(size, 300_000);
            }
            names.push(name);
            at += 46 + name_len;
        }
        assert!(names.contains(&"assets/截图 1.png".to_owned()));
        assert!(names.contains(&"子目录/内页.md".to_owned()));
        assert!(!names.iter().any(|name| name.contains("备份") || name.contains("secret") || name.starts_with('.') && !name.starts_with(".nolora-meta/")));

        // Lets an outside tool check the archive too.
        if let Ok(copy) = std::env::var("NOLORA_TEST_ZIP_OUT") {
            fs::copy(&dest, copy).unwrap();
        }
    }

    #[test]
    fn dos_stamps_cover_the_format_range() {
        assert_eq!(dos_datetime((1979, 12, 31, 23, 59, 59)), (0, 0x21));
        assert_eq!(
            dos_datetime((2026, 11, 27, 21, 19, 58)),
            ((21 << 11) | (19 << 5) | 29, ((2026 - 1980) << 9) | (11 << 5) | 27)
        );
        assert_eq!(utc_civil(0), (1970, 1, 1, 0, 0, 0));
        assert_eq!(utc_civil(951_782_400), (2000, 2, 29, 0, 0, 0));
        assert_eq!(utc_civil(1_795_814_398), (2026, 11, 27, 21, 19, 58));
    }

    #[test]
    fn streams_entries_into_a_valid_archive() {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let big = vec![7u8; 300_000];
        zip.add("笔记/a.md", "hello".as_bytes(), (1, 2)).unwrap();
        zip.add("assets/big.bin", big.as_slice(), (3, 4)).unwrap();
        zip.add("empty.md", "".as_bytes(), (0, 0x21)).unwrap();
        let (total, out) = zip.finish().unwrap();
        let bytes = out.into_inner();
        assert_eq!(total, bytes.len() as u64);

        // End of central directory: three entries, and the directory sits where it says.
        let eocd = &bytes[bytes.len() - 22..];
        assert_eq!(&eocd[..4], b"PK\x05\x06");
        assert_eq!(u16::from_le_bytes([eocd[10], eocd[11]]), 3);
        let cd_offset = u32::from_le_bytes(eocd[16..20].try_into().unwrap()) as usize;
        assert_eq!(&bytes[cd_offset..cd_offset + 4], b"PK\x01\x02");

        // First local header carries the patched checksum and size of "hello".
        assert_eq!(&bytes[..4], b"PK\x03\x04");
        assert_eq!(u32::from_le_bytes(bytes[14..18].try_into().unwrap()), 0x3610_A686);
        assert_eq!(u32::from_le_bytes(bytes[18..22].try_into().unwrap()), 5);
        let name_len = u16::from_le_bytes([bytes[26], bytes[27]]) as usize;
        assert_eq!(&bytes[30..30 + name_len], "笔记/a.md".as_bytes());
        assert_eq!(&bytes[30 + name_len..35 + name_len], b"hello");

        // Second entry starts right after the first and holds the streamed payload.
        let second = 35 + name_len;
        assert_eq!(&bytes[second..second + 4], b"PK\x03\x04");
        assert_eq!(
            u32::from_le_bytes(bytes[second + 18..second + 22].try_into().unwrap()),
            300_000
        );
        assert_eq!(!crc32_update(0xFFFF_FFFF, b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn gbk_notes_keep_their_referenced_images() {
        let run = tempfile::tempdir().unwrap();
        let root_path = fs::canonicalize(run.path()).unwrap().join("vault");
        let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
        fs::create_dir_all(root_path.join("assets")).unwrap();
        fs::write(root_path.join("assets/gbk-used.png"), png).unwrap();
        fs::write(root_path.join("assets/gbk-orphan.png"), png).unwrap();

        // GBK bytes for "# 中文笔记\n\n![](assets/gbk-used.png)\n"
        let mut gbk = vec![b'#', b' ', 0xd6, 0xd0, 0xce, 0xc4, 0xb1, 0xca, 0xbc, 0xc7];
        gbk.extend_from_slice(b"\n\n![](assets/gbk-used.png)\n");
        assert!(documents::decode(&gbk).is_err());
        fs::write(root_path.join("旧笔记.md"), gbk).unwrap();

        let root = files::root_handle(&root_path).unwrap();
        let identity = files::directory_identity(&root, &root_path).unwrap();
        let (vault, _updates) = Vault::new(
            root_path.clone(),
            root,
            identity,
            uuid::Uuid::new_v4(),
            &run.path().join("data"),
            &run.path().join("cache"),
        )
        .unwrap();

        let stats = collect_stats(&vault).unwrap();
        assert_eq!(stats.notes, 1);
        assert_eq!(stats.images, 2);
        assert_eq!(stats.orphan_images, 1);
        assert_eq!(list_orphan_images(&vault).unwrap(), ["assets/gbk-orphan.png"]);

        // Truly binary `.md` content still blocks cleanup rather than guessing.
        fs::write(root_path.join("坏.md"), [0xffu8, 0xfe, 0x00]).unwrap();
        assert_eq!(list_orphan_images(&vault).unwrap_err().code, "unreadable");
    }
}

#[cfg(test)]
mod persistence_invariants {
    use super::*;

    #[test]
    fn references_with_markdown_entities_and_escapes_protect_local_images() {
        let run = tempfile::tempdir().unwrap();
        let vault = crate::tests::pbt::vault_at(run.path());
        fs::create_dir(vault.root_path.join("assets")).unwrap();
        for name in ["a&b.png", "c(d).png", "unused.png"] {
            fs::write(vault.root_path.join("assets").join(name), b"fixture").unwrap();
        }
        fs::write(vault.root_path.join("note.md"), r"![](assets/a&amp;b.png) ![](assets/c\(d\).png)").unwrap();
        assert_eq!(list_orphan_images(&vault).unwrap(), ["assets/unused.png"]);
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_note_directory_blocks_cleanup() {
        use std::os::unix::fs::PermissionsExt;
        let run = tempfile::tempdir().unwrap();
        let vault = crate::tests::pbt::vault_at(run.path());
        fs::create_dir(vault.root_path.join("assets")).unwrap();
        fs::write(vault.root_path.join("assets/keep.png"), b"fixture").unwrap();
        let denied = vault.root_path.join("locked");
        fs::create_dir(&denied).unwrap();
        fs::write(denied.join("hidden.md"), b"![](../assets/keep.png)").unwrap();
        assert!(list_orphan_images(&vault).unwrap().is_empty());
        fs::set_permissions(&denied, fs::Permissions::from_mode(0o000)).unwrap();
        let access = fs::read(denied.join("hidden.md"));
        let result = list_orphan_images(&vault);
        fs::set_permissions(&denied, fs::Permissions::from_mode(0o700)).unwrap();
        if let Err(error) = access {
            assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
            assert_eq!(result.unwrap_err().code, "unreadable");
        } else {
            // A privileged CI process can still see the reference.
            assert!(result.unwrap().is_empty());
        }
        assert!(vault.root_path.join("assets/keep.png").is_file());
    }

    #[test]
    fn cleanup_keeps_a_replaced_image_and_rechecks_new_external_links() {
        let run = tempfile::tempdir().unwrap();
        let vault = crate::tests::pbt::vault_at(run.path());
        let assets = vault.root_path.join("assets");
        fs::create_dir(&assets).unwrap();
        for name in ["a.png", "b.png", "replaced.png"] {
            fs::write(assets.join(name), b"fixture").unwrap();
        }
        let note = vault.root_path.join("late.md");
        fs::write(&note, [b'.'; b"![](assets/b.png)".len()]).unwrap();
        let stamp = fs::metadata(&note).unwrap().modified().unwrap();
        let candidates = list_orphan_images(&vault).unwrap();
        assert_eq!(candidates.len(), 3);
        fs::rename(assets.join("replaced.png"), assets.join("before.png")).unwrap();
        fs::write(assets.join("replaced.png"), b"fixture").unwrap();
        let count = clean_orphan_images_with(&vault, &candidates, |staged| {
            assert_eq!(staged.file_name().unwrap(), "a.png");
            // An external rewrite keeps both the length and the modification time.
            fs::write(&note, b"![](assets/b.png)")?;
            crate::tests::set_modified(&note, stamp)?;
            fs::remove_file(staged)?;
            Ok(())
        }).unwrap();
        assert_eq!(count, 1);
        assert!(!assets.join("a.png").exists());
        assert!(assets.join("b.png").exists());
        assert!(assets.join("replaced.png").exists());
    }

    #[test]
    fn clean_reads_share_a_backup_and_keep_its_original_navigation() {
        use std::{sync::mpsc, thread, time::Duration};
        let run = tempfile::tempdir().unwrap();
        let vault = crate::tests::pbt::vault_at(run.path());
        for name in ["a.md", "b.md"] { fs::write(vault.root_path.join(name), name).unwrap(); }
        vault.read_document("a.md", None, false).unwrap();
        let zip = run.path().join("snapshot.zip");
        assert!(vault.backup_can_share_reads(&zip));
        assert!(!vault.backup_can_share_reads(&vault.root_path.join("snapshot.md")));
        let preferences = run.path().join("data/libraries").join(vault.id.to_string()).join("preferences.json");
        assert!(!vault.backup_can_share_reads(&preferences));
        let navigation = vault.preferences.lock().unwrap().clone();
        let guard = vault.documents.read().unwrap();
        assert!(vault.documents.try_write().is_err());
        let (sent, received) = mpsc::channel();
        let reader = vault.clone();
        let thread = thread::spawn(move || {
            let doc = reader.read_document("b.md", None, true).unwrap();
            assert_eq!(reader.preferences.lock().unwrap().last_path.as_deref(), Some("a.md"));
            reader.read_document("b.md", None, false).unwrap();
            sent.send(doc.text).ok();
        });
        let result = received.recv_timeout(Duration::from_secs(5));
        drop(guard);
        thread.join().unwrap();
        assert_eq!(result.unwrap(), "b.md");
        assert_eq!(vault.preferences.lock().unwrap().last_path.as_deref(), Some("b.md"));
        let bytes = serde_json::to_vec_pretty(&navigation).unwrap();
        write_zip_contents(&vault, &zip, false, Some(navigation)).unwrap();
        assert!(fs::read(zip).unwrap().windows(bytes.len()).any(|part| part == bytes));
    }

    #[test]
    fn maximum_zip32_entry_count_round_trips() {
        let run = match std::env::var_os("SSD_DEV_TMP_DIR") {
            Some(dir) => tempfile::tempdir_in(dir),
            None => tempfile::tempdir(),
        }.unwrap();
        let archive = run.path().join("max.zip");
        let mut zip = ZipWriter::new(BufWriter::new(fs::File::create(&archive).unwrap()));
        for i in 1..ZIP_ENTRY_LIMIT {
            zip.add(&format!("{i}.md"), std::io::empty(), (0, 0)).unwrap();
        }
        zip.add(".nolora-meta/preferences.json", &b"{}"[..], (0, 0)).unwrap();
        assert_eq!(zip.add("extra.md", std::io::empty(), (0, 0)).unwrap_err().code, "size");
        zip.finish().unwrap();
        let records = read_archive(&mut fs::File::open(archive).unwrap()).unwrap();
        assert_eq!(records.len(), ZIP_ENTRY_LIMIT - 1);
        assert_eq!(records.last().unwrap().path, "65534.md");
    }

    #[test]
    fn backup_refuses_archived_bytes_that_disagree_with_the_library() {
        let run = tempfile::tempdir().unwrap();
        let vault = crate::tests::pbt::vault_at(run.path());
        for name in ["a.md", "b.md"] {
            fs::write(vault.root_path.join(name), b"0").unwrap();
        }
        let original = scan_vault(&vault.root).unwrap();
        let mut archived = HashMap::new();
        let captured = |name| (
            crate::library::file_version(&vault.root, name).unwrap(),
            image_revision(&vault.root, name).unwrap(),
        );
        archived.insert("a.md", captured("a.md"));
        fs::write(vault.root_path.join("a.md"), b"1").unwrap();
        fs::write(vault.root_path.join("b.md"), b"1").unwrap();
        archived.insert("b.md", captured("b.md"));
        assert_eq!(verify_backup_snapshot(&vault, &original, None, &archived).unwrap_err().code, "conflict");
        archived.insert("a.md", captured("a.md"));
        verify_backup_snapshot(&vault, &original, None, &archived).unwrap();
    }

    #[test]
    fn rotation_keeps_a_manual_archive_with_an_automatic_name() {
        let run = tempfile::tempdir().unwrap();
        let vault = crate::tests::pbt::vault_at(run.path());
        fs::write(vault.root_path.join("note.md"), b"note").unwrap();
        let folder = run.path().join("backups");
        fs::create_dir(&folder).unwrap();
        let suffix = &vault.id.simple().to_string()[..8];
        let named_like_automatic = folder.join(format!("vault-backup-20191231-100000-{suffix}.zip"));
        write_zip_backup(&vault, &named_like_automatic).unwrap();
        let rotated = backup_to(&vault, &folder, "20261202", 1).unwrap();
        let _ = backup_to(&vault, &folder, "20261202", 1).unwrap();
        assert!(named_like_automatic.exists());
        assert!(!Path::new(&rotated.path).exists());
    }
}
