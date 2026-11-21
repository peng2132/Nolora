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
            .ok_or_else(|| Error::new("canceled", "搜索已取消"))?;
        let result = receiver
            .try_lock()
            .map_err(|_| Error::new("search", "上一次搜索请求仍在等待"))?
            .recv()
            .map_err(|_| Error::new("canceled", "搜索已取消"));
        result
    }
}

pub fn start(vault: Arc<Vault>, id: Uuid, mode: Mode, query: String) -> Result<()> {
    if query.is_empty() || query.chars().count() > 240 || query.contains(['\r', '\n']) {
        return Err(Error::new("query", "请输入 1 到 240 个字符"));
    }
    let nfc: String = query.nfc().collect();
    let mut variants = vec![nfc.clone(), query.nfd().collect()];
    variants.dedup();
    let matcher = RegexMatcherBuilder::new()
        .fixed_strings(true)
        .build_many(&variants)
        .map_err(|_| Error::new("query", "无法读取该搜索词"))?;
    let overlap = variants.iter().map(String::len).max().unwrap_or(1);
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
                    let result = files::open_file(dir, files::basename(&entry.path))
                        .and_then(|file| scan(file, &matcher, overlap, 500 - output.total, live));
                    match result {
                        Ok(matches) if live() => {
                            output.read += 1;
                            for line in matches {
                                if !output.push(Match {
                                    path: entry.path.clone(),
                                    line: Some(line),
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
                let skipped = library::walk(&vault.root, live, |_, entry| {
                    if entry.is_dir {
                        return;
                    }
                    output.read += 1;
                    if files::basename(&entry.path)
                        .nfc()
                        .collect::<String>()
                        .to_lowercase()
                        .contains(&nfc.to_lowercase())
                        && !output.push(Match {
                            path: entry.path,
                            line: None,
                        })
                    {
                        done.set(true);
                    }
                });
                output.skipped += skipped;
                "complete"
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
                        .any(|tag| tag.nfc().eq(nfc.chars()))
                        && !output.push(Match {
                            path: note.path,
                            line: None,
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

fn scan(
    mut file: impl Read,
    matcher: &RegexMatcher,
    overlap: usize,
    limit: usize,
    live: impl Fn() -> bool,
) -> io::Result<Vec<u64>> {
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
                    if matcher
                        .is_match(carry.as_bytes())
                        .map_err(io::Error::other)?
                    {
                        matches.push(line);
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
        assert_eq!(found, [1, 2, 3]);
        let result = Match {
            path: "周报.md".to_owned(),
            line: Some(found[0]),
        };
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::json!({
                "path": "周报.md",
                "line": 1
            })
        );
        let bad = ["周报".as_bytes(), &[0xff]].concat();
        assert!(scan(bad.as_slice(), &matcher, 6, 500, || true).is_err());
    }
}
