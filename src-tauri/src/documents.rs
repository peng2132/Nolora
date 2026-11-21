use crate::files::{self, Error, Result};
use cap_std::fs::{Dir, OpenOptions};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{self, ErrorKind, Write},
    path::{Path, PathBuf},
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
    confirmed: HashMap<Uuid, (String, Commit)>,
}

impl Documents {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            confirmed: HashMap::new(),
        }
    }

    fn record(&self, id: Uuid) -> PathBuf {
        self.path.join(format!("{id}.json"))
    }

    fn read_draft(&self, id: Uuid) -> Result<Option<Draft>> {
        let record: Option<Draft> = files::read_json(&self.record(id))?;
        if record
            .as_ref()
            .is_some_and(|draft| draft.latest.draft_id != id)
        {
            return Err(Error::new("record", "草稿标识不一致，原件已保留"));
        }
        Ok(record)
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

    pub fn drafts(&self) -> Result<Vec<DraftInfo>> {
        let entries = match fs::read_dir(&self.path) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(e.into()),
        };
        let mut result = vec![];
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
                result.push(DraftInfo {
                    id,
                    path: draft.latest.path,
                    edit_seq: draft.latest.edit_seq,
                });
            }
        }
        result.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(result)
    }

    pub fn require_no_draft(&self, path: &str) -> Result<()> {
        if self.drafts()?.iter().any(|draft| draft.path == path) {
            return Err(Error::new(
                "draft",
                "这篇笔记有待处理的草稿，请先打开笔记处理草稿",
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
                "文件夹内有待处理的草稿，请先恢复并保存草稿",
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
                match verify(&parent, path, &pending)? {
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
                        self.clean_candidate(&parent, &pending);
                    }
                    Verification::Unapplied => (),
                }
            }
            if files::revision(&parent, target)? != draft.latest.base_revision {
                return Err(Error::conflict(
                    "磁盘笔记已改变，磁盘版本与本地草稿均已保留",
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
        if let Some((path, commit)) = self.confirmed.get(&snapshot.draft_id) {
            if path != &snapshot.path || snapshot.edit_seq <= commit.edit_seq {
                return Ok(());
            }
            snapshot.base_revision = Some(commit.revision.clone());
        }
        let existing = self.read_draft(snapshot.draft_id)?;
        if let Some(old) = &existing {
            if old.latest.path != snapshot.path {
                return Err(Error::new("record", "草稿路径已改变"));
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

    pub fn save(&mut self, root: &Dir, root_path: &Path, mut snapshot: Snapshot) -> Result<Commit> {
        validate_snapshot(&snapshot)?;
        let parent = files::note_parent(root, &snapshot.path)?;
        let mut existing = self.read_draft(snapshot.draft_id)?;
        if let Some(draft) = &mut existing {
            if draft.latest.path != snapshot.path {
                return Err(Error::new("record", "草稿路径已改变"));
            }
            if let Some(pending) = draft.pending.clone() {
                match verify(&parent, &snapshot.path, &pending)? {
                    Verification::Applied if pending.seq == snapshot.edit_seq => {
                        return Ok(commit(&pending))
                    }
                    Verification::Applied => {
                        self.finalize(&parent, draft, pending)?;
                    }
                    Verification::Unapplied => {
                        draft.pending = None;
                        self.persist(draft)?;
                        self.clean_candidate(&parent, &pending);
                    }
                }
            }
            if draft.latest.edit_seq > snapshot.edit_seq {
                return Err(Error::new("stale", "已有更新的编辑，请重新保存"));
            }
            snapshot.base_revision = draft.latest.base_revision.clone();
            snapshot.format = draft.latest.format;
        }
        if let Some((path, known)) = self.confirmed.get(&snapshot.draft_id) {
            if path != &snapshot.path {
                return Err(Error::new("record", "草稿路径已改变"));
            }
            if known.edit_seq == snapshot.edit_seq {
                return Ok(known.clone());
            }
            if known.edit_seq > snapshot.edit_seq {
                return Err(Error::new("stale", "已有更新的编辑，请重新保存"));
            }
            snapshot.base_revision = Some(known.revision.clone());
        }
        if existing.is_none()
            && snapshot.base_revision.is_none()
            && files::revision(&parent, files::basename(&snapshot.path))?.is_some()
        {
            return Err(Error::new("exists", "同名笔记已存在"));
        }
        let mut draft = Draft {
            latest: snapshot,
            pending: None,
        };
        let target = files::basename(&draft.latest.path);
        self.persist(&draft)?;
        if files::revision(&parent, target)? != draft.latest.base_revision {
            return Err(Error::conflict(
                "磁盘笔记已改变，磁盘版本与本地草稿均已保留",
            ));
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

        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        let mut candidate = parent.open_with(pending.candidate(), &options)?;
        candidate.write_all(&encoded)?;
        if pending.before.is_some() {
            candidate.set_permissions(files::normal_metadata(&parent, target)?.permissions())?;
        }
        files::sync_file(&candidate)?;
        drop(candidate);
        if files::revision(&parent, target)? != pending.before {
            return Err(Error::conflict("磁盘笔记在保存期间发生变化，草稿已保留"));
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
        match verify(&parent, &draft.latest.path, &pending)? {
            Verification::Applied => {
                files::sync_file(&files::open_file(&parent, target)?)?;
                files::sync_dir(&parent)?;
                Ok(commit(&pending))
            }
            Verification::Unapplied => {
                operation?;
                Err(Error::new("pending", "保存尚未确认，草稿已保留"))
            }
        }
    }

    pub fn confirm(&mut self, root: &Dir, id: Uuid, commit_id: Uuid) -> Result<()> {
        if self
            .confirmed
            .get(&id)
            .is_some_and(|(_, commit)| commit.id == commit_id)
        {
            return Ok(());
        }
        let mut draft = self
            .read_draft(id)?
            .ok_or_else(|| Error::new("record", "找不到保存记录"))?;
        let pending = draft
            .pending
            .clone()
            .filter(|pending| pending.id == commit_id)
            .ok_or_else(|| Error::new("stale", "这次保存已被更新版本替代"))?;
        let parent = files::note_parent(root, &draft.latest.path)?;
        match verify(&parent, &draft.latest.path, &pending)? {
            Verification::Applied => self.finalize(&parent, &mut draft, pending),
            Verification::Unapplied => Err(Error::new("pending", "保存尚未确认，草稿已保留")),
        }
    }

    fn finalize(&mut self, parent: &Dir, draft: &mut Draft, pending: Pending) -> Result<()> {
        files::sync_file(&files::open_file(
            parent,
            files::basename(&draft.latest.path),
        )?)?;
        files::sync_dir(parent)?;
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

    fn clean_candidate(&self, parent: &Dir, pending: &Pending) {
        if files::revision(parent, &pending.candidate())
            .ok()
            .flatten()
            .as_deref()
            == Some(&pending.after)
        {
            let _ = parent.remove_file(pending.candidate());
        }
    }

    pub fn discard(&mut self, id: Uuid, seq: u64) -> Result<()> {
        if let Some(draft) = self.read_draft(id)? {
            if draft.latest.edit_seq != seq {
                return Err(Error::new("stale", "草稿已更新"));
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
        return Err(Error::new("size", "正文超过 32 MiB，编辑内容仍在窗口中"));
    }
    if snapshot.format.line_ending == LineEnding::Mixed {
        return Err(Error::new("format", "混合换行的笔记可另存为 UTF-8"));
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

fn verify(parent: &Dir, path: &str, pending: &Pending) -> Result<Verification> {
    let target = files::revision(parent, files::basename(path))?;
    let backup = files::revision(parent, &pending.backup())?;
    if target.as_deref() == Some(&pending.after) && backup == pending.before {
        return Ok(Verification::Applied);
    }
    if target == pending.before
        && (backup.is_none() || (!cfg!(windows) && backup.as_deref() == Some(&pending.after)))
    {
        return Ok(Verification::Unapplied);
    }
    Err(Error::conflict(if backup.is_some() {
        format!(
            "磁盘版本与本地编辑均已保留。换下的文件位于「{}」",
            files::join(files::parent_path(path), &pending.backup())
        )
    } else {
        "无法确认上次写入，磁盘版本与本地草稿均已保留".to_owned()
    }))
}

pub fn decode(bytes: &[u8]) -> Result<(String, Format)> {
    let original = bytes.strip_prefix(b"\xef\xbb\xbf");
    let bom = original.is_some();
    let raw = std::str::from_utf8(original.unwrap_or(bytes))
        .map_err(|_| Error::new("encoding", "这篇笔记无法按 UTF-8 打开，原文件已保留"))?;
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
    let (text, format) = decode(&bytes)?;
    let problem = (format.line_ending == LineEnding::Mixed)
        .then(|| Error::new("format", "文件含混合换行，可另存为 UTF-8 后编辑"));
    Ok(Document {
        path: path.to_owned(),
        draft_id: Uuid::new_v4(),
        edit_seq: 0,
        base_revision: Some(files::hash(&bytes)),
        format,
        text,
        writable: writable && problem.is_none(),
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
        return Err(Error::new("path", "请在当前目录内重命名文件夹"));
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

pub fn trash_folder(root: &Dir, root_path: &Path, path: &str) -> Result<()> {
    files::validate_path(path)?;
    let absolute = files::checked_directory(root, root_path, path)?;
    #[cfg(target_os = "macos")]
    let result = {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut trash = trash::TrashContext::new();
        trash.set_delete_method(DeleteMethod::NsFileManager);
        trash.delete(absolute)
    };
    #[cfg(not(target_os = "macos"))]
    let result = trash::delete(absolute);
    result.map_err(|_| Error::new("trash", "系统废纸篓不可用"))
}

pub fn rename(root: &Dir, root_path: &Path, path: &str, to: &str, base: &str) -> Result<()> {
    files::validate_note(to)?;
    if files::parent_path(path) != files::parent_path(to) {
        return Err(Error::new("path", "请在当前文件夹内重命名"));
    }
    let parent = files::note_parent(root, path)?;
    let source = files::basename(path);
    let target = files::basename(to);
    if files::revision(&parent, source)?.as_deref() != Some(base) {
        return Err(Error::conflict("磁盘笔记已改变，请重新打开后重命名"));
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

pub fn trash(root: &Dir, root_path: &Path, path: &str, base: &str) -> Result<()> {
    let parent = files::note_parent(root, path)?;
    let name = files::basename(path);
    if files::revision(&parent, name)?.as_deref() != Some(base) {
        return Err(Error::conflict("磁盘笔记已改变，请重新打开后移到废纸篓"));
    }
    // Trash APIs take an absolute path. Stage the exact revision under an
    // exclusive name first so a concurrent external replacement is preserved.
    let staged = files::hidden_name(Uuid::new_v4(), "trash");
    let absolute_parent = root_path.join(files::parent_path(path));
    files::replace(&parent, &absolute_parent, name, &staged, false, "")?;
    let result: Result<()> = (|| {
        if files::revision(&parent, &staged)?.as_deref() != Some(base)
            || fs::canonicalize(&absolute_parent)? != absolute_parent
        {
            return Err(Error::conflict("文件在移动期间发生变化"));
        }
        trash::delete(absolute_parent.join(&staged))
            .map_err(|_| Error::new("trash", "系统废纸篓不可用"))?;
        Ok(())
    })();
    if let Err(error) = result {
        if files::replace(&parent, &absolute_parent, &staged, name, false, "").is_err() {
            return Err(Error::conflict(format!(
                "文件已保留在「{}」",
                files::join(files::parent_path(path), &staged)
            )));
        }
        return Err(error);
    }
    files::sync_dir(&parent).map_err(|e: io::Error| e.into())
}
