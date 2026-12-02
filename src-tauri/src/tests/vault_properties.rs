use super::{documents_at, snapshot};
use crate::{backup, documents, files, history, library, markdown};
use proptest::prelude::*;
use serde::{ser::SerializeSeq, Serialize, Serializer};
use std::{fs, path::Path};
use uuid::Uuid;

use super::pbt::{self, vault_at};

struct FailingJson<'a>(&'a str);

impl Serialize for FailingJson<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut sequence = serializer.serialize_seq(Some(2))?;
        sequence.serialize_element(self.0)?;
        Err(serde::ser::Error::custom(
            "injected failure after the first element",
        ))
    }
}

proptest! {
    #![proptest_config(pbt::config(24))]

    #[test]
    fn r01_bom_line_endings_and_final_newline_round_trip(
        lines in prop::collection::vec("[a-z 中é📝\t]{0,20}", 2..20),
        bom in any::<bool>(),
        crlf in any::<bool>(),
        final_newline in any::<bool>(),
    ) {
        let mut normalized = lines.join("\n");
        if final_newline { normalized.push('\n'); }
        let mut raw = if crlf { normalized.replace('\n', "\r\n") } else { normalized.clone() };
        if bom { raw.insert(0, '\u{feff}'); }
        let (text, format) = documents::decode(raw.as_bytes()).unwrap();
        prop_assert_eq!(&text, &normalized);
        prop_assert_eq!(format.bom, bom);
        prop_assert_eq!(format.line_ending, if crlf { documents::LineEnding::Crlf } else { documents::LineEnding::Lf });
        prop_assert_eq!(documents::encode(&text, format), raw.as_bytes());
    }

    #[test]
    fn r02_out_of_order_drafts_and_save_acknowledgements_preserve_the_newest_edit(
        content in pbt::text(),
        sequences in prop::collection::vec(1u64..100, 2..14),
        confirm_before_restart in any::<bool>(),
        repeat in prop_oneof![9 => Just(1), 1 => Just(300)],
    ) {
        let run = tempfile::tempdir().unwrap();
        let vault = vault_at(run.path());
        let path = "周记.md";
        let file = vault.root_path.join(path);
        fs::write(&file, "\u{feff}# 周记\r\n初稿").unwrap();
        let drafts = run.path().join("drafts");
        let mut docs = documents_at(drafts.clone());
        let opened = docs.read(&vault.root, path, true, None).unwrap();
        let edit = |sequence| snapshot(path, opened.draft_id, sequence,
            &format!("# 第{sequence}版\n{}", content.repeat(repeat)), opened.base_revision.clone(), opened.format);
        let first = edit(1);
        let commit = docs.save(&vault.root, &vault.root_path, first.clone(), false).unwrap();
        for sequence in sequences.iter().copied() {
            docs.checkpoint(&vault.root, edit(sequence + 1)).unwrap();
        }
        let expected = edit(sequences.into_iter().max().unwrap() + 1);
        let retry = docs.save(&vault.root, &vault.root_path, first, false).unwrap();
        prop_assert_eq!(retry.id, commit.id);
        if confirm_before_restart {
            docs.confirm(&vault.root, opened.draft_id, commit.id).unwrap();
        }
        drop(docs);

        let mut reopened = documents_at(drafts);
        let recovered = reopened.read(&vault.root, path, true, Some(opened.draft_id)).unwrap();
        prop_assert!(recovered.recovered && recovered.problem.is_none());
        prop_assert_eq!(recovered.edit_seq, expected.edit_seq);
        prop_assert_eq!(&recovered.text, &expected.text);
        prop_assert_eq!(recovered.base_revision.as_deref(), Some(commit.revision.as_str()));
        prop_assert_eq!(recovered.format.bom, opened.format.bom);
        prop_assert_eq!(recovered.format.line_ending, opened.format.line_ending);

        let saved = reopened.save(&vault.root, &vault.root_path, expected.clone(), false).unwrap();
        reopened.confirm(&vault.root, opened.draft_id, saved.id).unwrap();
        prop_assert!(reopened.drafts().unwrap().is_empty());
        let expected_bytes = format!("\u{feff}{}", expected.text.replace('\n', "\r\n"));
        prop_assert_eq!(fs::read(file).unwrap(), expected_bytes.as_bytes());
    }

    #[test]
    fn r03_conflicts_keep_disk_and_draft_versions_until_an_explicit_overwrite(
        local in pbt::text(),
        outside in pbt::text(),
        external_delete in any::<bool>(),
    ) {
        let run = tempfile::tempdir().unwrap();
        let vault = vault_at(run.path());
        let path = "笔记.md";
        let file = vault.root_path.join(path);
        fs::write(&file, "first").unwrap();
        let drafts = run.path().join("drafts");
        let mut docs = documents_at(drafts.clone());
        let opened = docs.read(&vault.root, path, true, None).unwrap();
        let local = format!("local:{local}");
        let outside = format!("outside:{outside}");
        if external_delete { fs::remove_file(&file).unwrap(); } else { fs::write(&file, &outside).unwrap(); }
        let edit = snapshot(path, opened.draft_id, 1, &local, opened.base_revision, opened.format);
        prop_assert_eq!(docs.save(&vault.root, &vault.root_path, edit.clone(), false).unwrap_err().code, "conflict");
        if external_delete { prop_assert!(!file.exists()); }
        else { prop_assert_eq!(fs::read(&file).unwrap(), outside.as_bytes()); }
        drop(docs);
        let mut docs = documents_at(drafts);
        let recovered = docs.read(&vault.root, path, true, Some(opened.draft_id)).unwrap();
        prop_assert_eq!(&recovered.text, &local);
        prop_assert_eq!(recovered.problem.unwrap().code, "conflict");
        let saved = docs.save(&vault.root, &vault.root_path, edit, true).unwrap();
        docs.confirm(&vault.root, opened.draft_id, saved.id).unwrap();
        prop_assert!(docs.drafts().unwrap().is_empty());
        prop_assert_eq!(fs::read(file).unwrap(), local.as_bytes());
        let history = history::History::new(run.path().join("history"));
        let displaced: Vec<_> = history.list(path).unwrap().into_iter()
            .filter(|version| version.kind == history::Kind::Displaced).collect();
        if external_delete { prop_assert!(displaced.is_empty()); }
        else {
            prop_assert_eq!(displaced.len(), 1);
            prop_assert_eq!(history.read(path, &displaced[0].id).unwrap(), outside.as_bytes());
        }
    }

    #[cfg(unix)]
    #[test]
    fn r04_partial_save_fragments_never_replace_the_vault_or_erase_recovered_text(
        edited in pbt::text(),
        bytes in prop::collection::vec(any::<u8>(), 1..80),
    ) {
        let run = tempfile::tempdir().unwrap();
        let vault = vault_at(run.path());
        let dir = run.path().join("drafts");
        let path = "断电.md";
        let text = format!("新版本：{edited}");
        let mut fragment = b"piece:".to_vec();
        fragment.extend(bytes);
        let (id, leftover) = super::interrupted_save(&vault.root_path, &dir, path, "initial", &text, &fragment);
        let mut docs = documents_at(dir);
        let restored = docs.read(&vault.root, path, true, Some(id)).unwrap();
        prop_assert!(restored.recovered && restored.problem.is_none());
        prop_assert_eq!(restored.text, text);
        prop_assert!(!leftover.exists());
        prop_assert_eq!(fs::read(vault.root_path.join(path)).unwrap(), b"initial");
        let history = history::History::new(run.path().join("history"));
        let saved = history.list(path).unwrap();
        prop_assert_eq!(saved.len(), 1);
        prop_assert_eq!(history.read(path, &saved[0].id).unwrap(), fragment);
    }

    #[test]
    fn r05_serialization_failure_leaves_the_previous_json_and_removes_the_partial_file(
        content in pbt::text(),
        repetitions in prop_oneof![Just(1), Just(100), 300usize..900],
    ) {
        let run = tempfile::tempdir().unwrap();
        let path = run.path().join("draft.json");
        let saved = serde_json::json!({"sequence": 1, "text": content.repeat(repetitions), "bom": true, "lineEnding": "crlf"});
        let expected = serde_json::to_vec(&saved).unwrap();
        files::atomic_json(&path, &saved).unwrap();
        prop_assert_eq!(fs::read(&path).unwrap(), &expected[..]);
        let failed = "未完成 📝\t\\\"\n".repeat(repetitions);
        prop_assert!(files::atomic_json(&path, &FailingJson(&failed)).is_err());
        prop_assert_eq!(fs::read(&path).unwrap(), &expected[..]);
        let entries: Vec<_> = fs::read_dir(run.path()).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        prop_assert_eq!(entries, ["draft.json"]);
        let next = serde_json::json!({"sequence": 2, "text": failed});
        files::atomic_json(&path, &next).unwrap();
        prop_assert_eq!(files::read_json::<serde_json::Value>(&path).unwrap(), Some(next));
    }

    #[test]
    fn r06_first_legacy_save_preserves_the_original_encoded_bytes(
        suffix in "[0-9a-z]{0,30}",
        crlf in any::<bool>(),
    ) {
        let run = tempfile::tempdir().unwrap();
        let vault = vault_at(run.path());
        let separator = if crlf { "\r\n" } else { "\n" };
        let source = format!("# 中文笔记{separator}银杏 {suffix}");
        let (raw, _, invalid) = encoding_rs::GBK.encode(&source);
        prop_assert!(!invalid);
        let path = "旧.md";
        let file = vault.root_path.join(path);
        fs::write(&file, &raw).unwrap();
        let mut docs = documents_at(run.path().join("drafts"));
        let opened = docs.read(&vault.root, path, true, None).unwrap();
        prop_assert!(opened.writable);
        prop_assert_eq!(&opened.text, &source.replace("\r\n", "\n"));
        let text = opened.text + " 📝";
        let edit = snapshot(path, opened.draft_id, 1, &text, opened.base_revision, opened.format);
        let commit = docs.save(&vault.root, &vault.root_path, edit, false).unwrap();
        docs.confirm(&vault.root, opened.draft_id, commit.id).unwrap();
        prop_assert_eq!(documents::decode(&fs::read(file).unwrap()).unwrap().0, text);
        let history = history::History::new(run.path().join("history"));
        let original = history.list(path).unwrap().into_iter().find(|version| version.kind == history::Kind::Original).unwrap();
        prop_assert_eq!(history.read(path, &original.id).unwrap(), &raw[..]);
    }

    #[test]
    fn r07_folder_moves_and_order_keep_path_boundaries_file_bytes_and_preferences(
        name in prop::sample::select(vec!["记录", "2026.11", "café", "週 報"]),
        data in prop::collection::vec(any::<u8>(), 0..400),
        order in any::<bool>(),
    ) {
        let run = tempfile::tempdir().unwrap();
        let vault = vault_at(run.path());
        let root = &vault.root_path;
        let old_note = format!("{name}/子/笔记.md");
        let similar_prefix = format!("{name}-other/子/旁支.md");
        let collision = format!("归档/{name}");
        let moved = format!("归档/季度/{name}");
        let new_note = format!("{moved}/子/笔记.md");
        for folder in [format!("{name}/子"), format!("{name}-other/子"), "归档/季度".into(), collision.clone()] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        fs::write(root.join(&old_note), b"note").unwrap();
        fs::write(root.join(&similar_prefix), b"sibling").unwrap();
        fs::write(root.join(format!("{name}/子/附件.bin")), &data).unwrap();
        fs::write(root.join(format!("{collision}/保留.md")), b"keep").unwrap();
        prop_assert_eq!(vault.move_folder(name, &format!("{name}/子/{name}")).unwrap_err().message_key, "error.folderMoveTarget");
        prop_assert_eq!(vault.move_folder(name, &collision).unwrap_err().code, "exists");
        prop_assert_eq!(fs::read(root.join(format!("{collision}/保留.md"))).unwrap(), b"keep");
        prop_assert_eq!(vault.move_folder(name, &moved).unwrap(), 1);
        prop_assert_eq!(fs::read(root.join(&new_note)).unwrap(), b"note");
        prop_assert_eq!(fs::read(root.join(format!("{moved}/子/附件.bin"))).unwrap(), &data[..]);
        prop_assert_eq!(fs::read(root.join(&similar_prefix)).unwrap(), b"sibling");
        prop_assert!(!root.join(name).exists());

        let mut prefs = library::Preferences { favorites: vec![old_note.clone(), similar_prefix.clone()],
            recent: vec![old_note.clone()], last_path: Some(old_note), draft_id: Some(Uuid::new_v4()),
            folder_order: vec![name.to_owned(), format!("{name}/子"), collision.clone(), "归档/季度".into()],
        };
        let order_in_other_parent = if order { vec![collision, "归档/季度".into()] } else { vec!["归档/季度".into(), collision] };
        prefs.order_folders("归档", order_in_other_parent.clone());
        prefs.relocate_folder(name, Some(&moved));
        prop_assert_eq!(&prefs.favorites, &[new_note.clone(), similar_prefix.clone()]);
        prop_assert_eq!(prefs.last_path.as_deref(), Some(new_note.as_str()));
        prop_assert!(prefs.draft_id.is_none());
        prop_assert_eq!(prefs.folder_order[..2].to_vec(), [moved.clone(), format!("{moved}/子")]);
        prop_assert_eq!(&prefs.folder_order[2..], &order_in_other_parent[..]);
        prefs.relocate_folder(&moved, None);
        prop_assert_eq!(&prefs.favorites, &[similar_prefix]);
        prop_assert_eq!(prefs.folder_order, order_in_other_parent);
        prop_assert!(prefs.last_path.is_none() && prefs.recent.is_empty());
    }

    #[test]
    fn r08_orphan_cleanup_rechecks_old_candidates_and_protects_damaged_draft_references(
        name in prop::sample::select(vec![("折扣% 图", "折扣%25%20图"), ("café", "caf%C3%A9"), ("old name", "old%20name")]),
        i in 0u32..120,
        quarantine in any::<bool>(),
    ) {
        let run = tempfile::tempdir().unwrap();
        let vault = vault_at(run.path());
        let root = &vault.root_path;
        let file = format!("assets/{}-{i}.png", name.0);
        let image = b"\x89PNG\r\n\x1a\n";
        fs::create_dir(root.join("assets")).unwrap();
        fs::write(root.join(&file), image).unwrap();
        fs::write(root.join("assets/unrelated.png"), image).unwrap();
        fs::write(root.join("assets/disk-used.png"), image).unwrap();
        fs::write(root.join("笔记.md"), b"Existing").unwrap();
        let (legacy, _, _) = encoding_rs::GBK.encode("旧笔记\n![](assets/disk-used.png)");
        fs::write(root.join("旧笔记.md"), legacy).unwrap();
        let candidates = backup::list_orphan_images(&vault).unwrap();
        prop_assert!(candidates.contains(&file) && !candidates.iter().any(|candidate| candidate.ends_with("disk-used.png")));
        let reference = format!("![](assets/{}-{i}.png)", name.1);
        if quarantine {
            let drafts = run.path().join("data/libraries").join(vault.id.to_string()).join("drafts");
            fs::create_dir_all(&drafts).unwrap();
            fs::write(drafts.join(format!("{}.json", Uuid::new_v4())), format!("{{\"text\":\"{reference}")).unwrap();
        } else {
            let mut docs = vault.documents.write().unwrap();
            let opened = docs.read(&vault.root, "笔记.md", true, None).unwrap();
            docs.checkpoint(&vault.root, snapshot("笔记.md", opened.draft_id, 1, &reference, opened.base_revision, opened.format)).unwrap();
        }
        prop_assert_eq!(backup::list_orphan_images(&vault).unwrap(), ["assets/unrelated.png"]);
        prop_assert_eq!(backup::collect_stats(&vault).unwrap().orphan_images, 1);
        // Only pass the stale candidate now referenced. This fixture never writes to the system Trash.
        prop_assert_eq!(backup::clean_orphan_images(&vault, std::slice::from_ref(&file)).unwrap(), 0);
        prop_assert_eq!(fs::read(root.join(file)).unwrap(), image);
        fs::write(root.join("坏.md"), [0xff, 0x00, 0xfe, 0x01]).unwrap();
        prop_assert_eq!(backup::list_orphan_images(&vault).unwrap_err().code, "unreadable");
    }

    #[test]
    fn r09_backup_round_trips_original_bytes_and_keeps_existing_destination(
        text in pbt::text(),
        bytes in prop::collection::vec(any::<u8>(), 0..800),
        folder in prop::sample::select(vec!["项目.2", "notes", "原始 文件"]),
    ) {
        let run = tempfile::tempdir().unwrap();
        let vault = vault_at(run.path());
        let root = &vault.root_path;
        fs::create_dir(root.join(folder)).unwrap();
        let note = format!("{folder}/文档.md");
        let file = format!("{folder}/附件.bin");
        let marker = b"\x00\xf1\x8c\x97Nolora payload probe\xf9\x00";
        let mut payload = marker.to_vec();
        payload.extend_from_slice(&bytes);
        fs::write(root.join(&note), &text).unwrap();
        fs::write(root.join(&file), &payload).unwrap();
        let zip = run.path().join("snapshot.zip");
        backup::write_zip_backup(&vault, &zip).unwrap();
        let occupied = run.path().join("snapshot");
        fs::create_dir(&occupied).unwrap();
        fs::write(occupied.join("keep.md"), b"untouched").unwrap();
        let restored = backup::restore_zip(&zip).unwrap();
        let copy = Path::new(&restored.path);
        prop_assert_ne!(copy, occupied.as_path());
        prop_assert_eq!(restored.files, 2);
        prop_assert_eq!(fs::read(copy.join(note)).unwrap(), text.as_bytes());
        prop_assert_eq!(fs::read(copy.join(file)).unwrap(), &payload[..]);
        prop_assert_eq!(fs::read(occupied.join("keep.md")).unwrap(), b"untouched");
        let mut truncated = fs::read(&zip).unwrap();
        truncated.truncate(truncated.len() / 2);
        let invalid = run.path().join("damaged.zip");
        fs::write(&invalid, truncated).unwrap();
        prop_assert!(backup::restore_zip(&invalid).is_err());
        prop_assert!(!run.path().join("damaged").exists());
        let mut corrupted = fs::read(&zip).unwrap();
        let at = corrupted.windows(marker.len()).position(|segment| segment == marker).unwrap();
        corrupted[at] ^= 1;
        let crc_fail = run.path().join("wrong-crc.zip");
        fs::write(&crc_fail, corrupted).unwrap();
        prop_assert!(backup::restore_zip(&crc_fail).is_err());
        prop_assert!(!run.path().join("wrong-crc").exists());
    }

    #[test]
    fn r10_markdown_metadata_ignores_literal_tags_and_preserves_prose_tags(
        tag in "[a-z]{1,12}",
        count in 1usize..12,
        fence in prop::sample::select(vec!["```", "~~~"]),
    ) {
        let prose = format!("中文 #{tag} ").repeat(count);
        let text = format!("---\ntitle: Quick record\ntags: [reported]\n---\n\n{prose}\n`#inline-code`\n\n{fence}md\n#inside_fence\n{fence}\n");
        let structure = markdown::parse_structure(&text);
        prop_assert_eq!(structure.title, "Quick record");
        prop_assert_eq!(structure.tags.len(), if tag == "reported" { 1 } else { 2 });
        prop_assert!(structure.tags.contains(&tag) && structure.tags.iter().any(|value| value == "reported"));
    }

    #[test]
    fn r12_move_collisions_stale_revisions_and_refused_trash_preserve_original_files(
        data in pbt::text(),
        sibling in pbt::text(),
        name in prop::sample::select(vec!["周报.md", "é notes.md", "hello.md", "📝.md"]),
    ) {
        let run = tempfile::tempdir().unwrap();
        let vault = vault_at(run.path());
        let folder = vault.root_path.join("target");
        fs::create_dir(&folder).unwrap();
        let original = vault.root_path.join(name);
        let dst = folder.join(name);
        let base = files::hash(data.as_bytes());
        fs::write(&original, &data).unwrap();
        fs::write(&dst, &sibling).unwrap();
        let path = format!("target/{name}");
        let move_to = || documents::relocate(&vault.root, &vault.root_path, name, &path, &base);
        prop_assert_eq!(move_to().unwrap_err().code, "exists");
        prop_assert_eq!(fs::read(&dst).unwrap(), sibling.as_bytes());
        let stale = documents::trash_with(&vault.root, &vault.root_path, name, "stale", |_| panic!("stale bytes were staged"));
        prop_assert_eq!(stale.unwrap_err().code, "conflict");
        let refused = documents::trash_with(&vault.root, &vault.root_path, name, &base, |staged| {
            assert_eq!(staged.file_name().unwrap().to_string_lossy(), name);
            assert_eq!(fs::read(staged).unwrap(), data.as_bytes());
            Err(files::Error::new("trash", "refused by the test double"))
        });
        prop_assert_eq!(refused.unwrap_err().code, "trash");
        prop_assert_eq!(fs::read(&original).unwrap(), data.as_bytes());
        prop_assert_eq!(fs::read_dir(&vault.root_path).unwrap().count(), 2);
        fs::remove_file(&dst).unwrap();
        move_to().unwrap();
        prop_assert!(!original.exists());
        prop_assert_eq!(fs::read(dst).unwrap(), data.as_bytes());
    }

    #[test]
    fn r13_corrupt_app_records_are_quarantined_with_their_bytes_intact(
        content in pbt::text(),
        record in prop::sample::select(vec!["settings", "preferences"]),
    ) {
        let run = tempfile::tempdir().unwrap();
        let file = run.path().join(format!("{record}.json"));
        let bytes = format!("{{malformed: {content}").into_bytes();
        fs::write(&file, &bytes).unwrap();
        let preferences: library::Preferences = files::read_json_or_default(&file).unwrap();
        prop_assert!(preferences.favorites.is_empty() && preferences.last_path.is_none());
        prop_assert!(!file.exists());
        let aside = run.path().join(format!("{record}.json.corrupt"));
        prop_assert_eq!(&fs::read(&aside).unwrap(), &bytes);

        let second = b"{damaged again";
        fs::write(&file, second).unwrap();
        let _: library::Preferences = files::read_json_or_default(&file).unwrap();
        prop_assert!(!file.exists());
        prop_assert_eq!(&fs::read(&aside).unwrap(), &bytes);
        let kept: Vec<_> = fs::read_dir(run.path()).unwrap().map(|entry| entry.unwrap().path()).collect();
        prop_assert_eq!(kept.len(), 2);
        prop_assert!(kept.iter().all(|path| path.extension().is_some_and(|ext| ext == "corrupt")));
        prop_assert!(kept.iter().any(|path| fs::read(path).unwrap() == second));

        let value = serde_json::json!({"favorites": ["恢复.md"], "recent": [],
            "lastPath": "恢复.md", "draftId": null});
        files::atomic_json(&file, &value).unwrap();
        let value: library::Preferences = files::read_json_or_default(&file).unwrap();
        prop_assert_eq!(value.favorites, ["恢复.md"]);
        prop_assert_eq!(value.last_path.as_deref(), Some("恢复.md"));
        prop_assert!(aside.exists());
    }
}
