use crate::{
    files::{self, Error, Result},
    library::{self, Catalog, Note, Vault},
};
use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    cmp::Reverse,
    collections::{BinaryHeap, HashMap},
    io::{self, Read},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc, Mutex, OnceLock,
    },
};
use unicode_normalization::{is_nfc, UnicodeNormalization};
use uuid::Uuid;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Name,
    Body,
    Tag,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Match {
    path: String,
    line: Option<u64>,
    // The matching line, cut around the hit, so results can be told apart at a glance.
    text: Option<String>,
    #[serde(skip_serializing_if = "is_false")]
    front_matter: bool,
    // An externally edited title can be newer than the catalog already shown by the window.
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
}

fn is_false(value: &bool) -> bool {
    !value
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    query_id: Uuid,
    matches: Vec<Match>,
    status: &'static str,
    read: u32,
    skipped: u32,
}

struct Job {
    id: Uuid,
    running: Arc<AtomicBool>,
    receiver: Arc<Mutex<Receiver<Batch>>>,
}

#[derive(Default)]
pub struct SearchSlot(Mutex<Option<Job>>, Mutex<Option<SearchMetadata>>);

fn normalized(text: &str) -> Cow<'_, str> {
    if text.is_ascii() || is_nfc(text) {
        Cow::Borrowed(text)
    } else {
        Cow::Owned(text.nfc().collect())
    }
}

fn contains(matcher: &RegexMatcher, text: &str) -> bool {
    matcher.is_match(text.as_bytes()).unwrap_or(false)
}

#[derive(Clone)]
pub(crate) struct MetadataKeys {
    name: String,
    title: String,
}

fn keys(note: &Note) -> &MetadataKeys {
    note.search_keys.get_or_init(|| MetadataKeys {
        name: normalized(files::basename(&note.path)).into_owned(),
        title: normalized(&note.structure.title).into_owned(),
    })
}

type TagIndex = HashMap<Arc<str>, Vec<usize>>;

struct MetadataIndex {
    notes: Arc<Vec<Arc<Note>>>,
    paths: Arc<HashMap<String, usize>>,
    name_order: OnceLock<Arc<Vec<usize>>>,
    tags: OnceLock<Arc<TagIndex>>,
}

impl MetadataIndex {
    fn new(notes: Arc<Vec<Arc<Note>>>) -> Self {
        let paths = notes.iter().enumerate().map(|(at, note)| (note.path.clone(), at)).collect();
        Self { notes, paths: Arc::new(paths), name_order: OnceLock::new(), tags: OnceLock::new() }
    }

    fn replace_in_place(&self, replacements: &[Arc<Note>], mut seen: Vec<bool>) -> Option<Self> {
        let mut updates = Vec::with_capacity(replacements.len());
        for note in replacements {
            let at = *self.paths.get(&note.path)?;
            if seen[at] || self.notes[at].modified != note.modified {
                return None;
            }
            seen[at] = true;
            updates.push((at, note));
        }
        let mut same_tags = true;
        let mut notes = self.notes.as_ref().clone();
        for (at, note) in updates {
            same_tags &= notes[at].structure.tags == note.structure.tags;
            notes[at] = note.clone();
        }
        Some(Self {
            notes: Arc::new(notes),
            paths: self.paths.clone(),
            name_order: self.name_order.clone(),
            tags: if same_tags { self.tags.clone() } else { OnceLock::new() },
        })
    }

    fn reuse_name_order(&self, previous: &Self) {
        if self.notes.len() == previous.notes.len() {
            if let Some(order) = previous.name_order.get() {
                let remapped: Option<Vec<_>> = order.iter()
                    .map(|&at| self.paths.get(&previous.notes[at].path).copied())
                    .collect();
                if let Some(remapped) = remapped {
                    let _ = self.name_order.set(Arc::new(remapped));
                }
            }
        }
    }

    fn names(&self, matcher: &RegexMatcher, output: &mut Output, live: impl Fn() -> bool) {
        let order = self.name_order.get_or_init(|| {
            let mut order: Vec<_> = (0..self.notes.len()).collect();
            order.sort_unstable_by(|&a, &b| walk_order(&self.notes[a].path, &self.notes[b].path));
            Arc::new(order)
        });
        for &at in order.iter() {
            if !live() { return; }
            output.read += 1;
            let note = &self.notes[at];
            let key = keys(note);
            if (contains(matcher, &key.title) || contains(matcher, &key.name)) && !output.note(&note.path, &note.structure.title) {
                return;
            }
        }
    }

    fn tags(&self, matcher: &RegexMatcher, output: &mut Output, live: impl Fn() -> bool) {
        let index = self.tags.get_or_init(|| {
            let mut folded = HashMap::<&str, Arc<str>>::new();
            let mut index = TagIndex::new();
            for (at, note) in self.notes.iter().enumerate() {
                for tag in &note.structure.tags {
                    let key = folded.entry(tag.as_str()).or_insert_with(|| Arc::from(normalized(tag).as_ref()));
                    let positions = index.entry(key.clone()).or_default();
                    if positions.last() != Some(&at) {
                        positions.push(at);
                    }
                }
            }
            Arc::new(index)
        });
        let lists: Vec<_> = index.iter()
            .filter_map(|(tag, positions)| contains(matcher, tag).then_some(positions.as_slice()))
            .collect();
        let mut heads: BinaryHeap<_> = lists.iter().enumerate()
            .map(|(list, positions)| Reverse((positions[0], list, 0))).collect();
        let mut previous = None;
        while let Some(Reverse((at, list, offset))) = heads.pop() {
            if !live() { return; }
            if previous != Some(at) {
                output.read = at as u32 + 1;
                let note = &self.notes[at];
                if !output.note(&note.path, &note.structure.title) { return; }
                previous = Some(at);
            }
            if let Some(&next) = lists[list].get(offset + 1) {
                heads.push(Reverse((next, list, offset + 1)));
            }
        }
        if live() { output.read = self.notes.len() as u32; }
    }
}

struct SearchMetadata {
    published: Arc<Vec<Arc<Note>>>,
    index: Arc<MetadataIndex>,
    versions: Option<(library::VersionSnapshot, u32)>,
}

/// Check versions on disk so a query can see a completed external edit before its watch event.
fn verified_index(
    vault: &Vault,
    published: &Catalog,
    live: impl Fn() -> bool + Sync,
) -> Option<(Arc<MetadataIndex>, u32)> {
    let mut memo = vault.search.1.lock().unwrap();
    let workers = match published.notes.len() {
        0..=1023 => 1,
        1024..=8191 => 4,
        _ => 5,
    };
    if let Some(state) = memo.as_mut() {
        if let Some((versions, skipped)) = &state.versions {
            if versions.matches(&vault.root, workers, &live) {
                state.published = published.notes.clone();
                return Some((state.index.clone(), *skipped));
            }
        }
    }
    if !live() {
        return None;
    }
    if memo.as_ref().is_none_or(|state| !Arc::ptr_eq(&state.published, &published.notes)) {
        *memo = Some(SearchMetadata {
            published: published.notes.clone(),
            index: Arc::new(MetadataIndex::new(published.notes.clone())),
            versions: None,
        });
    }
    let state = memo.as_mut().unwrap();
    let current = &state.index;
    let mut snapshot = library::VersionSnapshot::new();
    let mut stable_versions = true;
    let mut seen = vec![false; current.notes.len()];
    let mut visible = 0;
    let mut replaced = Vec::new();
    let mut skipped = 0;
    let mut bytes = Vec::new();
    let failures = library::walk_versions(&vault.root, workers, &live, |_| {}, |dir, path, version, reliable| {
        let stable = version.can_reuse();
        stable_versions &= reliable && stable;
        let previous = current.paths.get(path).map(|&at| (at, &current.notes[at]));
        let note = library::read_indexed_note(dir, path, version, previous.map(|(_, note)| note), &mut bytes);
        skipped += u32::from(note.revision.is_none());
        if let Some((at, old)) = previous {
            if old.version == Some(version) && (Arc::ptr_eq(old, &note) || **old == *note) {
                seen[at] = true;
                visible += 1;
                return;
            }
        }
        replaced.push(note);
    }, Some(&mut snapshot));
    if !snapshot.verified(&vault.root, workers, &live) {
        return None;
    }
    if visible != current.notes.len() || !replaced.is_empty() {
        // The date-and-path order remains valid when every path is present at its old timestamp.
        let patched = if visible + replaced.len() == current.notes.len() {
            current.replace_in_place(&replaced, seen.clone())
        } else {
            None
        };
        state.index = Arc::new(patched.unwrap_or_else(|| {
            replaced.extend(current.notes.iter().zip(seen).filter_map(|(note, seen)| seen.then(|| note.clone())));
            replaced.sort_unstable_by(|a, b| library::note_order(a, b));
            let index = MetadataIndex::new(Arc::new(replaced));
            index.reuse_name_order(current);
            index
        }));
    }
    // Unlisted or uncertain entries still require a new live scan. Known unreadable
    // contents retain their count when the file metadata is independently confirmed.
    state.versions = if stable_versions && failures == 0 {
        snapshot.into_fast_stamp().map(|stamp| (stamp, skipped))
    } else {
        None
    };
    Some((state.index.clone(), skipped + failures))
}

pub fn metadata_notes(
    vault: &Vault,
    query_id: Uuid,
    generation: Option<u64>,
) -> Result<Option<Arc<Vec<Arc<Note>>>>> {
    let running = vault.search.0.lock().unwrap().as_ref()
        .filter(|job| job.id == query_id)
        .map(|job| job.running.clone())
        .ok_or_else(|| Error::new("canceled", "error.searchCanceled"))?;
    let catalog = vault.catalog.lock().unwrap().clone();
    if catalog.indexing {
        return Ok(None);
    }
    let live = || running.load(Ordering::Acquire) && vault.running();
    let Some((index, _)) = (0..2).find_map(|_| verified_index(vault, &catalog, live)) else {
        return if live() {
            Ok(None)
        } else {
            Err(Error::new("canceled", "error.searchCanceled"))
        };
    };
    if Some(catalog.generation) == generation
        && (Arc::ptr_eq(&catalog.notes, &index.notes) || catalog.notes == index.notes)
    {
        Ok(None)
    } else {
        Ok(Some(index.notes.clone()))
    }
}

impl SearchSlot {
    pub fn cancel(&self, id: Option<Uuid>) {
        let mut job = self.0.lock().unwrap();
        if job
            .as_ref()
            .is_some_and(|job| id.is_none() || Some(job.id) == id)
        {
            job.take().unwrap().running.store(false, Ordering::Release);
        }
    }

    pub fn next(&self, id: Uuid) -> Result<Batch> {
        let receiver = self
            .0
            .lock()
            .unwrap()
            .as_ref()
            .filter(|job| job.id == id)
            .map(|job| job.receiver.clone())
            .ok_or_else(|| Error::new("canceled", "error.searchCanceled"))?;
        let result = receiver
            .try_lock()
            .map_err(|_| Error::new("search", "error.searchPending"))?
            .recv()
            .map_err(|_| Error::new("canceled", "error.searchCanceled"));
        result
    }
}

pub fn start(vault: Arc<Vault>, id: Uuid, mode: Mode, query: String) -> Result<()> {
    if query.is_empty() || query.chars().count() > 240 || query.contains(['\r', '\n']) {
        return Err(Error::new("query", "error.queryLength"));
    }
    let matcher = RegexMatcherBuilder::new()
        .fixed_strings(true)
        .case_insensitive(true)
        .build(&normalized(&query))
        .map_err(|_| Error::new("query", "error.invalidQuery"))?;
    let (sender, receiver) = mpsc::sync_channel(2);
    let running = Arc::new(AtomicBool::new(true));
    {
        let mut slot = vault.search.0.lock().unwrap();
        if let Some(job) = slot.take() {
            job.running.store(false, Ordering::Release);
        }
        *slot = Some(Job {
            id,
            running: running.clone(),
            receiver: Arc::new(Mutex::new(receiver)),
        });
    }
    std::thread::spawn(move || {
        let _budget = vault.search_work.lock().unwrap();
        let active = || running.load(Ordering::Acquire) && vault.running();
        if !active() {
            return;
        }
        let mut output = Output::new(id, sender);
        let done = std::cell::Cell::new(false);
        let live = || active() && !done.get();
        let status = match mode {
            Mode::Body => {
                let mut bytes = Vec::new();
                let skipped = library::walk(&vault.root, live, |dir, entry| {
                    if entry.is_dir {
                        return;
                    }
                    let result = scan_note(
                        dir,
                        files::basename(&entry.path),
                        &mut bytes,
                        &matcher,
                        500 - output.total,
                        live,
                    );
                    match result {
                        Ok(matches) if live() => {
                            output.read += 1;
                            for (line, text) in matches.lines {
                                if !output.push(Match {
                                    path: entry.path.clone(),
                                    line: Some(line),
                                    text: Some(text),
                                    front_matter: line <= matches.front_matter_lines,
                                    title: None,
                                }) {
                                    done.set(true);
                                    break;
                                }
                            }
                        }
                        Err(_) if live() => output.skipped += 1,
                        _ => (),
                    }
                });
                output.skipped += skipped;
                "complete"
            }
            Mode::Name | Mode::Tag => {
                let catalog = vault.catalog.lock().unwrap().clone();
                if catalog.indexing && matches!(mode, Mode::Name) {
                    let titles: HashMap<_, _> = catalog.notes.iter()
                        .filter(|note| !note.structure.title.is_empty())
                        .map(|note| (note.path.as_str(), keys(note).title.as_str()))
                        .collect();
                    let mut paths = Vec::new();
                    let mut snapshot = library::VersionSnapshot::new();
                    let skipped = library::walk_versions(&vault.root, 1, active, |_| {}, |_, path, _, _| {
                        output.read += 1;
                        let named = contains(&matcher, &normalized(files::basename(path)));
                        let titled = titles
                            .get(path)
                            .is_some_and(|title| contains(&matcher, title));
                        if named || titled { paths.push(path.to_owned()); }
                    }, Some(&mut snapshot));
                    if snapshot.verified(&vault.root, 1, &active) {
                        paths.sort_unstable_by(|a, b| walk_order(a, b));
                        for path in paths {
                            if !active() || !output.note(&path, "") { break; }
                        }
                    }
                    output.skipped += skipped;
                    "indexing"
                } else if catalog.indexing {
                    output.skipped = catalog.skipped;
                    MetadataIndex::new(catalog.notes).tags(&matcher, &mut output, live);
                    "indexing"
                } else {
                    if let Some((index, skipped)) = (0..2).find_map(|_| verified_index(&vault, &catalog, active)) {
                        output.skipped = skipped;
                        output.fresh_titles = !Arc::ptr_eq(&catalog.notes, &index.notes) && catalog.notes != index.notes;
                        match mode {
                            Mode::Name => index.names(&matcher, &mut output, live),
                            _ => index.tags(&matcher, &mut output, live),
                        }
                        "complete"
                    } else {
                        output.skipped = catalog.skipped;
                        let index = MetadataIndex::new(catalog.notes);
                        match mode {
                            Mode::Name => index.names(&matcher, &mut output, live),
                            _ => index.tags(&matcher, &mut output, live),
                        }
                        "indexing"
                    }
                }
            }
        };
        let status = if !active() {
            "canceled"
        } else if output.total >= 500 {
            "limit"
        } else {
            status
        };
        output.send(status);
    });
    Ok(())
}

/// The order in which a walk of the library meets two notes: a folder's own notes by name,
/// then its subfolders from the last name to the first.
fn walk_order(a: &str, b: &str) -> std::cmp::Ordering {
    let (mut left, mut right) = (a.split('/').peekable(), b.split('/').peekable());
    loop {
        let (x, y) = (left.next().unwrap_or(""), right.next().unwrap_or(""));
        match (left.peek().is_some(), right.peek().is_some()) {
            (false, false) => return x.cmp(y),
            (false, true) => return std::cmp::Ordering::Less,
            (true, false) => return std::cmp::Ordering::Greater,
            (true, true) if x != y => return y.cmp(x),
            (true, true) => (),
        }
    }
}

struct Output {
    id: Uuid,
    sender: SyncSender<Batch>,
    buffer: Vec<Match>,
    total: usize,
    read: u32,
    skipped: u32,
    fresh_titles: bool,
}

impl Output {
    fn note(&mut self, path: &str, title: &str) -> bool {
        self.push(Match {
            path: path.to_owned(),
            line: None,
            text: None,
            front_matter: false,
            title: self.fresh_titles.then(|| title.to_owned()),
        })
    }

    fn new(id: Uuid, sender: SyncSender<Batch>) -> Self {
        Self {
            id,
            sender,
            buffer: vec![],
            total: 0,
            read: 0,
            skipped: 0,
            fresh_titles: false,
        }
    }
    fn push(&mut self, item: Match) -> bool {
        self.total += 1;
        self.buffer.push(item);
        if (self.total == 1 || self.buffer.len() == 32) && !self.send("running") {
            return false;
        }
        self.total < 500
    }
    fn send(&mut self, status: &'static str) -> bool {
        self.sender
            .send(Batch {
                query_id: self.id,
                matches: std::mem::take(&mut self.buffer),
                status,
                read: self.read,
                skipped: self.skipped,
            })
            .is_ok()
    }
}

/// The part of a line worth showing for a hit at `start..end`: a little before, more after.
fn excerpt(line: &str, start: usize, end: usize) -> String {
    let mut from = start.saturating_sub(48);
    while !line.is_char_boundary(from) {
        from -= 1;
    }
    let mut to = end.saturating_add(160).min(line.len());
    while !line.is_char_boundary(to) {
        to += 1;
    }
    let mut text = String::with_capacity(to - from + 6);
    if from > 0 {
        text.push('…');
    }
    text.extend(
        line[from..to]
            .trim()
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c }),
    );
    if to < line.len() {
        text.push('…');
    }
    text
}

const READ_SIZE: usize = 32 * 1024;

struct BodyMatches {
    lines: Vec<(u64, String)>,
    front_matter_lines: u64,
}

fn scan_note(
    dir: &cap_std::fs::Dir,
    name: &str,
    bytes: &mut Vec<u8>,
    matcher: &RegexMatcher,
    limit: usize,
    live: impl Fn() -> bool,
) -> Result<BodyMatches> {
    let file = files::open_file(dir, name)?;
    let too_large = || Error::new("size", "error.fileTooLargeToOpen");
    if file.metadata()?.len() > crate::documents::DOCUMENT_LIMIT {
        return Err(too_large());
    }
    read_search_bytes(file, bytes, &live).map_err(|error| {
        if error.kind() == io::ErrorKind::FileTooLarge {
            too_large()
        } else {
            error.into()
        }
    })?;
    let text = match search_utf8(bytes) {
        Ok(text) => text,
        Err(_) => Cow::Owned(crate::documents::decode_any(bytes)?.0),
    };
    // Queries are newline-free literals. A miss anywhere in already normalized
    // text also misses every line. Bound the probe to keep cancellation responsive.
    if text.len() <= 64 * 1024 && !matcher.is_match(text.as_bytes()).map_err(io::Error::other)?
        && (text.is_ascii() || is_nfc(&text))
    {
        if !live() { return Err(io::Error::from(io::ErrorKind::Interrupted).into()); }
        return Ok(BodyMatches { lines: Vec::new(), front_matter_lines: 0 });
    }
    Ok(search_lines(&text, matcher, limit, live)?)
}

// Apply the editor's size limit to both encodings, including files that grow during the read.
fn read_search_bytes(
    mut source: impl Read,
    bytes: &mut Vec<u8>,
    live: impl Fn() -> bool,
) -> io::Result<()> {
    bytes.clear();
    let mut buffer = [0; READ_SIZE];
    while live() {
        let count = match source.read(&mut buffer) {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => result?,
        };
        if count == 0 {
            return Ok(());
        }
        if (bytes.len() + count) as u64 > crate::documents::DOCUMENT_LIMIT {
            return Err(io::ErrorKind::FileTooLarge.into());
        }
        bytes.extend_from_slice(&buffer[..count]);
    }
    Err(io::ErrorKind::Interrupted.into())
}

fn search_utf8(bytes: &[u8]) -> io::Result<Cow<'_, str>> {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    let raw = std::str::from_utf8(bytes).map_err(|_| io::ErrorKind::InvalidData)?;
    Ok(if raw.contains('\r') {
        Cow::Owned(raw.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(raw)
    })
}

fn search_lines(
    text: &str,
    matcher: &RegexMatcher,
    limit: usize,
    live: impl Fn() -> bool,
) -> io::Result<BodyMatches> {
    let mut lines = Vec::new();
    for (index, line) in text.split('\n').enumerate() {
        if !live() {
            return Err(io::ErrorKind::Interrupted.into());
        }
        if lines.len() >= limit {
            break;
        }
        let canonical = normalized(line);
        if let Some(hit) = matcher.find(canonical.as_bytes()).map_err(io::Error::other)? {
            lines.push((index as u64 + 1, excerpt(&canonical, hit.start(), hit.end())));
        }
    }
    let front_matter_lines = if lines.is_empty() {
        0
    } else {
        crate::markdown::front_matter_lines(text)
    };
    Ok(BodyMatches { lines, front_matter_lines })
}

#[cfg(test)]
fn scan(
    source: impl Read,
    matcher: &RegexMatcher,
    limit: usize,
    live: impl Fn() -> bool,
) -> io::Result<Vec<(u64, String)>> {
    let mut bytes = Vec::new();
    read_search_bytes(source, &mut bytes, &live)?;
    Ok(search_lines(&search_utf8(&bytes)?, matcher, limit, live)?.lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    mod properties {
        include!("tests/search_properties.rs");
    }

    #[test]
    fn search_marks_front_matter_and_counts_lone_cr_as_a_line_break() {
        let run = tempfile::tempdir().unwrap();
        let root = files::root_handle(run.path()).unwrap();
        std::fs::write(run.path().join("mixed.md"),
            "\u{feff}---\rtitle: én\u{303}\r---\r\nbody e\u{301}ñ\n").unwrap();
        let matcher = RegexMatcherBuilder::new().fixed_strings(true).build("éñ").unwrap();
        let body = scan_note(&root, "mixed.md", &mut Vec::new(), &matcher, 500, || true).unwrap();
        assert_eq!(body.front_matter_lines, 3);
        assert_eq!(body.lines, [(2, "title: éñ".to_owned()), (4, "body éñ".to_owned())]);
        assert_eq!(crate::markdown::front_matter_lines("---\n\nbody\n"), 0);
    }

    #[test]
    fn body_search_skips_unopenable_oversize_notes() {
        let run = tempfile::tempdir().unwrap();
        let root = files::root_handle(run.path()).unwrap();
        let file = std::fs::File::create(run.path().join("too-big.md")).unwrap();
        file.set_len(crate::documents::DOCUMENT_LIMIT + 1).unwrap();
        let matcher = RegexMatcherBuilder::new().build("anything").unwrap();
        let error = scan_note(&root, "too-big.md", &mut Vec::new(), &matcher, 500, || true).err().unwrap();
        assert_eq!(error.message_key, "error.fileTooLargeToOpen");
    }

    #[test]
    fn searches_one_han_character_and_split_normalized_literals() {
        let matcher = RegexMatcherBuilder::new()
            .fixed_strings(true)
            .build_many(&["周", "café", "cafe\u{301}"])
            .unwrap();
        let mut text = "x".repeat(32 * 1024 + 3 - 1);
        text.push_str("周周\n周报\ncafe\u{301}\n空行");
        let found = scan(text.as_bytes(), &matcher, 500, || true).unwrap();
        let lines: Vec<u64> = found.iter().map(|(line, _)| *line).collect();
        assert_eq!(lines, [1, 2, 3]);
        assert_eq!(found[1].1, "周报");
        assert!(found[0].1.ends_with("周周"));
        let result = Match {
            path: "周报.md".to_owned(),
            line: Some(found[0].0),
            text: Some(found[1].1.clone()),
            front_matter: false,
            title: None,
        };
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::json!({
                "path": "周报.md",
                "line": 1,
                "text": "周报"
            })
        );
        let bad = ["周报".as_bytes(), &[0xff]].concat();
        assert!(scan(bad.as_slice(), &matcher, 500, || true).is_err());
    }

    #[test]
    fn counts_unmatched_lines_and_keeps_validating_after_the_limit() {
        let matcher = RegexMatcherBuilder::new()
            .fixed_strings(true)
            .case_insensitive(true)
            .build("搜")
            .unwrap();
        let mut text = "略\n\n".repeat(20_000);
        text.push_str("甲 搜 搜\r\n\n乙搜\n结尾搜");
        assert_eq!(
            scan(text.as_bytes(), &matcher, 500, || true).unwrap(),
            [
                (40_001, "甲 搜 搜".to_owned()),
                (40_003, "乙搜".to_owned()),
                (40_004, "结尾搜".to_owned()),
            ]
        );
        let mut invalid = text.into_bytes();
        invalid.extend_from_slice(&[0xf0, 0x9f]);
        assert_eq!(
            scan(invalid.as_slice(), &matcher, 1, || true)
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidData
        );
    }

    #[test]
    fn catalog_order_matches_a_walk_of_the_disk() {
        let run = tempfile::tempdir().unwrap();
        let root = files::root_handle(run.path()).unwrap();
        let mut paths = vec![
            "b.md", "a.md", "乙/甲.md", "乙/丙/x.md", "乙/丙/a.md", "A/z.md", "a-1/y.md", "a-1/b/c.md",
        ];
        for path in &paths {
            let file = run.path().join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "").unwrap();
        }
        let mut walked = Vec::new();
        library::walk(&root, || true, |_, entry| {
            if !entry.is_dir {
                walked.push(entry.path);
            }
        });
        paths.sort_by(|a, b| walk_order(a, b));
        assert_eq!(paths, walked);
    }

    #[test]
    fn matches_gbk_and_utf8_on_the_same_line() {
        let run = tempfile::tempdir().unwrap();
        let root = files::root_handle(run.path()).unwrap();
        let text = "旧笔记\n这里有银杏对照词\n";
        let (gbk, _, errors) = encoding_rs::GBK.encode(text);
        assert!(!errors);
        std::fs::write(run.path().join("old.md"), gbk).unwrap();
        std::fs::write(run.path().join("new.md"), text).unwrap();
        let matcher = RegexMatcherBuilder::new()
            .fixed_strings(true)
            .build("银杏对照词")
            .unwrap();
        let mut bytes = Vec::new();
        for name in ["old.md", "new.md"] {
            assert_eq!(
                scan_note(&root, name, &mut bytes, &matcher, 10, || true).unwrap().lines,
                [(2, "这里有银杏对照词".into())]
            );
        }
    }

    #[test]
    fn body_search_ignores_case_and_trims_long_lines() {
        let matcher = RegexMatcherBuilder::new()
            .fixed_strings(true)
            .case_insensitive(true)
            .build_many(&["react"])
            .unwrap();
        let text = format!("{}React Hooks{}\nnothing here\nuse REACT\n", "前".repeat(40), "后".repeat(200));
        let found = scan(text.as_bytes(), &matcher, 500, || true).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!((found[0].0, found[1].0), (1, 3));
        assert!(found[0].1.contains("React Hooks"));
        assert!(found[0].1.starts_with('…') && found[0].1.ends_with('…'));
        assert!(found[0].1.chars().count() < 120);
        assert_eq!(found[1].1, "use REACT");
    }
}
