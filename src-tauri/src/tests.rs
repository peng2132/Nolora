use crate::{
    documents::{self, Documents, Format, LineEnding, Snapshot},
    files,
    history::{History, Kind},
    markdown,
};
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::SystemTime,
};
use uuid::Uuid;

#[path = "tests/pbt.rs"]
pub(crate) mod pbt;
#[path = "tests/vault_properties.rs"]
mod properties;

pub(crate) fn set_modified(path: &Path, modified: SystemTime) -> io::Result<()> {
    #[cfg(windows)]
    let file = {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_WRITE_ATTRIBUTES,
        };

        // Some fixtures set the age of directories as well as ordinary files.
        fs::OpenOptions::new()
            .access_mode(FILE_WRITE_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)?
    };
    #[cfg(not(windows))]
    let file = fs::File::open(path)?;

    file.set_modified(modified)
}

// Version history goes beside the drafts, as it does under a library's metadata folder.
fn documents_at(drafts: PathBuf) -> Documents {
    let history = History::new(drafts.with_file_name("history"));
    Documents::new(drafts, history)
}

fn snapshot(
    path: &str,
    id: Uuid,
    seq: u64,
    text: &str,
    revision: Option<String>,
    format: Format,
) -> Snapshot {
    Snapshot {
        path: path.into(),
        draft_id: id,
        edit_seq: seq,
        text: text.into(),
        base_revision: revision,
        format,
    }
}

#[test]
fn folder_changes_preserve_nested_content_and_path_boundaries() {
    let run = tempfile::tempdir().unwrap();
    let root_path = &fs::canonicalize(run.path()).unwrap();
    fs::create_dir_all(root_path.join("记录/周记")).unwrap();
    fs::create_dir(root_path.join("记录归档")).unwrap();
    let note = "记录/周记/第一周.md";
    let sibling = "记录归档/旧笔记.md";
    fs::write(root_path.join(note), "原稿").unwrap();
    fs::write(root_path.join("记录/周记/附件.txt"), "附件").unwrap();
    let root = files::root_handle(root_path).unwrap();
    let mut docs = documents_at(root_path.join(".drafts"));
    let saved = docs.read(&root, note, true, None).unwrap();
    docs.checkpoint(&root, snapshot(note, saved.draft_id, 1, "编辑", saved.base_revision, saved.format)).unwrap();
    assert_eq!(docs.require_no_draft_in_folder(&root, "记录").unwrap_err().code, "draft");
    assert!(docs.require_no_draft_in_folder(&root, "记录归档").is_ok());

    docs.discard(saved.draft_id, 1).unwrap();
    assert_eq!(documents::rename_folder(&root, root_path, "记录", "记录归档").unwrap_err().code, "exists");
    assert!(documents::rename_folder(&root, root_path, "记录", "记录归档/移动").is_err());
    documents::rename_folder(&root, root_path, "记录", "整理").unwrap();
    let moved = "整理/周记/第一周.md";
    assert_eq!(fs::read_to_string(root_path.join(moved)).unwrap(), "原稿");
    assert_eq!(fs::read_to_string(root_path.join("整理/周记/附件.txt")).unwrap(), "附件");

    let mut preferences = crate::library::Preferences {
        favorites: vec![note.into(), sibling.into()],
        recent: vec![note.into()],
        last_path: Some(note.into()),
        draft_id: Some(saved.draft_id),
        folder_order: vec!["记录归档".into(), "记录".into(), "记录/周记".into()],
    };
    preferences.relocate_folder("记录", Some("整理"));
    assert_eq!(preferences.favorites, [moved, sibling]);
    assert_eq!(preferences.recent, [moved]);
    assert_eq!(preferences.last_path.as_deref(), Some(moved));
    assert_eq!(preferences.draft_id, None);
    assert_eq!(preferences.folder_order, ["记录归档", "整理", "整理/周记"]);
    preferences.relocate_folder("整理", None);
    assert_eq!(preferences.favorites, [sibling]);
    assert!(preferences.recent.is_empty());
    assert_eq!(preferences.last_path, None);
    assert_eq!(preferences.folder_order, ["记录归档"]);
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "moves a disposable test directory to the macOS Trash"]
fn folder_moves_to_macos_trash() {
    let run = tempfile::tempdir().unwrap();
    let path = &fs::canonicalize(run.path()).unwrap();
    let folder = format!("Nolora-QA-{}", Uuid::new_v4());
    fs::create_dir(path.join(&folder)).unwrap();
    fs::write(path.join(&folder).join("内容.md"), "废纸篓验收").unwrap();
    let root = files::root_handle(path).unwrap();
    assert!(files::checked_directory(&root, path, "").is_ok());
    assert!(documents::trash_folder(&root, path, "").is_err());
    documents::trash_folder(&root, path, &folder).unwrap();
    assert!(!path.join(&folder).exists());
}

#[test]
fn moving_folders_reparents_without_replacing_or_changing_contents() {
    let run = tempfile::tempdir().unwrap();
    let root_path = &fs::canonicalize(run.path()).unwrap();
    fs::create_dir_all(root_path.join("项目/周记")).unwrap();
    fs::create_dir_all(root_path.join("归档/项目")).unwrap();
    fs::write(root_path.join("项目/周记/笔记.md"), "原稿").unwrap();
    fs::write(root_path.join("项目/文件.bin"), [0, 128, 255]).unwrap();
    fs::write(root_path.join("归档/项目/现有.md"), "已有内容").unwrap();
    let root = files::root_handle(root_path).unwrap();
    let cyclic = documents::move_folder(&root, root_path, "项目", "项目/周记/项目").unwrap_err();
    assert_eq!(cyclic.message_key, "error.folderMoveTarget");
    let collision = documents::move_folder(&root, root_path, "项目", "归档/项目").unwrap_err();
    assert_eq!(collision.code, "exists");
    assert_eq!(collision.params["name"], "项目");
    assert_eq!(fs::read_to_string(root_path.join("归档/项目/现有.md")).unwrap(), "已有内容");
    assert!(root_path.join("项目/周记/笔记.md").is_file());

    fs::create_dir(root_path.join("归档/季度")).unwrap();
    documents::move_folder(&root, root_path, "项目", "归档/季度/项目").unwrap();
    assert!(!root_path.join("项目").exists());
    assert_eq!(fs::read(root_path.join("归档/季度/项目/文件.bin")).unwrap(), [0, 128, 255]);
    documents::move_folder(&root, root_path, "归档/季度/项目", "项目").unwrap();
    assert!(!root_path.join("归档/季度/项目").exists());
    assert_eq!(fs::read_to_string(root_path.join("项目/周记/笔记.md")).unwrap(), "原稿");
}

#[test]
fn preserves_utf8_bom_crlf_and_missing_final_newline() {
    let bytes = "\u{feff}# 写作\r\n初稿📝".as_bytes();
    let (text, format) = documents::decode(bytes).unwrap();
    assert_eq!(text, "# 写作\n初稿📝");
    assert!(format.bom);
    assert_eq!(format.line_ending, LineEnding::Crlf);
    assert_eq!(documents::encode(&text, format), bytes);
    assert_eq!(
        documents::decode(b"a\r\nb\n").unwrap().1.line_ending,
        LineEnding::Mixed
    );
    assert!(documents::decode(&[0xff]).is_err());
}

#[test]
fn late_draft_keeps_latest_text_and_rebases_after_restart() {
    let run = tempfile::tempdir().unwrap();
    let root_path = fs::canonicalize(run.path()).unwrap().join("vault");
    let drafts_path = run.path().join("drafts");
    fs::create_dir(&root_path).unwrap();
    let root = files::root_handle(&root_path).unwrap();
    let path = "周记.md";
    let initial = "# 周记\r\n初稿";
    fs::write(root_path.join(path), initial).unwrap();
    let base = Some(files::hash(initial.as_bytes()));
    let id = Uuid::new_v4();
    let format = Format {
        bom: false,
        line_ending: LineEnding::Crlf,
    };
    let mut docs = documents_at(drafts_path.clone());
    let tenth = snapshot(path, id, 10, "# 周记\n第十版", base.clone(), format);
    let first_commit = docs.save(&root, &root_path, tenth.clone(), false).unwrap();
    assert_eq!(
        fs::read_to_string(root_path.join(path)).unwrap(),
        "# 周记\r\n第十版"
    );
    let eleventh = snapshot(path, id, 11, "# 周记\n第十一版", base.clone(), format);
    docs.checkpoint(&root, eleventh.clone()).unwrap();
    let retry = docs.save(&root, &root_path, tenth, false).unwrap();
    assert_eq!(retry.id, first_commit.id);
    drop(docs);
    let mut recovered = documents_at(drafts_path.clone());
    let doc = recovered.read(&root, path, true, Some(id)).unwrap();
    assert_eq!(doc.text, eleventh.text);
    assert!(doc.recovered);
    assert!(doc.problem.is_none());
    assert_eq!(
        doc.base_revision.as_deref(),
        Some(first_commit.revision.as_str())
    );

    drop(recovered);
    let mut recovered = documents_at(drafts_path);
    let doc = recovered.read(&root, path, true, Some(id)).unwrap();
    assert_eq!(doc.text, eleventh.text);
    // A checkpoint and commit can still carry the client-side pre-confirmation revision.
    let commit = recovered.save(&root, &root_path, eleventh, false).unwrap();
    recovered.confirm(&root, id, commit.id).unwrap();
    assert!(recovered.drafts().unwrap().is_empty());
    assert_eq!(
        fs::read_to_string(root_path.join(path)).unwrap(),
        "# 周记\r\n第十一版"
    );
}

#[test]
fn changed_disk_bytes_are_kept_next_to_the_recovery_draft() {
    let run = tempfile::tempdir().unwrap();
    let path = "已有笔记.md";
    let root_path = run.path().join("notes");
    fs::create_dir(&root_path).unwrap();
    let root = files::root_handle(&root_path).unwrap();
    fs::write(root_path.join(path), "初稿").unwrap();
    let mut docs = documents_at(run.path().join("drafts"));
    let doc = docs.read(&root, path, true, None).unwrap();
    let working = snapshot(
        path,
        doc.draft_id,
        1,
        "本地编辑",
        doc.base_revision,
        doc.format,
    );
    fs::write(root_path.join(path), "外部编辑").unwrap();
    assert_eq!(
        docs.save(&root, &root_path, working.clone(), false)
            .unwrap_err()
            .code,
        "conflict"
    );
    assert_eq!(
        fs::read_to_string(root_path.join(path)).unwrap(),
        "外部编辑"
    );
    assert_eq!(docs.require_no_draft(&root, path).unwrap_err().code, "draft");
    assert!(docs.require_no_draft(&root, "另一篇笔记.md").is_ok());
    drop(docs);
    let recovered = documents_at(run.path().join("drafts"))
        .read(&root, path, true, Some(working.draft_id))
        .unwrap();
    assert_eq!(recovered.text, "本地编辑");
    assert!(recovered.problem.is_some());
}

#[test]
fn exclusive_create_and_rename_do_not_overwrite_names() {
    let run = tempfile::tempdir().unwrap();
    let root_path = fs::canonicalize(run.path()).unwrap();
    let root = files::root_handle(&root_path).unwrap();
    fs::write(root_path.join("同名.md"), "保留").unwrap();
    let mut docs = documents_at(root_path.join("drafts"));
    let new = snapshot(
        "同名.md",
        Uuid::new_v4(),
        1,
        "新文件",
        None,
        Format::default(),
    );
    assert_eq!(docs.save(&root, &root_path, new, false).unwrap_err().code, "exists");
    fs::write(root_path.join("笔记.md"), "内容").unwrap();
    let collision = documents::rename(
        &root,
        &root_path,
        "笔记.md",
        "同名.md",
        &files::hash("内容".as_bytes()),
    ).unwrap_err();
    assert_eq!(collision.code, "exists");
    assert_eq!(
        fs::read_to_string(root_path.join("同名.md")).unwrap(),
        "保留"
    );
    assert_eq!(
        fs::read_to_string(root_path.join("笔记.md")).unwrap(),
        "内容"
    );
}

#[test]
fn parses_frontmatter_and_scopes_attachment_paths() {
    let text = "---\ntags: [生活, 阅读]\n---\n# 主标题\n\n日常片段。\n\n[[链接]]";
    let parsed = markdown::parse_structure(text);
    assert_eq!(parsed.title, "主标题");
    assert_eq!(parsed.tags, ["生活", "阅读"]);
    assert!(!serde_json::to_string(&parsed)
        .unwrap()
        .contains("日常片段。"));
    assert!(parsed.links[0].wiki);
    assert!(markdown::render(text).contains("data-wiki=\"true\""));
    assert!(markdown::render("<b>样例</b>").contains("&lt;b&gt;"));
    assert_eq!(
        markdown::relative_target("随笔/当天.md", "../附件/图片.png").unwrap(),
        "附件/图片.png"
    );
    assert!(markdown::relative_target("随笔/当天.md", "../../图片.png").is_err());
    assert!(files::validate_note("../文件.md").is_err());
}

#[cfg(unix)]
#[test]
fn directory_handle_refuses_linked_file_or_folder() {
    let run = tempfile::tempdir().unwrap();
    let inner = run.path().join("notes");
    fs::create_dir(&inner).unwrap();
    fs::write(run.path().join("photo.md"), b"unrelated").unwrap();
    std::os::unix::fs::symlink(run.path(), inner.join("outside")).unwrap();
    std::os::unix::fs::symlink(run.path().join("photo.md"), inner.join("linked.md")).unwrap();
    let root = files::root_handle(&inner).unwrap();
    assert!(files::dir_at(&root, "outside").is_err());
    assert!(files::open_file(&root, "linked.md").is_err());
    assert!(files::entries(&root, "").unwrap().0.is_empty());
}

#[test]
fn another_instance_cannot_acquire_the_same_write_lock() {
    let run = tempfile::tempdir().unwrap();
    let root = files::root_handle(run.path()).unwrap();
    let identity = files::directory_identity(&root, Path::new(run.path())).unwrap();
    let lock = files::lock_directory(run.path(), &identity)
        .unwrap()
        .unwrap();
    assert!(files::lock_directory(run.path(), &identity)
        .unwrap()
        .is_none());
    drop(lock);
    assert!(files::lock_directory(run.path(), &identity)
        .unwrap()
        .is_some());
}

#[test]
fn vault_stats_detect_orphans_and_zip_backup_writes_valid_archive() {
    let run = tempfile::tempdir().unwrap();
    let root_path = run.path().join("vault");
    let data_path = run.path().join("data");
    let cache_path = run.path().join("cache");
    fs::create_dir_all(root_path.join("assets")).unwrap();
    let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
    fs::write(root_path.join("assets/used.png"), png).unwrap();
    fs::write(root_path.join("assets/unused.png"), png).unwrap();
    fs::write(root_path.join("笔记.md"), "# 标题\n\n![图](assets/used.png)\n").unwrap();

    let root = files::root_handle(&root_path).unwrap();
    let identity = files::directory_identity(&root, &root_path).unwrap();
    let (vault, _rx) = crate::library::Vault::new(
        root_path.clone(),
        root,
        identity,
        Uuid::new_v4(),
        &data_path,
        &cache_path,
    )
    .unwrap();

    let stats = crate::backup::collect_stats(&vault).unwrap();
    assert_eq!(stats.notes, 1);
    assert_eq!(stats.folders, 1);
    assert_eq!(stats.images, 2);
    assert_eq!(stats.orphan_images, 1);
    assert_eq!(markdown::image_extension("image/png"), "png");

    let dest = run.path().join("backup/test-backup.zip");
    let backup = crate::backup::write_zip_backup(&vault, &dest).unwrap();
    assert!(dest.exists());
    // 3 vault files + .nolora-meta/preferences.json = 4 ZIP entries
    assert_eq!(backup.files, 4);
    let zip = fs::read(&dest).unwrap();
    assert!(zip.starts_with(b"PK\x03\x04"));
    assert_eq!(&zip[zip.len() - 22..zip.len() - 18], b"PK\x05\x06");
}

#[test]
fn moving_a_note_keeps_its_bytes_and_never_replaces_a_file() {
    let run = tempfile::tempdir().unwrap();
    let path = fs::canonicalize(run.path()).unwrap();
    let root = files::root_handle(&path).unwrap();
    fs::create_dir_all(path.join("随笔/归档")).unwrap();
    fs::write(path.join("随笔/日记.md"), "正文").unwrap();
    fs::write(path.join("随笔/归档/占位.md"), "已有").unwrap();
    let revision = files::hash("正文".as_bytes());

    // A stale revision or an occupied destination leaves both files alone.
    assert!(documents::relocate(&root, &path, "随笔/日记.md", "日记.md", "stale").is_err());
    assert!(
        documents::relocate(&root, &path, "随笔/日记.md", "随笔/归档/占位.md", &revision).is_err()
    );
    assert!(documents::relocate(&root, &path, "随笔/日记.md", "../外面.md", &revision).is_err());
    assert_eq!(fs::read_to_string(path.join("随笔/日记.md")).unwrap(), "正文");
    assert_eq!(
        fs::read_to_string(path.join("随笔/归档/占位.md")).unwrap(),
        "已有"
    );

    documents::relocate(&root, &path, "随笔/日记.md", "随笔/归档/日记.md", &revision).unwrap();
    assert!(!path.join("随笔/日记.md").exists());
    assert_eq!(
        fs::read_to_string(path.join("随笔/归档/日记.md")).unwrap(),
        "正文"
    );
    documents::relocate(&root, &path, "随笔/归档/日记.md", "日记.md", &revision).unwrap();
    assert_eq!(fs::read_to_string(path.join("日记.md")).unwrap(), "正文");
}

#[test]
fn mixed_line_endings_and_gbk_notes_open_for_editing() {
    let run = tempfile::tempdir().unwrap();
    let root = files::root_handle(run.path()).unwrap();

    // Mostly CRLF with one stray LF: editable, saved back as CRLF throughout.
    fs::write(run.path().join("混合.md"), b"a\r\nb\r\nc\nd\r\n").unwrap();
    let mixed = documents::read_disk(&root, "混合.md", true).unwrap();
    assert!(mixed.writable);
    assert_eq!(mixed.text, "a\nb\nc\nd\n");
    assert_eq!(mixed.format.line_ending, LineEnding::Crlf);
    assert_eq!(mixed.problem.as_ref().unwrap().code, "format");
    assert_eq!(
        documents::encode(&mixed.text, mixed.format),
        b"a\r\nb\r\nc\r\nd\r\n"
    );

    // "中文笔记" in GBK is not valid UTF-8.
    let gbk = [0xd6, 0xd0, 0xce, 0xc4, 0xb1, 0xca, 0xbc, 0xc7, b'\n'];
    assert!(documents::decode(&gbk).is_err());
    fs::write(run.path().join("旧.md"), gbk).unwrap();
    let legacy = documents::read_disk(&root, "旧.md", true).unwrap();
    assert!(legacy.writable);
    assert_eq!(legacy.text, "中文笔记\n");
    assert_eq!(legacy.problem.as_ref().unwrap().code, "format");
    assert_eq!(documents::decode_any(&gbk).unwrap().0, "中文笔记\n");

    // Binary content still refuses to open as text.
    fs::write(run.path().join("坏.md"), [0xff, 0x00, 0xfe, 0x01]).unwrap();
    assert!(documents::read_disk(&root, "坏.md", true).is_err());

    // A plain note carries no notice.
    fs::write(run.path().join("普通.md"), "正文\n").unwrap();
    assert!(documents::read_disk(&root, "普通.md", true).unwrap().problem.is_none());
}

#[test]
fn saving_twice_keeps_one_draft_record_and_confirms_cleanly() {
    let run = tempfile::tempdir().unwrap();
    let root_path = fs::canonicalize(run.path()).unwrap();
    let root = files::root_handle(&root_path).unwrap();
    let drafts = root_path.join("drafts");
    let mut docs = documents_at(drafts.clone());
    let id = Uuid::new_v4();
    let path = "新.md";
    let first = docs
        .save(
            &root,
            &root_path,
            snapshot(path, id, 1, "一", None, Format::default()),
            false,
        )
        .unwrap();
    assert_eq!(fs::read_to_string(root_path.join(path)).unwrap(), "一");

    // Simulate reopening a note that reached disk before its save was confirmed.
    drop(docs);
    let mut docs = documents_at(drafts.clone());
    let opened = docs.read(&root, path, true, Some(id)).unwrap();
    assert!(opened.problem.is_none(), "{:?}", opened.problem);
    assert!(!opened.recovered);
    assert_eq!(opened.text, "一");
    assert_eq!(opened.base_revision.as_deref(), Some(first.revision.as_str()));
    assert!(docs.drafts().unwrap().is_empty());

    let second = docs
        .save(
            &root,
            &root_path,
            snapshot(path, id, 2, "一二", opened.base_revision, Format::default()),
            false,
        )
        .unwrap();
    docs.confirm(&root, id, second.id).unwrap();
    assert_eq!(fs::read_to_string(root_path.join(path)).unwrap(), "一二");
    assert!(docs.drafts().unwrap().is_empty());

    // An outside edit turns the next save into a conflict, and the unsaved text survives as a draft.
    fs::write(root_path.join(path), "外部修改").unwrap();
    let conflict = docs.save(
        &root,
            &root_path,
            snapshot(path, id, 3, "一二三", Some(second.revision), Format::default()),
        false,
    );
    assert_eq!(conflict.unwrap_err().code, "conflict");
    assert_eq!(fs::read_to_string(root_path.join(path)).unwrap(), "外部修改");
    assert_eq!(docs.drafts().unwrap().len(), 1);
    assert!(fs::read_to_string(drafts.join(format!("{id}.json")))
        .unwrap()
        .contains("一二三"));
}

// The record and candidate a save leaves behind when it stops while writing the candidate.
#[cfg(unix)]
fn interrupted_save(
    root_path: &Path,
    drafts: &Path,
    path: &str,
    before: &str,
    text: &str,
    candidate: &[u8],
) -> (Uuid, PathBuf) {
    let (id, write) = (Uuid::new_v4(), Uuid::new_v4());
    let base = files::hash(before.as_bytes());
    fs::write(root_path.join(path), before).unwrap();
    fs::create_dir_all(drafts).unwrap();
    let record = serde_json::json!({
        "path": path, "draftId": id, "editSeq": 1, "baseRevision": base, "text": text,
        "format": { "bom": false, "lineEnding": "lf" },
        "pending": { "id": write, "seq": 1, "before": base, "after": files::hash(text.as_bytes()) },
    });
    fs::write(drafts.join(format!("{id}.json")), record.to_string()).unwrap();
    let leftover = root_path.join(files::hidden_name(write, "write"));
    fs::write(&leftover, candidate).unwrap();
    (id, leftover)
}

#[cfg(unix)]
#[test]
fn half_written_candidate_is_cleared_instead_of_reported_as_a_conflict() {
    let run = tempfile::tempdir().unwrap();
    let root_path = run.path().join("vault");
    let drafts = run.path().join("drafts");
    fs::create_dir(&root_path).unwrap();
    let root = files::root_handle(&root_path).unwrap();
    let text = "初稿，后来写长了";
    let mut docs = documents_at(drafts.clone());

    // Reopening the note offers the draft without a problem and removes the fragment.
    let (id, leftover) =
        interrupted_save(&root_path, &drafts, "一.md", "初稿", text, &text.as_bytes()[..9]);
    let doc = docs.read(&root, "一.md", true, Some(id)).unwrap();
    assert!(doc.recovered && doc.problem.is_none());
    assert_eq!(doc.text, text);
    assert!(!leftover.exists());
    assert_eq!(fs::read_to_string(root_path.join("一.md")).unwrap(), "初稿");
    // Not knowing for certain, it went to the history rather than nowhere.
    let history = History::new(run.path().join("history"));
    let filed = history.list("一.md").unwrap();
    assert_eq!(filed.len(), 1);
    assert_eq!(filed[0].kind, Kind::Displaced);
    assert_eq!(history.read("一.md", &filed[0].id).unwrap(), &text.as_bytes()[..9]);

    // Saving again without reopening works just as well.
    let (id, leftover) =
        interrupted_save(&root_path, &drafts, "二.md", "初稿", text, &text.as_bytes()[..9]);
    let base = Some(files::hash("初稿".as_bytes()));
    let commit = docs
        .save(&root, &root_path, snapshot("二.md", id, 1, text, base, Format::default()), false)
        .unwrap();
    docs.confirm(&root, id, commit.id).unwrap();
    assert_eq!(fs::read_to_string(root_path.join("二.md")).unwrap(), text);
    assert!(!leftover.exists());

    // A save that changes nothing cannot tell a fragment from a displaced file, so there an
    // unknown file is kept and reported.
    let (id, leftover) = interrupted_save(&root_path, &drafts, "三.md", "初稿", "初稿", "别人的内容".as_bytes());
    let doc = docs.read(&root, "三.md", true, Some(id)).unwrap();
    assert_eq!(doc.problem.unwrap().code, "conflict");
    assert_eq!(fs::read_to_string(leftover).unwrap(), "别人的内容");
}

#[cfg(unix)]
#[test]
fn r15_opening_a_draft_read_only_leaves_an_interrupted_swap_for_the_writer() {
    let run = tempfile::tempdir().unwrap();
    let root_path = run.path().join("vault");
    let drafts = run.path().join("drafts");
    fs::create_dir(&root_path).unwrap();
    let root = files::root_handle(&root_path).unwrap();
    let path = "笔记.md";
    let note = root_path.join(path);
    let (id, candidate) =
        interrupted_save(&root_path, &drafts, path, "旧稿", "新稿", "新稿".as_bytes());
    let aside = candidate.with_extension("write.swap");
    fs::rename(&note, &aside).unwrap();
    let record = drafts.join(format!("{id}.json"));
    let original_record = fs::read(&record).unwrap();
    let mut docs = documents_at(drafts);

    let document = docs.read(&root, path, false, Some(id)).unwrap();
    assert!(!document.writable && document.recovered);
    assert_eq!(document.text, "新稿");
    assert!(!note.exists());
    assert_eq!(fs::read_to_string(&aside).unwrap(), "旧稿");
    assert_eq!(fs::read_to_string(&candidate).unwrap(), "新稿");
    assert_eq!(fs::read(&record).unwrap(), original_record);

    let document = docs.read(&root, path, true, Some(id)).unwrap();
    assert!(document.recovered && document.problem.is_none());
    assert_eq!(document.text, "新稿");
    assert_eq!(fs::read_to_string(&note).unwrap(), "旧稿");
    assert!(!aside.exists());
    assert!(!candidate.exists());
}

#[test]
fn keeping_my_version_overwrites_the_disk_and_files_what_was_there() {
    let run = tempfile::tempdir().unwrap();
    let root_path = fs::canonicalize(run.path()).unwrap().join("vault");
    fs::create_dir(&root_path).unwrap();
    let root = files::root_handle(&root_path).unwrap();
    let path = "笔记.md";
    let on_disk = || fs::read_to_string(root_path.join(path)).unwrap();
    let hidden = || {
        fs::read_dir(&root_path)
            .unwrap()
            .filter(|entry| entry.as_ref().unwrap().file_name().to_string_lossy().starts_with('.'))
            .count()
    };
    fs::write(root_path.join(path), "初稿").unwrap();
    let mut docs = documents_at(run.path().join("drafts"));
    let history = History::new(run.path().join("history"));
    let doc = docs.read(&root, path, true, None).unwrap();
    let id = doc.draft_id;
    let edit = |seq, text: &str| snapshot(path, id, seq, text, doc.base_revision.clone(), doc.format);

    fs::write(root_path.join(path), "外部编辑").unwrap();
    assert_eq!(docs.save(&root, &root_path, edit(1, "我的版本"), false).unwrap_err().code, "conflict");
    assert_eq!(on_disk(), "外部编辑");
    let commit = docs.save(&root, &root_path, edit(1, "我的版本"), true).unwrap();
    docs.confirm(&root, id, commit.id).unwrap();
    assert_eq!(on_disk(), "我的版本");
    assert!(docs.drafts().unwrap().is_empty());
    assert_eq!(hidden(), 0);

    // Newest first: what the save wrote, then the version it displaced.
    let versions = history.list(path).unwrap();
    let kinds: Vec<Kind> = versions.iter().map(|version| version.kind).collect();
    assert_eq!(kinds, [Kind::Save, Kind::Displaced]);
    assert_eq!(history.read(path, &versions[1].id).unwrap(), "外部编辑".as_bytes());
    assert_eq!(history.read(path, &versions[0].id).unwrap(), "我的版本".as_bytes());
    assert!(history.read(path, "../../drafts").is_err());

    // The same edit, already saved, still wins over a later outside change.
    fs::write(root_path.join(path), "又一次外部编辑").unwrap();
    let commit = docs.save(&root, &root_path, edit(1, "我的版本"), true).unwrap();
    docs.confirm(&root, id, commit.id).unwrap();
    assert_eq!(on_disk(), "我的版本");
    assert_eq!(history.list(path).unwrap().len(), 3);

    // A note that was deleted outside is created again.
    fs::remove_file(root_path.join(path)).unwrap();
    assert_eq!(docs.save(&root, &root_path, edit(2, "还在"), false).unwrap_err().code, "conflict");
    let commit = docs.save(&root, &root_path, edit(2, "还在"), true).unwrap();
    docs.confirm(&root, id, commit.id).unwrap();
    assert_eq!(on_disk(), "还在");
    assert_eq!(hidden(), 0);
}

#[test]
fn first_save_of_a_legacy_note_keeps_its_original_bytes() {
    let run = tempfile::tempdir().unwrap();
    let root_path = fs::canonicalize(run.path()).unwrap().join("vault");
    fs::create_dir(&root_path).unwrap();
    let root = files::root_handle(&root_path).unwrap();
    let path = "舊筆記.md";
    // Big5 is not UTF-8, yet every byte pair of it also reads as GB18030, so it opens garbled.
    let (big5, _, _) = encoding_rs::BIG5.encode("繁體中文筆記\n");
    fs::write(root_path.join(path), &big5).unwrap();
    let mut docs = documents_at(run.path().join("drafts"));
    let history = History::new(run.path().join("history"));
    let doc = docs.read(&root, path, true, None).unwrap();
    assert_ne!(doc.text, "繁體中文筆記\n");
    assert_eq!(doc.problem.as_ref().unwrap().code, "format");

    let garbled = format!("{}自动保存", doc.text);
    let first = docs
        .save(&root, &root_path, snapshot(path, doc.draft_id, 1, &garbled, doc.base_revision, doc.format), false)
        .unwrap();
    docs.confirm(&root, doc.draft_id, first.id).unwrap();
    let original: Vec<_> = history
        .list(path)
        .unwrap()
        .into_iter()
        .filter(|version| version.kind == Kind::Original)
        .collect();
    assert_eq!(original.len(), 1);
    let bytes = history.read(path, &original[0].id).unwrap();
    assert_eq!(bytes, big5.as_ref());
    assert_eq!(documents::decode_as(&bytes, Some("big5")).unwrap(), "繁體中文筆記\n");
    assert!(documents::decode_as(&bytes, Some("no-such-encoding")).is_err());

    // Later saves replace UTF-8 and add nothing of that kind.
    let second = docs
        .save(
            &root,
            &root_path,
            snapshot(path, doc.draft_id, 2, "改写", Some(first.revision), doc.format),
            false,
        )
        .unwrap();
    docs.confirm(&root, doc.draft_id, second.id).unwrap();
    let kinds: Vec<Kind> = history.list(path).unwrap().iter().map(|version| version.kind).collect();
    assert_eq!(kinds.iter().filter(|kind| **kind == Kind::Original).count(), 1);
    assert_eq!(kinds.iter().filter(|kind| **kind == Kind::Save).count(), 1);
}

#[test]
fn trashed_note_keeps_its_name_and_returns_when_the_trash_refuses_it() {
    let run = tempfile::tempdir().unwrap();
    let path = fs::canonicalize(run.path()).unwrap();
    let vault = path.join("vault");
    let bin = path.join("trash");
    fs::create_dir_all(vault.join("随笔")).unwrap();
    fs::create_dir(&bin).unwrap();
    let root = files::root_handle(&vault).unwrap();
    let note = "随笔/想法.md";
    fs::write(vault.join(note), "正文").unwrap();
    let revision = files::hash("正文".as_bytes());
    let names = || {
        let mut names: Vec<String> = fs::read_dir(vault.join("随笔"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    };

    let stale = documents::trash_with(&root, &vault, note, "stale", |_| panic!("not reached"));
    assert_eq!(stale.unwrap_err().code, "conflict");

    // The trash is handed the note under its own name, and a refusal puts the note back.
    let refused = documents::trash_with(&root, &vault, note, &revision, |staged| {
        assert_eq!(staged.file_name().unwrap(), "想法.md");
        assert_eq!(fs::read_to_string(staged).unwrap(), "正文");
        Err(files::Error::new("trash", "系统废纸篓不可用"))
    });
    assert_eq!(refused.unwrap_err().code, "trash");
    assert_eq!(names(), ["想法.md"]);
    assert_eq!(fs::read_to_string(vault.join(note)).unwrap(), "正文");

    documents::trash_with(&root, &vault, note, &revision, |staged| {
        fs::rename(staged, bin.join(staged.file_name().unwrap())).map_err(Into::into)
    })
    .unwrap();
    assert!(names().is_empty());
    assert_eq!(fs::read_to_string(bin.join("想法.md")).unwrap(), "正文");
}

#[cfg(target_os = "macos")]
#[test]
fn saving_keeps_finder_tags_and_the_creation_date() {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let run = tempfile::tempdir().unwrap();
    let root_path = run.path().join("vault");
    fs::create_dir(&root_path).unwrap();
    let root = files::root_handle(&root_path).unwrap();
    let file = root_path.join("带标签.md");
    fs::write(&file, "初稿").unwrap();
    let c_path = CString::new(file.as_os_str().as_bytes()).unwrap();
    let name = CString::new("com.apple.metadata:_kMDItemUserTags").unwrap();
    let tags = b"bplist00\xa1\x01Ured\n6";
    let set = unsafe {
        libc::setxattr(c_path.as_ptr(), name.as_ptr(), tags.as_ptr().cast(), tags.len(), 0, 0)
    };
    assert_eq!(set, 0);
    let created = fs::metadata(&file).unwrap().created().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(30));

    let mut docs = documents_at(run.path().join("drafts"));
    let doc = docs.read(&root, "带标签.md", true, None).unwrap();
    let commit = docs
        .save(
            &root,
            &root_path,
            snapshot("带标签.md", doc.draft_id, 1, "改过的正文", doc.base_revision, doc.format),
            false,
        )
        .unwrap();
    docs.confirm(&root, doc.draft_id, commit.id).unwrap();

    assert_eq!(fs::read_to_string(&file).unwrap(), "改过的正文");
    let mut kept = [0u8; 64];
    let size = unsafe {
        libc::getxattr(c_path.as_ptr(), name.as_ptr(), kept.as_mut_ptr().cast(), kept.len(), 0, 0)
    };
    assert_eq!(&kept[..size.max(0) as usize], tags);
    assert_eq!(fs::metadata(&file).unwrap().created().unwrap(), created);
}

#[test]
fn history_is_trimmed_and_follows_renamed_notes() {
    let run = tempfile::tempdir().unwrap();
    let history = History::new(run.path().join("history"));
    let folder = |path: &str| run.path().join("history").join(&files::hash(path.as_bytes())[..32]);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    let day = 24 * 60 * 60 * 1000;

    // The first save is always kept; one within five minutes of it is not.
    history.record_save("记/甲.md", b"one").unwrap();
    history.record_save("记/甲.md", b"two").unwrap();
    let fresh = history.list("记/甲.md").unwrap();
    assert_eq!(fresh.len(), 1);
    fs::remove_file(folder("记/甲.md").join(&fresh[0].id)).unwrap();

    // 70 versions spread over 70 days, plus the original-encoding copy.
    for age in 1..=70u64 {
        // Half a day off the boundaries, so the clock moving on cannot change the outcome.
        let name = format!("{:013}-save", now - age * day + day / 2);
        fs::write(folder("记/甲.md").join(name), b"old").unwrap();
    }
    fs::write(folder("记/甲.md").join(format!("{:013}-original", now - 400 * day)), b"gbk").unwrap();
    history.record_save("记/甲.md", b"three").unwrap();
    let kept = history.list("记/甲.md").unwrap();
    let saves: Vec<_> = kept.iter().filter(|version| version.kind == Kind::Save).collect();
    // The 20 newest stay whatever their age, then only what is younger than 30 days.
    assert_eq!(saves.len(), 31);
    assert!(saves.iter().all(|version| now.saturating_sub(version.time) <= 30 * day));
    assert_eq!(kept.iter().filter(|version| version.kind == Kind::Original).count(), 1);
    assert!(kept.windows(2).all(|pair| pair[0].time >= pair[1].time));

    history.relocate("记/甲.md", "记/乙.md").unwrap();
    assert!(history.list("记/甲.md").unwrap().is_empty());
    assert_eq!(history.list("记/乙.md").unwrap().len(), kept.len());
    history.relocate_folder("记", "归档/记").unwrap();
    assert_eq!(history.list("归档/记/乙.md").unwrap().len(), kept.len());
    assert!(history.list("记/乙.md").unwrap().is_empty());
}

#[test]
fn damaged_settings_and_preferences_fall_back_and_are_set_aside() {
    let run = tempfile::tempdir().unwrap();
    let data = run.path().join("data");
    let root_path = fs::canonicalize(run.path()).unwrap().join("vault");
    fs::create_dir_all(&root_path).unwrap();
    let id = Uuid::new_v4();
    let metadata = data.join("libraries").join(id.to_string());
    fs::create_dir_all(&metadata).unwrap();
    fs::write(metadata.join("preferences.json"), "{ not json").unwrap();
    let root = files::root_handle(&root_path).unwrap();
    let identity = files::directory_identity(&root, &root_path).unwrap();
    let (vault, _rx) = crate::library::Vault::new(
        root_path.clone(), root, identity.clone(), id, &data, &run.path().join("cache"),
    )
    .unwrap();
    assert!(vault.info().preferences.recent.is_empty());
    assert!(metadata.join("preferences.json.corrupt").is_file());
    vault.note_location();

    // The list of libraries is rebuilt from what each library noted about itself.
    let settings = crate::library::Settings::path(&data);
    fs::write(&settings, "\0garbage").unwrap();
    let loaded = crate::library::Settings::load(&data).unwrap();
    assert!(data.join("libraries.json.corrupt").is_file());
    assert_eq!(loaded.locations.len(), 1);
    assert_eq!((loaded.locations[0].id, &loaded.locations[0].identity), (id, &identity));
    assert_eq!(loaded.locations[0].path, root_path);
    assert_eq!(loaded.active, None);
    let reopened = crate::library::Settings::load(&data).unwrap();
    assert!(reopened.locations == loaded.locations);
}

#[test]
fn automatic_backups_rotate_and_restore_into_a_new_folder() {
    let run = tempfile::tempdir().unwrap();
    let base = fs::canonicalize(run.path()).unwrap();
    let root_path = base.join("库");
    let out = base.join("备份");
    fs::create_dir_all(root_path.join("空的/更空")).unwrap();
    fs::create_dir_all(root_path.join("随笔")).unwrap();
    fs::create_dir(&out).unwrap();
    fs::write(root_path.join("随笔/一.md"), "第一篇").unwrap();
    fs::write(root_path.join("附件.bin"), vec![3u8; 70_000]).unwrap();
    let root = files::root_handle(&root_path).unwrap();
    let identity = files::directory_identity(&root, &root_path).unwrap();
    let (vault, _rx) = crate::library::Vault::new(
        root_path.clone(), root, identity, Uuid::new_v4(), &base.join("data"), &base.join("cache"),
    )
    .unwrap();
    // Neither a hand-made backup nor another library's backup is touched by the rotation.
    let manual = out.join("库-backup-20260101.zip");
    let foreign = out.join("库-backup-20260101-120000-00000000.zip");
    fs::write(&manual, "mine").unwrap();
    fs::write(&foreign, "other library").unwrap();

    let mut written = Vec::new();
    for _ in 0..4 {
        let result = crate::backup::backup_to(&vault, &out, "20261128", 2).unwrap();
        assert_eq!(result.files, 3);
        written.push(PathBuf::from(result.path));
    }
    // A name freed by the rotation may be used again, so the folder is counted, not the list.
    assert_eq!(fs::read_dir(&out).unwrap().count(), 2 + 2);
    assert!(written[2].exists() && written[3].exists() && manual.exists() && foreign.exists());
    assert!(crate::backup::backup_to(&vault, &root_path.join("随笔"), "20261128", 2).is_err());

    // Restoring twice makes two folders and leaves the first one alone.
    let first = crate::backup::restore_zip(&written[3]).unwrap();
    let second = crate::backup::restore_zip(&written[3]).unwrap();
    assert_ne!(first.path, second.path);
    let restored = PathBuf::from(&first.path);
    assert_eq!(restored.parent().unwrap(), out);
    assert_eq!(first.files, 2);
    assert_eq!(fs::read_to_string(restored.join("随笔/一.md")).unwrap(), "第一篇");
    assert_eq!(fs::read(restored.join("附件.bin")).unwrap().len(), 70_000);
    assert!(restored.join("空的/更空").is_dir());
    assert!(!restored.join(".nolora-meta").exists());

    // An archive naming a path outside its folder is refused before anything is created.
    let mut bytes = fs::read(&written[3]).unwrap();
    let (name, escape) = ("随笔/一.md".as_bytes(), b"../../abcd.md");
    assert_eq!(name.len(), escape.len());
    let at = bytes.windows(name.len()).rposition(|window| window == name).unwrap();
    bytes[at..at + name.len()].copy_from_slice(escape);
    let hostile = out.join("hostile.zip");
    fs::write(&hostile, bytes).unwrap();
    assert_eq!(crate::backup::restore_zip(&hostile).unwrap_err().code, "path");
    assert!(!out.join("hostile").exists() && !base.join("escape").exists());
    fs::write(out.join("junk.zip"), "not a zip").unwrap();
    assert_eq!(crate::backup::restore_zip(&out.join("junk.zip")).unwrap_err().code, "format");
}

#[test]
fn r16_automatic_backup_keeps_the_previous_archive_when_a_note_cannot_be_read() {
    // Root can still read files with no permissions.
    #[cfg(unix)]
    if unsafe { libc::geteuid() } == 0 {
        return;
    }

    let run = tempfile::tempdir().unwrap();
    let vault = pbt::vault_at(run.path());
    let out = run.path().join("backups");
    fs::create_dir(&out).unwrap();
    let note = vault.root_path.join("笔记.md");
    fs::write(&note, "可恢复的原稿").unwrap();
    let first = crate::backup::backup_to(&vault, &out, "20261201", 1).unwrap();
    let original = fs::read(&first.path).unwrap();

    #[cfg(unix)]
    let permissions = {
        use std::os::unix::fs::PermissionsExt;
        let permissions = fs::metadata(&note).unwrap().permissions();
        fs::set_permissions(&note, fs::Permissions::from_mode(0o000)).unwrap();
        permissions
    };
    #[cfg(windows)]
    let exclusive = {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new().read(true).share_mode(0).open(&note).unwrap()
    };
    assert!(fs::File::open(&note).is_err());

    let automatic = crate::backup::backup_to(&vault, &out, "20261202", 1);
    let manual = out.join("manual.zip");
    let manual_result = crate::backup::write_zip_backup(&vault, &manual);
    #[cfg(unix)]
    fs::set_permissions(&note, permissions).unwrap();
    #[cfg(windows)]
    drop(exclusive);

    assert!(automatic.is_err(), "{automatic:?}");
    assert_eq!(fs::read(&first.path).unwrap(), original);
    assert_eq!(manual_result.unwrap().skipped_paths, ["笔记.md"]);
    assert_eq!(fs::read_dir(&out).unwrap().count(), 2);

    let next = crate::backup::backup_to(&vault, &out, "20261203", 1).unwrap();
    assert!(Path::new(&next.path).is_file() && manual.is_file());
    assert!(!Path::new(&first.path).exists());
}

#[test]
fn inline_tags_come_from_prose_only() {
    let text = "---\ntags: [生活]\n---\n# 标题 #标题里\n\n#行首 正文 #工作/周报 和 #a_b-c，还有 #2024 与 #2024计划。\n\
        不算：a#b、\\#转义、`#代码`、[#链接字](x.md)、[[#小节]]、<https://x.dev/#frag>。\n\n\
        ```\n#围栏\n```\n\n    #缩进代码\n\n- #列表项\n\n| #表格 | b |\n|---|---|\n| c | d |\n\n<div>#块级HTML</div>\n";
    let parsed = markdown::parse_structure(text);
    assert_eq!(
        parsed.tags,
        ["2024计划", "a_b-c", "列表项", "工作/周报", "标题里", "生活", "行首", "表格"]
    );
    assert_eq!(parsed.title, "标题 #标题里");
    assert!(markdown::parse_structure("# 只是标题\n\n正文 # 不是标签").tags.is_empty());
}

#[test]
fn replacement_directory_does_not_inherit_the_registered_identity() {
    let run = tempfile::tempdir().unwrap();
    let path = fs::canonicalize(run.path()).unwrap().join("vault");
    fs::create_dir(&path).unwrap();
    let identity = files::directory_identity(&files::root_handle(&path).unwrap(), &path).unwrap();
    let location = crate::library::Location { id: Uuid::new_v4(), identity, path: path.clone() };
    let moved = run.path().join("old-vault");
    fs::rename(&path, &moved).unwrap();
    fs::create_dir(&path).unwrap();
    let old_identity = files::directory_identity(&files::root_handle(&moved).unwrap(), &moved).unwrap();
    let new_identity = files::directory_identity(&files::root_handle(&path).unwrap(), &path).unwrap();
    assert!(location.matches(&moved, &old_identity));
    assert!(!location.matches(&path, &new_identity));
}

#[test]
fn repeated_quarantine_preserves_both_bad_records() {
    let run = tempfile::tempdir().unwrap();
    let path = run.path().join("preferences.json");
    for bytes in [b"{ bad one", b"{ bad two"] {
        fs::write(&path, bytes).unwrap();
        files::read_json_or_default::<crate::library::Preferences>(&path).unwrap();
        assert!(!path.exists());
    }
    let mut saved: Vec<_> = fs::read_dir(run.path()).unwrap().map(|entry| {
        let entry = entry.unwrap();
        assert_eq!(entry.path().extension().unwrap(), "corrupt");
        fs::read(entry.path()).unwrap()
    }).collect();
    saved.sort();
    assert_eq!(saved, [b"{ bad one", b"{ bad two"]);
}

#[test]
fn readonly_vault_leaves_invalid_preferences_in_place() {
    let run = tempfile::tempdir().unwrap();
    let owner = pbt::vault_at(run.path());
    let data = run.path().join("data");
    let metadata = data.join("libraries").join(owner.id.to_string());
    fs::create_dir_all(&metadata).unwrap();
    fs::write(metadata.join("preferences.json"), b"{ incomplete").unwrap();
    let (reader, _) = crate::library::Vault::new(
        owner.root_path.clone(), files::root_handle(&owner.root_path).unwrap(), owner.identity.clone(),
        owner.id, &data, &run.path().join("cache"),
    ).unwrap();
    assert!(!reader.writable() && reader.info().preferences.last_path.is_none());
    assert_eq!(fs::read(metadata.join("preferences.json")).unwrap(), b"{ incomplete");
    assert!(!metadata.join("preferences.json.corrupt").exists());
}

#[test]
fn relocation_replays_metadata_after_preferences_write_failure() {
    let run = tempfile::tempdir().unwrap();
    let vault = pbt::vault_at(run.path());
    let (from, to) = ("old.md", "new.md");
    fs::write(vault.root_path.join(from), b"note").unwrap();
    let mut opened = documents::read_disk(&vault.root, from, true).unwrap();
    vault.remember(&opened).unwrap();
    vault.history.record(from, Kind::Save, b"prior").unwrap();
    vault.prepare_relocation(from, to, Some(opened.draft_id), None).unwrap();
    documents::rename(&vault.root, &vault.root_path, from, to, &opened.base_revision.take().unwrap()).unwrap();
    let prefs = run.path().join("data/libraries").join(vault.id.to_string()).join("preferences.json");
    fs::rename(&prefs, prefs.with_extension("saved")).unwrap();
    fs::create_dir(&prefs).unwrap();
    assert!(vault.finish_relocation().is_err());
    assert_eq!(vault.info().preferences.last_path.as_deref(), Some(from));
    assert_eq!(fs::read(vault.root_path.join(to)).unwrap(), b"note");
    fs::remove_dir(&prefs).unwrap();
    fs::rename(prefs.with_extension("saved"), &prefs).unwrap();
    vault.retire();
    let (reopened, _) = crate::library::Vault::new(
        vault.root_path.clone(), files::root_handle(&vault.root_path).unwrap(), vault.identity.clone(),
        vault.id, &run.path().join("data"), &run.path().join("cache"),
    ).unwrap();
    reopened.finish_relocation().unwrap();
    reopened.finish_relocation().unwrap();
    assert_eq!(reopened.info().preferences.last_path.as_deref(), Some(to));
    assert!(reopened.history.list(from).unwrap().is_empty());
    let versions = reopened.history.list(to).unwrap();
    assert_eq!(versions.len(), 1);
    assert_eq!(reopened.history.read(to, &versions[0].id).unwrap(), b"prior");
}

#[test]
fn relocating_history_preserves_both_versions_when_ids_collide() {
    let run = tempfile::tempdir().unwrap();
    let history = History::new(run.path().to_owned());
    let id = "1780000000000-save";
    for (path, bytes) in [("old.md", b"old version"), ("new.md", b"new version")] {
        let folder = run.path().join(&files::hash(path.as_bytes())[..32]);
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("path"), path).unwrap();
        fs::write(folder.join(id), bytes).unwrap();
    }
    history.relocate("old.md", "new.md").unwrap();
    assert_eq!(history.read("new.md", id).unwrap(), b"new version");
    let versions = history.list("new.md").unwrap();
    assert_eq!(versions.len(), 2);
    assert_eq!(history.read("new.md", &versions[0].id).unwrap(), b"old version");
}
