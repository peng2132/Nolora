use crate::{
    files::{self, Error, Result},
    history::{History, Kind},
};
use cap_fs_ext::DirExt;
use cap_std::fs::{Dir, OpenOptions};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashSet, VecDeque},
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};
use uuid::Uuid;
use unicode_normalization::UnicodeNormalization;

pub const DOCUMENT_LIMIT: u64 = 32 * 1024 * 1024;
const RECENT_COMMITS: usize = 128;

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub move_notice: Option<Error>,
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
    confirmed: VecDeque<(Uuid, String, Commit)>,
    // Confirming any other write repeats its flush before removing the draft.
    flushed: Option<Uuid>,
    // Counts saves and checkpoints, so a long scan can tell whether one happened meanwhile.
    writes: AtomicU64,
}

impl Documents {
    pub fn new(path: PathBuf, history: History) -> Self {
        Self {
            path,
            history,
            confirmed: VecDeque::new(),
            flushed: None,
            writes: AtomicU64::new(0),
        }
    }

    pub fn writes(&self) -> u64 {
        self.writes.load(Ordering::Relaxed)
    }

    pub(crate) fn drafts_absent(&self) -> bool {
        match fs::read_dir(&self.path) {
            Ok(mut entries) => entries.next().is_none(),
            Err(error) => error.kind() == ErrorKind::NotFound,
        }
    }

    fn recent_commit(&self, id: Uuid) -> Option<(&str, &Commit)> {
        self.confirmed.iter().rev().find(|(draft, _, _)| *draft == id)
            .map(|(_, path, commit)| (path.as_str(), commit))
    }

    fn record(&self, id: Uuid) -> PathBuf {
        self.path.join(format!("{id}.json"))
    }

    // A damaged record is set aside and treated as absent: one bad file must not stop every
    // note from being saved, renamed or trashed.
    fn read_draft(&self, id: Uuid, repair: bool) -> Result<Option<Draft>> {
        let path = self.record(id);
        match files::read_json::<Draft>(&path) {
            Ok(Some(draft)) if draft.latest.draft_id == id => Ok(Some(draft)),
            Ok(None) => Ok(None),
            Ok(Some(_)) if repair => {
                files::quarantine(&path)?;
                Ok(None)
            }
            Ok(Some(_)) => Err(Error::new("record", "error.recoveryRecordUnreadable")),
            Err(error) if repair && error.code == "record" => {
                files::quarantine(&path)?;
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

    pub fn visit_drafts(&self, repair: bool, mut visit: impl FnMut(Snapshot)) -> Result<()> {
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
            if let Some(draft) = self.read_draft(id, repair)? {
                visit(draft.latest);
            }
        }
        Ok(())
    }

    pub fn drafts(&self) -> Result<Vec<DraftInfo>> {
        self.list_drafts(true)
    }

    pub fn list_drafts(&self, repair: bool) -> Result<Vec<DraftInfo>> {
        let mut result = vec![];
        self.visit_drafts(repair, |snapshot| result.push(DraftInfo {
            id: snapshot.draft_id,
            path: snapshot.path,
            edit_seq: snapshot.edit_seq,
        }))?;
        result.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(result)
    }

    /// Raw text of the records that were set aside as damaged. They may still mention attachments.
    pub fn quarantined(&self) -> Result<Vec<String>> {
        let entries = match fs::read_dir(&self.path) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(vec![]),
            Err(error) => return Err(error.into()),
        };
        let mut texts = Vec::new();
        for entry in entries {
            let path = entry?.path();
            if path.extension() == Some("corrupt".as_ref()) {
                texts.push(String::from_utf8_lossy(&fs::read(path)?).into_owned());
            }
        }
        Ok(texts)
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

    pub fn require_no_draft(&self, root: &Dir, path: &str) -> Result<()> {
        let identity = |path: &str| {
            let parent = files::note_parent(root, path).ok()?;
            let file = files::open_file(&parent, files::basename(path)).ok()?;
            files::file_identity(&file).ok()
        };
        if self.drafts()?.iter().any(|draft| aliases_path(&draft.path, path, identity)) {
            return Err(Error::new(
                "draft",
                "error.pendingDraft",
            ));
        }
        Ok(())
    }

    pub fn require_no_draft_in_folder(&self, root: &Dir, path: &str) -> Result<()> {
        let depth = path.split('/').count();
        let identity = |path: &str| {
            let dir = files::dir_at(root, path).ok()?;
            files::directory_identity(&dir, Path::new(path)).ok()
        };
        if self
            .drafts()?
            .iter()
            .any(|draft| draft.path.match_indices('/').nth(depth - 1)
                .is_some_and(|(end, _)| aliases_path(&draft.path[..end], path, identity)))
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
            if let Some(draft) = self.read_draft(id, writable)? {
                if draft.latest.path == path {
                    return self.recover(root, draft, writable);
                }
            }
        }
        if let Ok(drafts) = self.list_drafts(writable) {
            if let Some(info) = drafts.into_iter().find(|draft| draft.path == path) {
                if let Some(draft) = self.read_draft(info.id, writable)? {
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
                        let has_newer_edits = draft.latest.edit_seq != pending.seq;
                        self.finalize(&parent, &mut draft, pending)?;
                        return Ok(has_newer_edits);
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
            move_notice: None,
        })
    }

    pub fn checkpoint(&self, root: &Dir, mut snapshot: Snapshot) -> Result<()> {
        files::validate_note(&snapshot.path)?;
        // The draft is independent of the library being online.
        validate_snapshot(&snapshot)?;
        self.writes.fetch_add(1, Ordering::Relaxed);
        if let Some((path, commit)) = self.recent_commit(snapshot.draft_id) {
            if path != snapshot.path || snapshot.edit_seq <= commit.edit_seq {
                return Ok(());
            }
            snapshot.base_revision = Some(commit.revision.clone());
        }
        let existing = self.read_draft(snapshot.draft_id, true)?;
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
        let mut existing = self.read_draft(snapshot.draft_id, true)?;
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
        if let Some((path, known)) = self.recent_commit(snapshot.draft_id) {
            if path != snapshot.path {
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
        let encoded_size = draft.latest.text.len() as u64 + if draft.latest.format.bom { 3 } else { 0 };
        let crlf_overhead = if draft.latest.format.line_ending == LineEnding::Crlf {
            draft.latest.text.bytes().filter(|byte| *byte == b'\n').count() as u64
        } else {
            0
        };
        if encoded_size + crlf_overhead > DOCUMENT_LIMIT {
            self.persist(&draft)?;
            return Err(Error::new("size", "error.noteTooLarge"));
        }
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
                self.flushed = Some(pending.id);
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
            .recent_commit(id)
            .filter(|(_, commit)| commit.id == commit_id)
        {
            return Ok(path.to_owned());
        }
        let mut draft = self
            .read_draft(id, true)?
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
        if self.flushed == Some(pending.id) {
            self.flushed = None;
        } else {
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
        self.confirmed.retain(|(draft, _, _)| *draft != id);
        if self.confirmed.len() == RECENT_COMMITS {
            self.confirmed.pop_front();
        }
        self.confirmed.push_back((id, draft.latest.path.clone(), commit(&pending)));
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
        let Ok(bytes) = files::read_bytes(parent, &name, DOCUMENT_LIMIT) else { return };
        let revision = files::hash(&bytes);
        let known = revision == pending.after || Some(&revision) == pending.before.as_ref();
        if !known && !bytes.is_empty() && self.history.record(path, Kind::Displaced, &bytes).is_err() {
            return;
        }
        let _ = parent.remove_file(name);
    }

    pub fn discard(&mut self, id: Uuid, seq: u64) -> Result<()> {
        if let Some(draft) = self.read_draft(id, true)? {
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

fn aliases_path(stored: &str, current: &str, identity: impl Fn(&str) -> Option<String>) -> bool {
    if stored == current {
        return true;
    }
    let fold = |name: &str| name.nfc().collect::<String>().to_lowercase();
    if fold(stored) != fold(current) {
        return false;
    }
    // A renamed or unreadable spelling is ambiguous. Block the move unless both
    // names are known to identify different files on a case-sensitive filesystem.
    match (identity(stored), identity(current)) {
        (Some(old), Some(new)) => old == new,
        _ => true,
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
    decode_document(bytes).map(|(text, format, _)| (text, format))
}

fn decode_document(bytes: &[u8]) -> Result<(String, Format, bool)> {
    match decode(bytes) {
        Ok((text, format)) => Ok((text, format, false)),
        Err(error) => {
            let legacy = decode_legacy(bytes).ok_or(error)?;
            let (text, format) = decode_text(&legacy, false)?;
            Ok((text, format, true))
        }
    }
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
    if !raw.contains('\r') {
        return Ok((raw.to_owned(), Format { bom, line_ending: LineEnding::Lf }));
    }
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
    let normalized = if cr == 0 { raw.replace("\r\n", "\n") }
        else if crlf == 0 { raw.replace('\r', "\n") }
        else { raw.replace("\r\n", "\n").replace('\r', "\n") };
    Ok((normalized, Format { bom, line_ending }))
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
    let (text, mut format, legacy) = decode_document(&bytes)?;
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
        move_notice: None,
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
    move_note(root, root_path, path, to, base, "error.reopenToRename", files::relocate)
}

/// Moves a note into another folder of the vault. The file name may change; nothing is replaced.
pub fn relocate(root: &Dir, root_path: &Path, path: &str, to: &str, base: &str) -> Result<()> {
    move_note(root, root_path, path, to, base, "error.reopenToMove", files::relocate)
}

fn move_note(
    root: &Dir,
    root_path: &Path,
    path: &str,
    to: &str,
    base: &str,
    changed: &'static str,
    relocate: impl FnOnce(&Dir, &Path, &str, &Dir, &Path, &str) -> std::io::Result<()>,
) -> Result<()> {
    let from = files::note_parent(root, path)?;
    let destination = files::note_parent(root, to)?;
    let source = files::basename(path);
    let target = files::basename(to);
    let from_path = root_path.join(files::parent_path(path));
    let to_path = root_path.join(files::parent_path(to));
    if files::revision(&from, source)?.as_deref() != Some(base) {
        return Err(Error::conflict(changed));
    }
    relocate(&from, &from_path, source, &destination, &to_path, target)?;
    if !files::revision(&destination, target).is_ok_and(|revision| revision.as_deref() == Some(base)) {
        if files::relocate(&destination, &to_path, target, &from, &from_path, source).is_err() {
            return Err(Error::conflict("error.fileKeptAt").with_param("path", to));
        }
        return Err(Error::conflict(changed));
    }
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
    files::validate_note(path)?;
    trash_file_with(root, root_path, path, base, |_, absolute| dispose(absolute))
}

pub(crate) fn trash_file_with(
    root: &Dir,
    root_path: &Path,
    path: &str,
    base: &str,
    dispose: impl FnOnce(&Dir, &Path) -> Result<()>,
) -> Result<()> {
    files::validate_path(path)?;
    let parent = files::dir_at(root, files::parent_path(path))?;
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
            || files::directory_identity(&staging, &absolute_folder)?
                != files::directory_identity(&files::root_handle(&absolute_folder)?, &absolute_folder)?
        {
            return Err(Error::conflict("error.changedWhileMoving"));
        }
        dispose(&staging, &absolute_folder.join(name))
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

#[cfg(test)]
mod persistence_invariants {
    use super::*;

    fn fixture() -> (tempfile::TempDir, Dir, Documents) {
        let run = match std::env::var_os("SSD_DEV_TMP_DIR") {
            Some(dir) => tempfile::tempdir_in(dir),
            None => tempfile::tempdir(),
        }.unwrap();
        let root = files::root_handle(run.path()).unwrap();
        let docs = Documents::new(run.path().join("drafts"), History::new(run.path().join("history")));
        (run, root, docs)
    }

    fn pending_draft(path: &str, draft_id: Uuid) -> Draft {
        let before = Some(files::hash(b"old"));
        Draft {
            latest: Snapshot { path: path.into(), draft_id, edit_seq: 1, base_revision: before.clone(),
                format: Format::default(), text: "new".into() },
            pending: Some(Pending { id: Uuid::new_v4(), seq: 1, before, after: files::hash(b"new") }),
        }
    }

    #[cfg(unix)]
    #[test]
    fn readonly_never_relocates_an_interrupted_swap() {
        let (run, root, mut docs) = fixture();
        let draft_id = Uuid::new_v4();
        let draft = pending_draft("note.md", draft_id);
        let pending = draft.pending.as_ref().unwrap();
        let aside = format!("{}.swap", pending.backup());
        fs::write(run.path().join(&aside), b"old").unwrap();
        fs::write(run.path().join(pending.candidate()), b"new").unwrap();
        docs.persist(&draft).unwrap();
        let read = docs.read(&root, "note.md", false, Some(draft_id)).unwrap();
        assert!(!read.writable && read.recovered);
        assert!(!run.path().join("note.md").exists());
        assert_eq!(fs::read(run.path().join(&aside)).unwrap(), b"old");
        docs.read(&root, "note.md", true, Some(draft_id)).unwrap();
        assert!(!run.path().join(&aside).exists());
        assert_eq!(fs::read(run.path().join("note.md")).unwrap(), b"old");
    }

    #[cfg(unix)]
    #[test]
    fn recovery_keeps_an_unknown_candidate_it_cannot_archive() {
        let (run, root, mut docs) = fixture();
        let draft_id = Uuid::new_v4();
        let draft = pending_draft("note.md", draft_id);
        let candidate = run.path().join(draft.pending.as_ref().unwrap().candidate());
        fs::write(run.path().join("note.md"), b"old").unwrap();
        fs::File::create(&candidate).unwrap().set_len(DOCUMENT_LIMIT + 1).unwrap();
        docs.persist(&draft).unwrap();
        assert!(docs.read(&root, "note.md", true, Some(draft_id)).unwrap().recovered);
        assert_eq!(fs::metadata(candidate).unwrap().len(), DOCUMENT_LIMIT + 1);
    }

    #[test]
    fn stale_preferred_id_recovers_the_same_path_draft() {
        let (run, root, mut docs) = fixture();
        fs::write(run.path().join("note.md"), b"old").unwrap();
        let id = Uuid::new_v4();
        docs.checkpoint(&root, pending_draft("note.md", id).latest).unwrap();
        let doc = docs.read(&root, "note.md", true, Some(Uuid::new_v4())).unwrap();
        assert_eq!((doc.draft_id, doc.recovered, doc.text.as_str()), (id, true, "new"));
    }

    #[test]
    fn bom_overhead_cannot_write_an_unreadable_note() {
        let (run, root, mut docs) = fixture();
        let path = "note.md";
        fs::write(run.path().join(path), b"\xef\xbb\xbfold").unwrap();
        let opened = docs.read(&root, path, true, None).unwrap();
        let snapshot = Snapshot { path: path.into(), draft_id: opened.draft_id, edit_seq: 1,
            base_revision: opened.base_revision, format: opened.format, text: "a".repeat(DOCUMENT_LIMIT as usize) };
        let error = docs.save(&root, run.path(), snapshot, false).unwrap_err();
        assert_eq!(error.code, "size");
        assert_eq!(fs::read(run.path().join(path)).unwrap(), b"\xef\xbb\xbfold");
        let draft = docs.read(&root, path, true, Some(opened.draft_id)).unwrap();
        assert_eq!(draft.text.len() as u64, DOCUMENT_LIMIT);
    }

    #[test]
    fn renamed_draft_path_protects_note_and_folder() {
        let (run, root, docs) = fixture();
        fs::create_dir(run.path().join("Work")).unwrap();
        fs::write(run.path().join("Work/Note.md"), b"old").unwrap();
        docs.checkpoint(&root, pending_draft("Work/Note.md", Uuid::new_v4()).latest).unwrap();
        fs::rename(run.path().join("Work"), run.path().join("temp")).unwrap();
        fs::rename(run.path().join("temp"), run.path().join("work")).unwrap();
        fs::rename(run.path().join("work/Note.md"), run.path().join("work/temp.md")).unwrap();
        fs::rename(run.path().join("work/temp.md"), run.path().join("work/note.md")).unwrap();
        assert_eq!(docs.require_no_draft(&root, "work/note.md").unwrap_err().code, "draft");
        assert_eq!(docs.require_no_draft_in_folder(&root, "work").unwrap_err().code, "draft");
        assert!(docs.require_no_draft(&root, "work/other.md").is_ok());
    }

    #[test]
    fn keeps_recent_commit_retries_with_bounded_memory() {
        let (_run, root, mut docs) = fixture();
        let mut commits = Vec::new();
        for _ in 0..RECENT_COMMITS + 2 {
            let id = Uuid::new_v4();
            let mut draft = pending_draft("note.md", id);
            let pending = draft.pending.take().unwrap();
            let commit_id = pending.id;
            docs.flushed = Some(commit_id);
            docs.finalize(&root, &mut draft, pending).unwrap();
            commits.push((id, commit_id));
        }
        assert_eq!(docs.confirmed.len(), RECENT_COMMITS);
        assert_eq!(docs.confirm(&root, commits.last().unwrap().0, commits.last().unwrap().1).unwrap(), "note.md");
        assert!(docs.confirm(&root, commits[0].0, commits[0].1).is_err());
        assert!(docs.flushed.is_none());
    }

    #[test]
    fn move_rolls_back_bytes_changed_after_the_source_revision_check() {
        let (run, root, _) = fixture();
        // Use the same canonical vault path as the desktop command, including on Windows.
        let path = fs::canonicalize(run.path()).unwrap();
        fs::write(path.join("before.md"), b"old").unwrap();
        let error = move_note(
            &root, &path, "before.md", "after.md", &files::hash(b"old"), "error.reopenToMove",
            |from, from_path, name, to, to_path, target| {
                fs::write(path.join("before.md"), b"external")?;
                files::relocate(from, from_path, name, to, to_path, target)
            },
        ).unwrap_err();
        assert_eq!(error.message_key, "error.reopenToMove");
        assert_eq!(fs::read(path.join("before.md")).unwrap(), b"external");
        assert!(!path.join("after.md").exists());
    }
}
