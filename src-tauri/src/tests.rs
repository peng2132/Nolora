use crate::{
    documents::{self, Documents, Format, LineEnding, Snapshot},
    files, markdown,
};
use std::{fs, path::Path};
use uuid::Uuid;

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
    let root_path = run.path();
    fs::create_dir_all(root_path.join("记录/周记")).unwrap();
    fs::create_dir(root_path.join("记录归档")).unwrap();
    let note = "记录/周记/第一周.md";
    let sibling = "记录归档/旧笔记.md";
    fs::write(root_path.join(note), "原稿").unwrap();
    fs::write(root_path.join("记录/周记/附件.txt"), "附件").unwrap();
    let root = files::root_handle(root_path).unwrap();
    let mut docs = Documents::new(root_path.join(".drafts"));
    let saved = docs.read(&root, note, true, None).unwrap();
    docs.checkpoint(&root, snapshot(note, saved.draft_id, 1, "编辑", saved.base_revision, saved.format)).unwrap();
    assert_eq!(docs.require_no_draft_in_folder("记录").unwrap_err().code, "draft");
    assert!(docs.require_no_draft_in_folder("记录归档").is_ok());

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
    };
    preferences.relocate_folder("记录", Some("整理"));
    assert_eq!(preferences.favorites, [moved, sibling]);
    assert_eq!(preferences.recent, [moved]);
    assert_eq!(preferences.last_path.as_deref(), Some(moved));
    assert_eq!(preferences.draft_id, None);
    preferences.relocate_folder("整理", None);
    assert_eq!(preferences.favorites, [sibling]);
    assert!(preferences.recent.is_empty());
    assert_eq!(preferences.last_path, None);
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "moves a disposable test directory to the macOS Trash"]
fn folder_moves_to_macos_trash() {
    let run = tempfile::tempdir().unwrap();
    let path = run.path();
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
    let root_path = run.path().join("vault");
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
    let mut docs = Documents::new(drafts_path.clone());
    let tenth = snapshot(path, id, 10, "# 周记\n第十版", base.clone(), format);
    let first_commit = docs.save(&root, &root_path, tenth.clone()).unwrap();
    assert_eq!(
        fs::read_to_string(root_path.join(path)).unwrap(),
        "# 周记\r\n第十版"
    );
    let eleventh = snapshot(path, id, 11, "# 周记\n第十一版", base.clone(), format);
    docs.checkpoint(&root, eleventh.clone()).unwrap();
    let retry = docs.save(&root, &root_path, tenth).unwrap();
    assert_eq!(retry.id, first_commit.id);
    drop(docs);
    let mut recovered = Documents::new(drafts_path.clone());
    let doc = recovered.read(&root, path, true, Some(id)).unwrap();
    assert_eq!(doc.text, eleventh.text);
    assert!(doc.recovered);
    assert!(doc.problem.is_none());
    assert_eq!(
        doc.base_revision.as_deref(),
        Some(first_commit.revision.as_str())
    );

    drop(recovered);
    let mut recovered = Documents::new(drafts_path);
    let doc = recovered.read(&root, path, true, Some(id)).unwrap();
    assert_eq!(doc.text, eleventh.text);
    // A checkpoint and commit can still carry the client-side pre-confirmation revision.
    let commit = recovered.save(&root, &root_path, eleventh).unwrap();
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
    let mut docs = Documents::new(run.path().join("drafts"));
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
        docs.save(&root, &root_path, working.clone())
            .unwrap_err()
            .code,
        "conflict"
    );
    assert_eq!(
        fs::read_to_string(root_path.join(path)).unwrap(),
        "外部编辑"
    );
    assert_eq!(docs.require_no_draft(path).unwrap_err().code, "draft");
    assert!(docs.require_no_draft("另一篇笔记.md").is_ok());
    drop(docs);
    let recovered = Documents::new(run.path().join("drafts"))
        .read(&root, path, true, Some(working.draft_id))
        .unwrap();
    assert_eq!(recovered.text, "本地编辑");
    assert!(recovered.problem.is_some());
}

#[test]
fn exclusive_create_and_rename_do_not_overwrite_names() {
    let run = tempfile::tempdir().unwrap();
    let root = files::root_handle(run.path()).unwrap();
    fs::write(run.path().join("同名.md"), "保留").unwrap();
    let mut docs = Documents::new(run.path().join("drafts"));
    let new = snapshot(
        "同名.md",
        Uuid::new_v4(),
        1,
        "新文件",
        None,
        Format::default(),
    );
    assert!(docs.save(&root, run.path(), new).is_err());
    fs::write(run.path().join("笔记.md"), "内容").unwrap();
    assert!(documents::rename(
        &root,
        run.path(),
        "笔记.md",
        "同名.md",
        &files::hash("内容".as_bytes())
    )
    .is_err());
    assert_eq!(
        fs::read_to_string(run.path().join("同名.md")).unwrap(),
        "保留"
    );
    assert_eq!(
        fs::read_to_string(run.path().join("笔记.md")).unwrap(),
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
