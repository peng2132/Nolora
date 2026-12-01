use crate::{
    files::{self, Error, Result},
    history::{History, Kind},
};
use cap_fs_ext::DirExt;
use cap_std::fs::{Dir, OpenOptions};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};
use uuid::Uuid;

pub const DOCUMENT_LIMIT: u64 = 32 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Format {
    pub bom: bool,
    pub line_ending: LineEnding,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LineEnding {
    #[default]
    Lf,
    Crlf,
    Mixed,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub path: String,
    pub draft_id: Uuid,
    pub edit_seq: u64,
    pub base_revision: Option<String>,
    pub format: Format,
    pub text: String,
    pub writable: bool,
    pub recovered: bool,
    pub problem: Option<Error>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub path: String,
    pub draft_id: Uuid,
    pub edit_seq: u64,
    pub base_revision: Option<String>,
    pub format: Format,
    pub text: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Pending {
    id: Uuid,
    seq: u64,
    before: Option<String>,
    after: String,
}

impl Pending {
    fn candidate(&self) -> String {
        files::hidden_name(self.id, "write")
    }
    fn backup(&self) -> String {
        if cfg!(windows) {
            files::hidden_name(self.id, "backup")
        } else {
            self.candidate()
        }
    }
}

#[derive(Deserialize, Serialize)]
struct Draft {
    #[serde(flatten)]
    latest: Snapshot,
    pending: Option<Pending>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftInfo {
    pub id: Uuid,
    pub path: String,
    pub edit_seq: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub id: Uuid,
    pub edit_seq: u64,
    pub revision: String,
}

enum Verification {
    Applied,
    Unapplied,
}

pub struct Documents {
    path: PathBuf,
    history: History,
    confirmed: HashMap<Uuid, (String, Commit)>,
    // Writes this process has already flushed to stable storage.
    flushed: HashSet<Uuid>,
    // Counts saves and checkpoints, so a long scan can tell whether one happened meanwhile.
    writes: AtomicU64,
}

impl Documents {
    pub fn new(path: PathBuf, history: History) -> Self {
        Self {
            path,
            history,
            confirmed: HashMap::new(),
            flushed: HashSet::new(),
            writes: AtomicU64::new(0),
        }
    }

    pub fn writes(&self) -> u64 {
        self.writes.load(Ordering::Relaxed)
    }

    fn record(&self, id: Uuid) -> PathBuf {
        self.path.join(format!("{id}.json"))
    }

    // A damaged record is set aside and treated as absent: one bad file must not stop every
    // note from being saved, renamed or trashed.
    fn read_draft(&self, id: Uuid) -> Result<Option<Draft>> {
        let path = self.record(id);
        match files::read_json::<Draft>(&path) {
            Ok(Some(draft)) if draft.latest.draft_id == id => Ok(Some(draft)),
            Ok(None) => Ok(None),
            Ok(Some(_)) => {
                files::quarantine(&path);
                Ok(None)
            }
            Err(error) if error.code == "record" => {
                files::quarantine(&path);
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }

    fn persist(&self, draft: &Draft) -> Result<()> {
        files::atomic_json(&self.record(draft.latest.draft_id), draft)
    }

    fn remove(&self, id: Uuid) -> Result<()> {
        match fs::remove_file(self.record(id)) {
            Ok(()) => files::sync_dir(&files::root_handle(&self.path)?).map_err(Into::into),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    pub fn visit_drafts(&self, mut visit: impl FnMut(Snapshot)) -> Result<()> {
        let entries = match fs::read_dir(&self.path) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.into()),
        };
        for entry in entries {
            let path = entry?.path();
            let Some(id) = path
                .file_stem()
                .and_then(|name| name.to_str())
                .and_then(|name| Uuid::parse_str(name).ok())
            else {
                continue;
            };
            if path.extension() != Some("json".as_ref()) {
                continue;
            }
            if let Some(draft) = self.read_draft(id)? {
                visit(draft.latest);
            }
        }
        Ok(())
    }

    pub fn drafts(&self) -> Result<Vec<DraftInfo>> {
        let mut result = vec![];
        self.visit_drafts(|snapshot| result.push(DraftInfo {
            id: snapshot.draft_id,
            path: snapshot.path,
            edit_seq: snapshot.edit_seq,
        }))?;
        result.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(result)
    }

    /// Raw text of the records that were set aside as damaged. They may still mention attachments.
    pub fn quarantined(&self) -> Vec<String> {
        let Ok(entries) = fs::read_dir(&self.path) else {
            return vec![];
        };
        entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension() == Some("corrupt".as_ref()))
            .filter_map(|path| fs::read(path).ok())
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
            .collect()
    }

    /// Hidden library files that an unfinished save still needs, or `None` when a record that
    /// might name one cannot be read.
    pub fn pending_names(&self) -> Option<HashSet<String>> {
        let mut names = HashSet::new();
        let entries = match fs::read_dir(&self.path) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => return Some(names),
            Err(_) => return None,
        };
        for entry in entries {
            let path = entry.ok()?.path();
            match path.extension().and_then(|extension| extension.to_str()) {
                Some("json" | "preserved") => {
                    let draft: Option<Draft> = files::read_json(&path).ok()?;
                    if let Some(pending) = draft.and_then(|draft| draft.pending) {
                        names.insert(pending.candidate());
                        names.insert(pending.backup());
                    }
                }
                Some("corrupt") => return None,
                _ => (),
            }
        }
        Some(names)
    }

    pub fn require_no_draft(&self, path: &str) -> Result<()> {
        if self.drafts()?.iter().any(|draft| draft.path == path) {
            return Err(Error::new(
                "draft",
                "error.pendingDraft",
            ));
        }
        Ok(())
    }

    pub fn require_no_draft_in_folder(&self, path: &str) -> Result<()> {
        if self
            .drafts()?
            .iter()
            .any(|draft| files::descendant_suffix(&draft.path, path).is_some())
        {
            return Err(Error::new(
                "draft",
                "error.folderPendingDrafts",
            ));
        }
        Ok(())
    }

    pub fn read(
        &mut self,
        root: &Dir,
        path: &str,
        writable: bool,
        draft_id: Option<Uuid>,
    ) -> Result<Document> {
        files::validate_note(path)?;
        if let Some(id) = draft_id {
            if let Some(draft) = self.read_draft(id)? {
                if draft.latest.path == path {
                    return self.recover(root, draft, writable);
                }
            }
        } else if let Ok(drafts) = self.drafts() {
            if let Some(info) = drafts.into_iter().find(|draft| draft.path == path) {
                if let Some(draft) = self.read_draft(info.id)? {
                    return self.recover(root, draft, writable);
                }
            }
        }
        read_disk(root, path, writable)
    }

    fn recover(&mut self, root: &Dir, mut draft: Draft, writable: bool) -> Result<Document> {
        let mut problem = None;
        let recovered = (|| -> Result<bool> {
            let path = &draft.latest.path;
            let parent = files::note_parent(root, path)?;
            let target = files::basename(path);
            if let Some(pending) = draft.pending.clone() {
                let state = if writable {
                    settle_and_verify(&parent, path, &pending)?
                } else {
                    verify(&parent, path, &pending)?
                };
                match state {
                    Verification::Applied if writable => {
                        self.finalize(&parent, &mut draft, pending)?;
                        if draft.latest.text.is_empty() && draft.latest.edit_seq == 0 {
                            return Ok(false);
                        }
                        return Ok(draft.latest.edit_seq
                            != self.confirmed[&draft.latest.draft_id].1.edit_seq);
                    }
                    Verification::Applied => return Ok(true),
                    Verification::Unapplied if writable => {
                        draft.pending = None;
                        self.persist(&draft)?;
                        self.clean_candidate(&parent, path, &pending);
                    }
                    Verification::Unapplied => (),
                }
            }
            if files::revision(&parent, target)? != draft.latest.base_revision {
                return Err(Error::conflict(
                    "error.diskConflict",
                ));
            }
            Ok(true)
        })();
        match recovered {
            Ok(false) => return read_disk(root, &draft.latest.path, writable),
            Err(e) => problem = Some(e),
            Ok(true) => (),
        }
        let snapshot = draft.latest;
        Ok(Document {
            path: snapshot.path,
            draft_id: snapshot.draft_id,
            edit_seq: snapshot.edit_seq,
            base_revision: snapshot.base_revision,
            format: snapshot.format,
            text: snapshot.text,
            writable,
            recovered: true,
            problem,
        })
    }

    pub fn checkpoint(&self, root: &Dir, mut snapshot: Snapshot) -> Result<()> {
        files::validate_note(&snapshot.path)?;
        // The draft is independent of the library being online.
        validate_snapshot(&snapshot)?;
        self.writes.fetch_add(1, Ordering::Relaxed);
        if let Some((path, commit)) = self.confirmed.get(&snapshot.draft_id) {
            if path != &snapshot.path || snapshot.edit_seq <= commit.edit_seq {
                return Ok(());
            }
            snapshot.base_revision = Some(commit.revision.clone());
        }
        let existing = self.read_draft(snapshot.draft_id)?;
        if let Some(old) = &existing {
            if old.latest.path != snapshot.path {
                return Err(Error::new("record", "error.draftPathChanged"));
            }
            if old.latest.edit_seq >= snapshot.edit_seq {
                return Ok(());
            }
            snapshot.base_revision = old.latest.base_revision.clone();
            snapshot.format = old.latest.format;
        } else if snapshot.base_revision.is_none() {
            // Only an explicitly created unsaved note can have an absent base.
            files::note_parent(root, &snapshot.path)?;
        }
        self.persist(&Draft {
            latest: snapshot,
            pending: existing.and_then(|draft| draft.pending),
        })
    }

    /// With `overwrite` the note is written over whatever is on disk now, after that content
    /// has been put into the version history.
    pub fn save(
        &mut self,
        root: &Dir,
        root_path: &Path,
        mut snapshot: Snapshot,
        overwrite: bool,
    ) -> Result<Commit> {
        validate_snapshot(&snapshot)?;
        self.writes.fetch_add(1, Ordering::Relaxed);
        let parent = files::note_parent(root, &snapshot.path)?;
        let mut existing = self.read_draft(snapshot.draft_id)?;
        if let Some(draft) = &mut existing {
            if draft.latest.path != snapshot.path {
                return Err(Error::new("record", "error.draftPathChanged"));
            }
            if let Some(pending) = draft.pending.clone() {
                match settle_and_verify(&parent, &snapshot.path, &pending) {
                    Ok(Verification::Applied) if pending.seq == snapshot.edit_seq => {
                        return Ok(commit(&pending))
                    }
                    Ok(Verification::Applied) => {
                        self.finalize(&parent, draft, pending)?;
                    }
                    Ok(Verification::Unapplied) => {
                        draft.pending = None;
                        self.persist(draft)?;
                        self.clean_candidate(&parent, &snapshot.path, &pending);
                    }
                    // The user has chosen their text over the disk, so the unsettled write is
                    // dropped. Its files go only when their content is known to exist elsewhere.
                    Err(error) if overwrite && error.code == "conflict" => {
                        draft.pending = None;
                        self.persist(draft)?;
                        for name in [pending.candidate(), pending.backup()] {
                            let found = files::revision(&parent, &name).ok().flatten();
                            if found.is_some()
                                && (found.as_deref() == Some(&pending.after)
                                    || found == pending.before)
                            {
                                let _ = parent.remove_file(name);
                            }
                        }
                    }
                    Err(error) => return Err(error),
                }
            }
            if draft.latest.edit_seq > snapshot.edit_seq {
                return Err(Error::new("stale", "error.newerEdits"));
            }
            snapshot.base_revision = draft.latest.base_revision.clone();
            snapshot.format = draft.latest.format;
        }
        if let Some((path, known)) = self.confirmed.get(&snapshot.draft_id) {
            if path != &snapshot.path {
                return Err(Error::new("record", "error.draftPathChanged"));
            }
            if known.edit_seq == snapshot.edit_seq && !overwrite {
                return Ok(known.clone());
            }
            if known.edit_seq > snapshot.edit_seq {
                return Err(Error::new("stale", "error.newerEdits"));
            }
            snapshot.base_revision = Some(known.revision.clone());
        }
        let disk = disk_state(&parent, files::basename(&snapshot.path));
        if let Ok((revision, _)) = &disk {
            if overwrite {
                snapshot.base_revision = revision.clone();
            } else if existing.is_none() && snapshot.base_revision.is_none() && revision.is_some() {
                return Err(Error::new("exists", "error.noteExists"));
            }
        }
        let mut draft = Draft {
            latest: snapshot,
            pending: None,
        };
        let target = files::basename(&draft.latest.path);
        // The draft reaches disk exactly once per save: here when the save cannot proceed, or
        // below together with the pending write record.
        let replaced = match disk {
            Ok((revision, bytes)) if revision == draft.latest.base_revision => {
                revision.map(|_| bytes)
            }
            outcome => {
                self.persist(&draft)?;
                outcome?;
                return Err(Error::conflict(
                    "error.diskConflict",
                ));
            }
        };
        if let Some(bytes) = replaced {
            if let Err(error) = self.keep_replaced(&draft.latest.path, bytes.as_deref(), overwrite)
            {
                self.persist(&draft)?;
                return Err(error);
            }
        }
        let encoded = encode(&draft.latest.text, draft.latest.format);
        let pending = Pending {
            id: Uuid::new_v4(),
            seq: draft.latest.edit_seq,
            before: draft.latest.base_revision.clone(),
            after: files::hash(&encoded),
        };
        draft.pending = Some(pending.clone());
        self.persist(&draft)?;

        if let Err(error) = write_candidate(&parent, target, &pending, &encoded) {
            // Nothing was swapped, so the candidate holds nothing the draft does not. Left in
            // place, a half-written one would look like a displaced file to every later save.
            let _ = parent.remove_file(pending.candidate());
            draft.pending = None;
            let _ = self.persist(&draft);
            return Err(error);
        }
        let absolute_parent = root_path.join(files::parent_path(&draft.latest.path));
        let operation = files::replace(
            &parent,
            &absolute_parent,
            &pending.candidate(),
            target,
            pending.before.is_some(),
            &pending.backup(),
        );
        match settle_and_verify(&parent, &draft.latest.path, &pending)? {
            Verification::Applied => {
                files::sync_saved_file(&parent, target)?;
                files::sync_dir(&parent)?;
                self.flushed.insert(pending.id);
                let _ = self.history.record_save(&draft.latest.path, &encoded);
                Ok(commit(&pending))
            }
            Verification::Unapplied => {
                self.clean_candidate(&parent, &draft.latest.path, &pending);
                draft.pending = None;
                let _ = self.persist(&draft);
                operation?;
                Err(Error::new("pending", "error.savePending"))
            }
        }
    }

    // Puts the bytes a save is about to replace into the version history when nothing else
    // would keep them: content the user chose to overwrite, or a note in an encoding that the
    // rewrite as UTF-8 cannot be undone from.
    fn keep_replaced(&self, path: &str, bytes: Option<&[u8]>, overwrite: bool) -> Result<()> {
        let kind = match bytes {
            Some(bytes) if std::str::from_utf8(bytes).is_err() => Kind::Original,
            Some(_) if overwrite => Kind::Displaced,
            None if overwrite => {
                return Err(Error::new(
                    "size",
                    "error.historyTooLarge",
                ))
            }
            _ => return Ok(()),
        };
        self.history
            .record(path, kind, bytes.unwrap_or_default())
            .map_err(|error| {
                Error::new("history", "error.historyWriteFailed").with_cause(error)
            })
    }

    pub fn confirm(&mut self, root: &Dir, id: Uuid, commit_id: Uuid) -> Result<String> {
        if let Some((path, _)) = self
            .confirmed
            .get(&id)
            .filter(|(_, commit)| commit.id == commit_id)
        {
            return Ok(path.clone());
        }
        let mut draft = self
            .read_draft(id)?
            .ok_or_else(|| Error::new("record", "error.saveRecordMissing"))?;
        let pending = draft
            .pending
            .clone()
            .filter(|pending| pending.id == commit_id)
            .ok_or_else(|| Error::new("stale", "error.saveSuperseded"))?;
        let parent = files::note_parent(root, &draft.latest.path)?;
        match settle_and_verify(&parent, &draft.latest.path, &pending)? {
            Verification::Applied => {
                self.finalize(&parent, &mut draft, pending)?;
                Ok(draft.latest.path)
            }
            Verification::Unapplied => Err(Error::new("pending", "error.savePending")),
        }
    }

    fn finalize(&mut self, parent: &Dir, draft: &mut Draft, pending: Pending) -> Result<()> {
        // A save that returned in this process already flushed the file and its directory.
        if !self.flushed.remove(&pending.id) {
            files::sync_saved_file(parent, files::basename(&draft.latest.path))?;
            files::sync_dir(parent)?;
        }
        draft.latest.base_revision = Some(pending.after.clone());
        draft.pending = None;
        let id = draft.latest.draft_id;
        if draft.latest.edit_seq == pending.seq {
            self.remove(id)?;
        } else {
            self.persist(draft)?;
        }
        self.confirmed
            .insert(id, (draft.latest.path.clone(), commit(&pending)));
        if pending.before.is_some()
            && files::revision(parent, &pending.backup()).ok() == Some(pending.before.clone())
        {
            let _ = parent.remove_file(pending.backup());
        }
        Ok(())
    }

    // Only after `verify` found the write unapplied: the candidate is then ours alone.
    // A candidate with neither known revision is most likely a half-written one, but it is put
    // in the history first so that removing it can never lose text; see `verify`.
    fn clean_candidate(&self, parent: &Dir, path: &str, pending: &Pending) {
        let name = pending.candidate();
        if let Ok(bytes) = files::read_bytes(parent, &name, DOCUMENT_LIMIT) {
            let revision = files::hash(&bytes);
            let known = revision == pending.after || Some(&revision) == pending.before.as_ref();
            if !known
                && !bytes.is_empty()
                && self.history.record(path, Kind::Displaced, &bytes).is_err()
            {
                return;
            }
        }
        let _ = parent.remove_file(name);
    }

    pub fn discard(&mut self, id: Uuid, seq: u64) -> Result<()> {
        if let Some(draft) = self.read_draft(id)? {
            if draft.latest.edit_seq != seq {
                return Err(Error::new("stale", "error.draftUpdated"));
            }
            if draft.pending.is_some() {
                // Keep the operation record and its intermediate files available for recovery.
                fs::rename(self.record(id), self.path.join(format!("{id}.preserved")))?;
                files::sync_dir(&files::root_handle(&self.path)?)?;
            } else {
                self.remove(id)?;
            }
        }
        Ok(())
    }
}

fn validate_snapshot(snapshot: &Snapshot) -> Result<()> {
    files::validate_note(&snapshot.path)?;
    if snapshot.text.len() as u64 > DOCUMENT_LIMIT {
        return Err(Error::new("size", "error.noteTooLarge"));
    }
    if snapshot.format.line_ending == LineEnding::Mixed {
        return Err(Error::new("format", "error.saveMixedLineEndings"));
    }
    Ok(())
}

fn commit(pending: &Pending) -> Commit {
    Commit {
        id: pending.id,
        edit_seq: pending.seq,
        revision: pending.after.clone(),
    }
}

/// The note's revision and bytes in one read. The bytes are absent when the file is too large
/// to be a note the editor opened.
fn disk_state(parent: &Dir, name: &str) -> Result<(Option<String>, Option<Vec<u8>>)> {
    match files::read_bytes(parent, name, DOCUMENT_LIMIT) {
        Ok(bytes) => Ok((Some(files::hash(&bytes)), Some(bytes))),
        Err(error) if error.code == "missing" => Ok((None, None)),
        Err(error) if error.code == "size" => Ok((files::revision(parent, name)?, None)),
        Err(error) => Err(error),
    }
}

fn write_candidate(parent: &Dir, target: &str, pending: &Pending, encoded: &[u8]) -> Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    let mut candidate = parent.open_with(pending.candidate(), &options)?;
    candidate.write_all(encoded)?;
    if pending.before.is_some() {
        candidate.set_permissions(files::normal_metadata(parent, target)?.permissions())?;
        files::inherit_metadata(parent, target, &candidate);
    }
    files::sync_file(&candidate)?;
    drop(candidate);
    if files::revision(parent, target)? != pending.before {
        return Err(Error::conflict("error.changedWhileSaving"));
    }
    Ok(())
}

fn settle_and_verify(parent: &Dir, path: &str, pending: &Pending) -> Result<Verification> {
    settle_fallback_swap(parent, files::basename(path), &pending.backup())?;
    verify(parent, path, pending)
}

fn verify(parent: &Dir, path: &str, pending: &Pending) -> Result<Verification> {
    let target = files::revision(parent, files::basename(path))?;
    let backup = files::revision(parent, &pending.backup())?;
    if target.as_deref() == Some(&pending.after) && backup == pending.before {
        return Ok(Verification::Applied);
    }
    // Where the swap is an exchange of names, the candidate's name holds our new bytes (all of
    // them or, after a failed or interrupted write, part) until the swap, and from then on the
    // file the swap displaced. The swap runs only right after the note was checked to read
    // `before`, so a displaced file reads `before`, and the note then reads `after`. While the
    // note still reads `before`, a file there that is neither is therefore our own partial
    // candidate. The only other way to get there is an outside writer that slips into the
    // instant between that check and the swap and later restores `before` in the note; for
    // that case `clean_candidate` files an unknown candidate in the history instead of
    // deleting it outright. A save that changes nothing (`before` equals `after`) cannot tell
    // the two apart, so there nothing is assumed about an unknown file.
    let ours = !cfg!(windows) && pending.before.as_deref() != Some(pending.after.as_str());
    if target == pending.before && (backup.is_none() || ours) {
        return Ok(Verification::Unapplied);
    }
    Err(if backup.is_some() {
        Error::conflict("error.displacedFileKept")
            .with_param("path", files::join(files::parent_path(path), &pending.backup()))
    } else {
        Error::conflict("error.previousWriteUnconfirmed")
    })
}

/// Where the filesystem has no atomic exchange (exFAT, SMB), `files::replace` swaps through
/// `<backup>.swap`: note → aside, candidate → note, aside → backup. A crash between those steps
/// leaves the note's previous bytes only in the aside file, so put them back where a finished or
/// an unapplied swap would have them before judging the write.
fn settle_fallback_swap(parent: &Dir, target: &str, backup: &str) -> Result<()> {
    let aside = format!("{backup}.swap");
    if files::revision(parent, &aside)?.is_none() {
        return Ok(());
    }
    if files::revision(parent, target)?.is_none() {
        parent.rename(&aside, parent, target)?;
    } else if files::revision(parent, backup)?.is_none() {
        parent.rename(&aside, parent, backup)?;
    }
    Ok(())
}

/// Line ending used when a mixed file is rewritten: whichever style the file mostly uses.
fn dominant_line_ending(text: &[u8]) -> LineEnding {
    let crlf = text.windows(2).filter(|pair| pair == b"\r\n").count();
    let lf = text.iter().filter(|&&byte| byte == b'\n').count() - crlf;
    if crlf > lf {
        LineEnding::Crlf
    } else {
        LineEnding::Lf
    }
}

/// Text of a note that is not UTF-8. GB18030 covers GBK and GB2312, the usual encodings of older
/// Chinese notes; a strict decode keeps arbitrary binary files from opening as garbage.
fn decode_legacy(bytes: &[u8]) -> Option<String> {
    if bytes.contains(&0) {
        return None;
    }
    encoding_rs::GB18030
        .decode_without_bom_handling_and_without_replacement(bytes)
        .map(|text| text.into_owned())
}

/// Decodes a note for reading: UTF-8 first, then the legacy Chinese encodings.
pub fn decode_any(bytes: &[u8]) -> Result<(String, Format)> {
    decode(bytes).or_else(|error| {
        let text = decode_legacy(bytes).ok_or(error)?;
        decode_text(&text, false)
    })
}

/// Text of a stored version. `encoding` names the one to read it in when the usual guess
/// (UTF-8, then GB18030) shows the wrong characters.
pub fn decode_as(bytes: &[u8], encoding: Option<&str>) -> Result<String> {
    let Some(label) = encoding else {
        return decode_any(bytes).map(|(text, _)| text);
    };
    let encoding = encoding_rs::Encoding::for_label(label.as_bytes())
        .ok_or_else(|| Error::new("encoding", "error.unsupportedEncoding"))?;
    decode_text(&encoding.decode(bytes).0, false).map(|(text, _)| text)
}

pub fn decode(bytes: &[u8]) -> Result<(String, Format)> {
    let original = bytes.strip_prefix(b"\xef\xbb\xbf");
    let bom = original.is_some();
    let raw = std::str::from_utf8(original.unwrap_or(bytes))
        .map_err(|_| Error::new("encoding", "error.invalidUtf8"))?;
    decode_text(raw, bom)
}

fn decode_text(raw: &str, bom: bool) -> Result<(String, Format)> {
    let mut crlf = 0;
    let mut lf = 0;
    let mut cr = 0;
    for (index, &byte) in raw.as_bytes().iter().enumerate() {
        match byte {
            b'\r' if raw.as_bytes().get(index + 1) == Some(&b'\n') => crlf += 1,
            b'\r' => cr += 1,
            b'\n' if index == 0 || raw.as_bytes().get(index - 1) != Some(&b'\r') => lf += 1,
            _ => (),
        }
    }
    let line_ending = if cr > 0 || (crlf > 0 && lf > 0) {
        LineEnding::Mixed
    } else if crlf > 0 {
        LineEnding::Crlf
    } else {
        LineEnding::Lf
    };
    Ok((
        raw.replace("\r\n", "\n").replace('\r', "\n"),
        Format { bom, line_ending },
    ))
}

pub fn encode(text: &str, format: Format) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(text.len() + 3);
    if format.bom {
        bytes.extend_from_slice(b"\xef\xbb\xbf");
    }
    if format.line_ending == LineEnding::Crlf {
        bytes.extend_from_slice(text.replace('\n', "\r\n").as_bytes());
    } else {
        bytes.extend_from_slice(text.as_bytes());
    }
    bytes
}

pub fn read_disk(root: &Dir, path: &str, writable: bool) -> Result<Document> {
    let parent = files::note_parent(root, path)?;
    let target = files::basename(path);
    let bytes = files::read_bytes(&parent, target, DOCUMENT_LIMIT)?;
    let legacy = decode(&bytes).is_err();
    let (text, mut format) = decode_any(&bytes)?;
    // Neither case blocks editing: the next save writes one consistent form, and the notice says so.
    let mixed = format.line_ending == LineEnding::Mixed;
    let problem = if mixed {
        format.line_ending = dominant_line_ending(&bytes);
        let key = if legacy { "error.legacyAndMixed" } else { "error.mixedLineEndings" };
        Some(Error::new("format", key).with_param(
            "ending",
            if format.line_ending == LineEnding::Crlf {
                "CRLF"
            } else {
                "LF"
            },
        ))
    } else {
        legacy.then(|| Error::new("format", "error.legacyEncoding"))
    };
    Ok(Document {
        path: path.to_owned(),
        draft_id: Uuid::new_v4(),
        edit_seq: 0,
        base_revision: Some(files::hash(&bytes)),
        format,
        text,
        writable,
        recovered: false,
        problem,
    })
}

pub fn create_folder(root: &Dir, path: &str) -> Result<()> {
    files::validate_path(path)?;
    let parent = files::dir_at(root, files::parent_path(path))?;
    parent.create_dir(files::basename(path))?;
    files::sync_dir(&parent)?;
    Ok(())
}

pub fn rename_folder(root: &Dir, root_path: &Path, path: &str, to: &str) -> Result<()> {
    files::validate_path(path)?;
    files::validate_path(to)?;
    let containing = files::parent_path(path);
    if containing != files::parent_path(to) {
        return Err(Error::new("path", "error.renameFolderLocation"));
    }
    files::dir_at(root, path)?;
    let parent = files::dir_at(root, containing)?;
    files::replace(
        &parent,
        &root_path.join(containing),
        files::basename(path),
        files::basename(to),
        false,
        "",
    )?;
    Ok(())
}

pub fn move_folder(root: &Dir, root_path: &Path, path: &str, to: &str) -> Result<()> {
    files::validate_path(path)?;
    files::validate_path(to)?;
    let from_parent = files::parent_path(path);
    let to_parent = files::parent_path(to);
    let name = files::basename(path);
    if files::basename(to) != name
        || from_parent == to_parent
        || to_parent == path
        || files::descendant_suffix(to_parent, path).is_some()
    {
        return Err(Error::new("path", "error.folderMoveTarget"));
    }
    files::dir_at(root, path)?;
    let from = files::dir_at(root, from_parent)?;
    let destination = files::dir_at(root, to_parent)?;
    files::relocate(
        &from,
        &root_path.join(from_parent),
        name,
        &destination,
        &root_path.join(to_parent),
        name,
    )
    .map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            Error::new("exists", "error.folderMoveConflict").with_param("name", name)
        } else {
            error.into()
        }
    })?;
    Ok(())
}

pub fn trash_folder(root: &Dir, root_path: &Path, path: &str) -> Result<()> {
    files::validate_path(path)?;
    files::to_trash(&files::checked_directory(root, root_path, path)?)
}

pub fn rename(root: &Dir, root_path: &Path, path: &str, to: &str, base: &str) -> Result<()> {
    files::validate_note(to)?;
    if files::parent_path(path) != files::parent_path(to) {
        return Err(Error::new("path", "error.renameNoteLocation"));
    }
    let parent = files::note_parent(root, path)?;
    let source = files::basename(path);
    let target = files::basename(to);
    if files::revision(&parent, source)?.as_deref() != Some(base) {
        return Err(Error::conflict("error.reopenToRename"));
    }
    files::replace(
        &parent,
        &root_path.join(files::parent_path(path)),
        source,
        target,
        false,
        "",
    )?;
    files::sync_dir(&parent)?;
    Ok(())
}

/// Moves a note into another folder of the vault. The file name may change; nothing is replaced.
pub fn relocate(root: &Dir, root_path: &Path, path: &str, to: &str, base: &str) -> Result<()> {
    files::validate_note(to)?;
    let from = files::note_parent(root, path)?;
    let destination = files::note_parent(root, to)?;
    let source = files::basename(path);
    if files::revision(&from, source)?.as_deref() != Some(base) {
        return Err(Error::conflict("error.reopenToMove"));
    }
    files::relocate(
        &from,
        &root_path.join(files::parent_path(path)),
        source,
        &destination,
        &root_path.join(files::parent_path(to)),
        files::basename(to),
    )?;
    files::sync_dir(&from)?;
    files::sync_dir(&destination)?;
    Ok(())
}

pub fn trash(root: &Dir, root_path: &Path, path: &str, base: &str) -> Result<()> {
    trash_with(root, root_path, path, base, files::to_trash)
}

pub(crate) fn trash_with(
    root: &Dir,
    root_path: &Path,
    path: &str,
    base: &str,
    dispose: impl FnOnce(&Path) -> Result<()>,
) -> Result<()> {
    let parent = files::note_parent(root, path)?;
    let name = files::basename(path);
    if files::revision(&parent, name)?.as_deref() != Some(base) {
        return Err(Error::conflict("error.reopenToTrash"));
    }
    // Trash APIs take an absolute path. The exact revision is first moved into a private
    // folder and checked again there, so a file that replaced the note meanwhile is put back
    // instead of thrown away. It keeps its own name, because that is what the trash shows.
    let folder = files::hidden_name(Uuid::new_v4(), "trash");
    let absolute_parent = root_path.join(files::parent_path(path));
    let absolute_folder = absolute_parent.join(&folder);
    parent.create_dir(&folder)?;
    let staged = parent.open_dir_nofollow(&folder).and_then(|staging| {
        files::relocate(&parent, &absolute_parent, name, &staging, &absolute_folder, name)?;
        Ok(staging)
    });
    let staging = match staged {
        Ok(staging) => staging,
        Err(error) => {
            let _ = parent.remove_dir(&folder);
            return Err(error.into());
        }
    };
    let result: Result<()> = (|| {
        if files::revision(&staging, name)?.as_deref() != Some(base)
            || fs::canonicalize(&absolute_folder)? != absolute_folder
        {
            return Err(Error::conflict("error.changedWhileMoving"));
        }
        dispose(&absolute_folder.join(name))
    })();
    if result.is_err()
        && files::relocate(&staging, &absolute_folder, name, &parent, &absolute_parent, name)
            .is_err()
    {
        return Err(Error::conflict("error.fileKeptAt")
            .with_param("path", files::join(files::parent_path(path), &format!("{folder}/{name}"))));
    }
    drop(staging);
    let _ = parent.remove_dir(&folder);
    result?;
    files::sync_dir(&parent).map_err(Into::into)
}

#[cfg(test)]
mod fallback_swap_tests {
    use super::*;

    mod properties {
        include!("tests/swap_properties.rs");
    }

    fn parent() -> (tempfile::TempDir, Dir) {
        let run = tempfile::tempdir().unwrap();
        let dir = Dir::open_ambient_dir(run.path(), cap_std::ambient_authority()).unwrap();
        (run, dir)
    }

    #[test]
    fn crash_after_moving_the_note_aside_puts_it_back() {
        let (run, dir) = parent();
        fs::write(run.path().join(".nolora-x.write"), "新").unwrap();
        fs::write(run.path().join(".nolora-x.write.swap"), "旧").unwrap();
        settle_fallback_swap(&dir, "a.md", ".nolora-x.write").unwrap();
        assert_eq!(fs::read_to_string(run.path().join("a.md")).unwrap(), "旧");
        assert!(!run.path().join(".nolora-x.write.swap").exists());
    }

    #[test]
    fn crash_after_moving_the_candidate_in_finishes_the_swap() {
        let (run, dir) = parent();
        fs::write(run.path().join("a.md"), "新").unwrap();
        fs::write(run.path().join(".nolora-x.write.swap"), "旧").unwrap();
        settle_fallback_swap(&dir, "a.md", ".nolora-x.write").unwrap();
        assert_eq!(fs::read_to_string(run.path().join("a.md")).unwrap(), "新");
        assert_eq!(fs::read_to_string(run.path().join(".nolora-x.write")).unwrap(), "旧");
    }

    #[test]
    fn leaves_everything_alone_when_all_three_exist() {
        let (run, dir) = parent();
        for (name, text) in [("a.md", "1"), (".nolora-x.write", "2"), (".nolora-x.write.swap", "3")] {
            fs::write(run.path().join(name), text).unwrap();
        }
        settle_fallback_swap(&dir, "a.md", ".nolora-x.write").unwrap();
        assert_eq!(fs::read_to_string(run.path().join(".nolora-x.write.swap")).unwrap(), "3");
    }
}
