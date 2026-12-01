use super::*;
use crate::tests::pbt;
use proptest::prelude::*;

proptest! {
    #![proptest_config(pbt::config(20))]

    #[test]
    fn c04_incremental_directory_changes_converge_to_a_full_scan_and_update_the_cache(
        sibling_count in 2usize..32,
        old_side_only in any::<bool>(),
        rename_case_only in any::<bool>(),
        title in prop::sample::select(vec!["新标题", "café longer", "日本語📝", "版本 2"]),
    ) {
        let run = tempfile::tempdir().unwrap();
        let path = fs::canonicalize(run.path()).unwrap().join("vault");
        fs::create_dir_all(path.join("项目.2")).unwrap();
        for index in 0..sibling_count {
            fs::write(path.join(format!("项目.2/keep-{index}.md")), "# Retained").unwrap();
        }
        let before = "项目.2/source.md";
        let removed = "项目.2/removed.md";
        let renamed = if rename_case_only { "项目.2/Source.md" } else { "项目.2/新的.md" };
        fs::write(path.join(before), "# Before").unwrap();
        fs::write(path.join(removed), "# Obsolete").unwrap();
        let root = files::root_handle(&path).unwrap();
        let identity = files::directory_identity(&root, &path).unwrap();
        let (vault, _wake) = Vault::new(path.clone(), root, identity, Uuid::new_v4(),
            &run.path().join("data"), &run.path().join("cache")).unwrap();
        let (catalog, mut entries, _) = scan(&vault, &HashMap::new()).unwrap();
        *vault.catalog.lock().unwrap() = catalog;
        let db = Database::create(run.path().join("cache.redb")).unwrap();
        let tx = db.begin_write().unwrap();
        for table in OUTDATED {
            tx.open_table(table).unwrap().insert("old", before.as_bytes()).unwrap();
        }
        tx.commit().unwrap();
        prop_assert!(read_cache(&db).is_none());
        write_cache(&db, true, entries.values(), &[]).unwrap();
        for table in OUTDATED {
            prop_assert!(db.begin_read().unwrap().open_table(table).is_err());
        }

        fs::rename(path.join(before), path.join("intermediate")).unwrap();
        fs::rename(path.join("intermediate"), path.join(renamed)).unwrap();
        fs::write(path.join(renamed), format!("# {title}")).unwrap();
        fs::remove_file(path.join(removed)).unwrap();
        let mut generation = 0;
        let watch = [(if old_side_only { before } else { renamed }, true), (removed, true)];
        let (event, changes) = update_notes(&vault, &mut entries, &mut generation, watch).unwrap();
        let Some(IndexEvent::Patch(patch)) = event else {
            return Err(TestCaseError::fail("directory membership changed without a patch"));
        };
        prop_assert_eq!(patch.generation, 1);
        prop_assert_eq!(patch.removed, [removed, before]);
        prop_assert_eq!(patch.updated.len(), 1);
        prop_assert_eq!(patch.updated[0].note.path.as_str(), renamed);
        prop_assert_eq!(patch.updated[0].note.structure.title.as_str(), title);
        let (walked, _, _) = scan(&vault, &HashMap::new()).unwrap();
        let current = vault.catalog.lock().unwrap();
        prop_assert!(current.notes == walked.notes);
        prop_assert!(current.notes[patch.updated[0].index] == patch.updated[0].note);
        prop_assert_eq!(&current.folders, &walked.folders);
        drop(current);
        write_cache(&db, false, changes.updated.iter().map(|key| &entries[key]), &changes.removed).unwrap();
        let cached = read_cache(&db).unwrap();
        prop_assert_eq!(cached.len(), sibling_count + 1);
        prop_assert!(!cached.contains_key(before) && !cached.contains_key(removed));
        prop_assert!(entries.iter().all(|(path, entry)| cached[path].note == entry.note));
        prop_assert!(update_notes(&vault, &mut entries, &mut generation, watch).unwrap().0.is_none());
    }

    #[test]
    fn c05_catalog_watcher_checks_membership_events_on_dotted_folders(
        version in 0u16..500,
        minor in 0u16..500,
        use_rename in any::<bool>(),
    ) {
        use notify::event::{DataChange, RemoveKind, RenameMode};
        let run = tempfile::tempdir().unwrap();
        let path = run.path();
        let name = format!("{version}.{minor}");
        fs::write(path.join("noise.png"), b"image").unwrap();
        let kind = if use_rename {
            EventKind::Modify(ModifyKind::Name(RenameMode::From))
        } else {
            EventKind::Remove(RemoveKind::Folder)
        };
        prop_assert!(affects_catalog(&super::event(kind, vec![path.join(name)]), path));
        let content = EventKind::Modify(ModifyKind::Data(DataChange::Content));
        prop_assert!(!affects_catalog(&super::event(content, vec![path.join("noise.png")]), path));
        prop_assert!(affects_catalog(&super::event(content, vec![path.join("changed.md")]), path));
    }

    #[test]
    fn c06_an_autosave_returns_one_row_and_a_stale_generation_leaves_the_index_unchanged(
        count in 10usize..90,
        edited in 0usize..10,
    ) {
        let run = tempfile::tempdir().unwrap();
        let vault = pbt::vault_at(run.path());
        for i in 0..count {
            fs::write(vault.root_path.join(format!("{i}.md")), "# Existing").unwrap();
        }
        let (catalog, mut entries, _) = scan(&vault, &HashMap::new()).unwrap();
        *vault.catalog.lock().unwrap() = catalog.clone();
        let path = format!("{edited}.md");
        let title = format!("a longer title in note {edited}");
        fs::write(vault.root_path.join(&path), format!("# {title}")).unwrap();
        let requested = [(&*path, false)];
        let mut stale = u64::MAX;
        prop_assert!(update_notes(&vault, &mut entries, &mut stale, requested).is_none());
        prop_assert!(*vault.catalog.lock().unwrap() == catalog);
        let mut generation = 0;
        let (event, changes) = update_notes(&vault, &mut entries, &mut generation, requested).unwrap();
        let Some(IndexEvent::Note(updated)) = event else {
            return Err(TestCaseError::fail("an autosave did not emit its single changed note"));
        };
        prop_assert_eq!(&changes.updated, &[path]);
        prop_assert!(changes.removed.is_empty());
        prop_assert_eq!(updated.generation, 1);
        prop_assert_eq!(&updated.note.structure.title, &title);
        prop_assert_eq!(&updated.session_id, &vault.session);
        let current = vault.catalog.lock().unwrap();
        prop_assert!(current.notes[updated.index] == updated.note);
        prop_assert_eq!(current.notes.len(), count);
        prop_assert!(serde_json::to_vec(&updated).unwrap().len() < 600);
    }
}
