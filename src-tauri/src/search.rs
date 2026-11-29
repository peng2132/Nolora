use crate::{
    files::{self, Error, Result},
    library::{self, Vault},
};
use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use serde::{Deserialize, Serialize};
use std::{
    io::{self, Read},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc, Mutex,
    },
};
use unicode_normalization::UnicodeNormalization;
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
pub struct SearchSlot(Mutex<Option<Job>>);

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
    let nfc: String = query.nfc().collect();
    let mut variants = vec![nfc.clone(), query.nfd().collect()];
    variants.dedup();
    let matcher = RegexMatcherBuilder::new()
        .fixed_strings(true)
        .case_insensitive(true)
        .build_many(&variants)
        .map_err(|_| Error::new("query", "error.invalidQuery"))?;
    // Case folding can change a character's byte length, so keep a generous tail between reads.
    let overlap = variants.iter().map(String::len).max().unwrap_or(1) * 4;
    let needle = nfc.to_lowercase();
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
                let skipped = library::walk(&vault.root, live, |dir, entry| {
                    if entry.is_dir {
                        return;
                    }
                    let result = scan_note(dir, files::basename(&entry.path), &matcher, overlap, 500 - output.total, live);
                    match result {
                        Ok(matches) if live() => {
                            output.read += 1;
                            for (line, text) in matches {
                                if !output.push(Match {
                                    path: entry.path.clone(),
                                    line: Some(line),
                                    text: Some(text),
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
            Mode::Name => {
                // A note is known by its title as much as by its file name. The catalog holds
                // both for every note, so a query walks the disk only until the catalog is ready.
                let (mut notes, indexing, skipped) = {
                    let catalog = vault.catalog.lock().unwrap();
                    let notes: Vec<(String, String)> = catalog
                        .notes
                        .iter()
                        .map(|note| (note.path.clone(), note.structure.title.clone()))
                        .collect();
                    (notes, catalog.indexing, catalog.skipped)
                };
                let folded = |text: &str| text.nfc().collect::<String>().to_lowercase();
                if indexing {
                    let titles: std::collections::HashMap<String, String> = notes
                        .into_iter()
                        .filter(|(_, title)| !title.is_empty())
                        .map(|(path, title)| (path, folded(&title)))
                        .collect();
                    let skipped = library::walk(&vault.root, live, |_, entry| {
                        if entry.is_dir {
                            return;
                        }
                        output.read += 1;
                        let named = folded(files::basename(&entry.path)).contains(&needle);
                        let titled = titles
                            .get(&entry.path)
                            .is_some_and(|title| title.contains(&needle));
                        if (named || titled)
                            && !output.push(Match {
                                path: entry.path,
                                line: None,
                                text: None,
                            })
                        {
                            done.set(true);
                        }
                    });
                    output.skipped += skipped;
                    "indexing"
                } else {
                    notes.sort_by(|a, b| walk_order(&a.0, &b.0));
                    output.skipped = skipped;
                    for (path, title) in notes {
                        if !live() {
                            break;
                        }
                        output.read += 1;
                        if (folded(files::basename(&path)).contains(&needle)
                            || folded(&title).contains(&needle))
                            && !output.push(Match {
                                path,
                                line: None,
                                text: None,
                            })
                        {
                            done.set(true);
                        }
                    }
                    "complete"
                }
            }
            Mode::Tag => {
                let catalog = vault.catalog.lock().unwrap().clone();
                output.skipped = catalog.skipped;
                for note in catalog.notes {
                    if !live() {
                        break;
                    }
                    output.read += 1;
                    if note
                        .structure
                        .tags
                        .iter()
                        .any(|tag| tag.nfc().collect::<String>().to_lowercase().contains(&needle))
                        && !output.push(Match {
                            path: note.path,
                            line: None,
                            text: None,
                        })
                    {
                        done.set(true);
                    }
                }
                if catalog.indexing {
                    "indexing"
                } else {
                    "complete"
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
}

impl Output {
    fn new(id: Uuid, sender: SyncSender<Batch>) -> Self {
        Self {
            id,
            sender,
            buffer: vec![],
            total: 0,
            read: 0,
            skipped: 0,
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

fn scan_note(
    dir: &cap_std::fs::Dir,
    name: &str,
    matcher: &RegexMatcher,
    overlap: usize,
    limit: usize,
    live: impl Fn() -> bool,
) -> Result<Vec<(u64, String)>> {
    let file = files::open_file(dir, name)?;
    match scan(file, matcher, overlap, limit, &live) {
        Err(error) if error.kind() == io::ErrorKind::InvalidData && live() => {
            let bytes = files::read_bytes(dir, name, crate::documents::DOCUMENT_LIMIT)?;
            let (text, _) = crate::documents::decode_any(&bytes)?;
            Ok(scan(text.as_bytes(), matcher, overlap, limit, live)?)
        }
        result => Ok(result?),
    }
}

fn scan(
    mut file: impl Read,
    matcher: &RegexMatcher,
    overlap: usize,
    limit: usize,
    live: impl Fn() -> bool,
) -> io::Result<Vec<(u64, String)>> {
    let mut buffer = [0u8; 32 * 1024 + 4];
    let mut utf8_tail = 0;
    let mut matches = Vec::new();
    let mut line = 1;
    let mut carry = String::new();
    let mut line_matched = false;
    while live() {
        let size = file.read(&mut buffer[utf8_tail..])?;
        if size == 0 {
            return if utf8_tail == 0 {
                Ok(matches)
            } else {
                Err(io::ErrorKind::InvalidData.into())
            };
        }
        let total = size + utf8_tail;
        let (valid, tail) = match std::str::from_utf8(&buffer[..total]) {
            Ok(text) => (text, 0),
            Err(error) if error.error_len().is_none() => {
                let end = error.valid_up_to();
                (std::str::from_utf8(&buffer[..end]).unwrap(), total - end)
            }
            Err(_) => return Err(io::ErrorKind::InvalidData.into()),
        };
        if matches.len() < limit {
            for fragment in valid.split_inclusive('\n') {
                let is_complete = fragment.ends_with('\n');
                if !line_matched && matches.len() < limit {
                    carry.push_str(fragment.trim_end_matches('\n'));
                    if let Some(hit) = matcher
                        .find(carry.as_bytes())
                        .map_err(io::Error::other)?
                    {
                        matches.push((line, excerpt(&carry, hit.start(), hit.end())));
                        line_matched = true;
                    }
                    let mut keep = carry.len().saturating_sub(overlap);
                    while !carry.is_char_boundary(keep) {
                        keep -= 1;
                    }
                    carry.drain(..keep);
                }
                if is_complete {
                    line += 1;
                    carry.clear();
                    line_matched = false;
                }
            }
        }
        buffer.copy_within(total - tail..total, 0);
        utf8_tail = tail;
    }
    Err(io::ErrorKind::Interrupted.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_one_han_character_and_split_normalized_literals() {
        let matcher = RegexMatcherBuilder::new()
            .fixed_strings(true)
            .build_many(&["周", "café", "cafe\u{301}"])
            .unwrap();
        let mut text = "x".repeat(32 * 1024 + 3 - 1);
        text.push_str("周周\n周报\ncafe\u{301}\n空行");
        let found = scan(text.as_bytes(), &matcher, 6, 500, || true).unwrap();
        let lines: Vec<u64> = found.iter().map(|(line, _)| *line).collect();
        assert_eq!(lines, [1, 2, 3]);
        assert_eq!(found[1].1, "周报");
        assert!(found[0].1.ends_with("周周"));
        let result = Match {
            path: "周报.md".to_owned(),
            line: Some(found[0].0),
            text: Some(found[1].1.clone()),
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
        assert!(scan(bad.as_slice(), &matcher, 6, 500, || true).is_err());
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
        for name in ["old.md", "new.md"] {
            assert_eq!(
                scan_note(&root, name, &matcher, 24, 10, || true).unwrap(),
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
        let found = scan(text.as_bytes(), &matcher, 20, 500, || true).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!((found[0].0, found[1].0), (1, 3));
        assert!(found[0].1.contains("React Hooks"));
        assert!(found[0].1.starts_with('…') && found[0].1.ends_with('…'));
        assert!(found[0].1.chars().count() < 120);
        assert_eq!(found[1].1, "use REACT");
    }
}
