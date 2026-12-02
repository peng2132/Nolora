use super::*;
use crate::tests::{pbt, set_modified};
use proptest::prelude::*;
use std::fs;

// Read boundaries can split a decomposed character, an emoji, CRLF, or the query itself.
struct Chunks<'a> {
    bytes: &'a [u8],
    size: usize,
}

impl Read for Chunks<'_> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let count = self.size.min(out.len()).min(self.bytes.len());
        out[..count].copy_from_slice(&self.bytes[..count]);
        self.bytes = &self.bytes[count..];
        Ok(count)
    }
}

fn search_with(query: &[&str]) -> RegexMatcher {
    RegexMatcherBuilder::new()
        .fixed_strings(true)
        .case_insensitive(true)
        .build_many(query)
        .unwrap()
}

fn results(vault: &Arc<Vault>, mode: Mode, query: &str) -> (Vec<Match>, Batch) {
    let id = Uuid::new_v4();
    start(vault.clone(), id, mode, query.into()).unwrap();
    let mut results = Vec::new();
    loop {
        let mut batch = vault.search.next(id).unwrap();
        assert_eq!(batch.query_id, id);
        results.append(&mut batch.matches);
        if batch.status != "running" {
            return (results, batch);
        }
    }
}

fn body_results(vault: &Arc<Vault>, query: &str) -> (Vec<(String, u64, String)>, Batch) {
    let (matches, batch) = results(vault, Mode::Body, query);
    let lines = matches
        .into_iter()
        .map(|item| (item.path, item.line.unwrap(), item.text.unwrap()))
        .collect();
    (lines, batch)
}

#[test]
fn all_search_modes_use_the_same_unicode_simple_case_folding() {
    let run = tempfile::tempdir().unwrap();
    let vault = pbt::vault_at(run.path());
    fs::write(vault.root_path.join("test.md"), "---\ntitle: ΟΣ\ntags: [ΟΣ, én\u{303}]\n---\nbody ΟΣ\n").unwrap();
    vault.catalog.lock().unwrap().indexing = false;
    for mode in [Mode::Name, Mode::Tag, Mode::Body] {
        let (hits, output) = results(&vault, mode, "Σ");
        assert_eq!(output.status, "complete");
        assert!(!hits.is_empty() && hits.iter().all(|hit| hit.path == "test.md"));
    }
    let (hits, _) = results(&vault, Mode::Tag, "ÉÑ");
    assert_eq!(hits.len(), 1);
}

proptest! {
    #![proptest_config(pbt::config(80))]

    #[test]
    fn s01_streaming_search_matches_the_line_model_at_arbitrary_read_boundaries(
        key in prop::sample::select(vec![vec!["周"], vec!["café", "cafe\u{301}"], vec!["📝"], vec!["ReAcT", "react"]]),
        lines in prop::collection::vec((any::<bool>(), 0usize..50, 0usize..5), 1..55),
        leading in 0usize..60,
        size in prop_oneof![1usize..14, 15usize..200, Just(READ_SIZE)],
        limit in 1usize..50,
        newline in prop::sample::select(vec!["\n", "\r\n", "\r"]),
        final_newline in any::<bool>(),
    ) {
        let mut source = newline.repeat(leading);
        let mut expected = Vec::new();
        for (index, &(matched, padding, repeats)) in lines.iter().enumerate() {
            source.push_str(&"雪".repeat(padding));
            if matched {
                let word = key[index % key.len()];
                source.push_str(word);
                expected.push(((leading + index + 1) as u64, word));
                source.push_str(&word.repeat(repeats));
            }
            if index + 1 < lines.len() || final_newline {
                source.push_str(newline);
            }
        }
        expected.truncate(limit);
        let matcher = search_with(&key);
        let chunks = Chunks { bytes: source.as_bytes(), size };
        let found = scan(chunks, &matcher, limit, || true).unwrap();
        prop_assert_eq!(found.iter().map(|hit| hit.0).collect::<Vec<_>>(),
            expected.iter().map(|hit| hit.0).collect::<Vec<_>>());
        for ((_, excerpt), (_, word)) in found.iter().zip(expected) {
            prop_assert!(excerpt.contains(&word.nfc().collect::<String>()), "missing {:?} in {:?}", word, excerpt);
            prop_assert!(!excerpt.contains(['\r', '\n']));
        }
    }

    #[test]
    fn s02_search_validates_the_remaining_stream_after_reaching_the_result_limit(
        count in 1usize..80,
        size in 1usize..80,
        bad in prop::sample::select(vec![vec![0xff], vec![0xf0, 0x9f], vec![0xc0, 0xaf]]),
    ) {
        let mut input = "银杏\r\n".repeat(count).into_bytes();
        input.extend(bad);
        let matcher = search_with(&["银杏"]);
        let source = || Chunks { bytes: &input, size };
        prop_assert_eq!(scan(source(), &matcher, 1, || true).unwrap_err().kind(),
            io::ErrorKind::InvalidData);
        prop_assert_eq!(scan(source(), &matcher, 1, || false).unwrap_err().kind(),
            io::ErrorKind::Interrupted);
    }

    #[test]
    fn s03_gbk_and_utf8_body_search_return_the_same_visible_lines(
        key in prop::sample::select(vec!["银杏对照词", "周报", "中文笔记"]),
        hits in prop::collection::vec(any::<bool>(), 1..26),
        separator in prop::sample::select(vec!["\r\n", "\n"]),
    ) {
        let run = tempfile::tempdir().unwrap();
        let root = files::root_handle(run.path()).unwrap();
        let lines: Vec<_> = hits.iter().enumerate().map(|(index, hit)| {
            if *hit { format!("第{index}行 {key} 又见{key}") } else { format!("第{index}行 正文") }
        }).collect();
        let expected: Vec<_> = hits.iter().zip(&lines).enumerate().filter_map(|(index, (hit, text))| {
            (*hit).then(|| (index as u64 + 1, text.clone()))
        }).collect();
        let source = lines.join(separator);
        let (encoded, _, bad) = encoding_rs::GBK.encode(&source);
        prop_assert!(!bad);
        std::fs::write(run.path().join("old.md"), encoded).unwrap();
        std::fs::write(run.path().join("new.md"), source).unwrap();
        let matcher = search_with(&[key]);
        let mut bytes = Vec::new();
        for name in ["old.md", "new.md"] {
            let found = scan_note(&root, name, &mut bytes, &matcher, 500, || true).unwrap().lines;
            prop_assert_eq!(&found, &expected);
        }
    }
}

proptest! {
    #![proptest_config(pbt::config(20))]

    #[test]
    fn s04_live_body_search_sees_same_size_rewrites_and_reports_encoding_and_limit_status(
        count in prop_oneof![1u32..65, 496u32..512],
        use_atomic_replace in any::<bool>(),
        ending in prop::sample::select(vec!["\n", "\r\n", "\r"]),
    ) {
        let run = tempfile::tempdir().unwrap();
        let vault = pbt::vault_at(run.path());
        let root = &vault.root_path;
        let make_text = |word| format!("{}{}ignored", format!("same {word}{ending}").repeat(count as usize), ending);
        let file = root.join("visible.md");
        fs::write(&file, make_text("oldword")).unwrap();
        let modified = fs::metadata(&file).unwrap().modified().unwrap();
        fs::write(root.join("broken.md"), [0xff, 0x00, 0xfe, 0x01]).unwrap();
        let raw = encoding_rs::GB18030.encode("𠮷祥\r\n带旧编码");
        assert!(!raw.2 && std::str::from_utf8(&raw.0).is_err());
        fs::write(root.join("legacy.md"), raw.0).unwrap();

        let (before, status) = body_results(&vault, "OLDWORD");
        prop_assert_eq!(status.status, if count >= 500 { "limit" } else { "complete" });
        prop_assert_eq!(status.skipped, 1);
        prop_assert_eq!(before, (1..=count.min(500)).map(|line| ("visible.md".into(), line as u64, "same oldword".into())).collect::<Vec<_>>());
        prop_assert_eq!(body_results(&vault, "𠮷").0, [("legacy.md".into(), 1, "𠮷祥".into())]);

        let staged = if use_atomic_replace { root.join("staged") } else { file.clone() };
        fs::write(&staged, make_text("newword")).unwrap();
        set_modified(&staged, modified).unwrap();
        if use_atomic_replace {
            fs::rename(staged, &file).unwrap();
        }
        prop_assert!(body_results(&vault, "oldword").0.is_empty());
        let (after, _) = body_results(&vault, "newword");
        prop_assert_eq!(after, (1..=count.min(500)).map(|line| ("visible.md".into(), line as u64, "same newword".into())).collect::<Vec<_>>());

        fs::remove_file(&file).unwrap();
        fs::write(root.join("fresh.md"), "\u{feff}cafe\u{301}\nNEWword").unwrap();
        let (normalized, _) = body_results(&vault, "café");
        prop_assert_eq!(normalized.iter().map(|item| (item.0.as_str(), item.1)).collect::<Vec<_>>(), [("fresh.md", 1)]);
        prop_assert_eq!(body_results(&vault, "newword").0, [("fresh.md".into(), 2, "NEWword".into())]);
    }

    #[test]
    fn s05_title_and_tag_queries_see_external_metadata_before_catalog_events(
        suffix in "[a-z0-9]{0,10}",
        atomic in any::<bool>(),
        tags_first in any::<bool>(),
    ) {
        let run = tempfile::tempdir().unwrap();
        let vault = pbt::vault_at(run.path());
        let name = "record.md";
        let file = vault.root_path.join(name);
        let text = |tag, title| format!("---\ntags: [{tag}-alpha, {tag}-beta]\n---\n# {title} {suffix}");
        let before = text("former", "CAFÉ");
        let after = text("recent", "THÉE");
        prop_assert_eq!(before.len(), after.len());
        fs::write(&file, &before).unwrap();
        let modified = fs::metadata(&file).unwrap().modified().unwrap();
        {
            let mut catalog = vault.catalog.lock().unwrap();
            catalog.notes = Arc::new(vec![library::read_indexed_note(
                &vault.root, name, library::file_version(&vault.root, name).unwrap(), None, &mut Vec::new(),
            )]);
            catalog.generation = 41;
            catalog.indexing = false;
        }
        let paths = |mode, query| {
            let (list, batch) = results(&vault, mode, query);
            assert_eq!(batch.status, "complete");
            assert_eq!(batch.skipped, 0);
            assert!(list.iter().all(|item| item.line.is_none() && item.text.is_none()));
            list.into_iter().map(|item| item.path).collect::<Vec<_>>()
        };
        let metadata = || {
            let id = Uuid::new_v4();
            start(vault.clone(), id, Mode::Body, "no matching paragraph".into()).unwrap();
            let result = metadata_notes(&vault, id, Some(41)).unwrap();
            vault.search.cancel(Some(id));
            assert_eq!(metadata_notes(&vault, id, Some(41)).err().unwrap().code, "canceled");
            result
        };
        let pairs = if tags_first {
            [(Mode::Tag, "FORMER", "recent"), (Mode::Name, "cafe\u{301}", "thée")]
        } else {
            [(Mode::Name, "cafe\u{301}", "thée"), (Mode::Tag, "FORMER", "recent")]
        };
        for &(mode, old, new) in &pairs {
            prop_assert_eq!(paths(mode, old), [name]);
            prop_assert!(paths(mode, new).is_empty());
        }
        prop_assert!(metadata().is_none());
        let staged = if atomic { vault.root_path.join("staged") } else { file.clone() };
        fs::write(&staged, &after).unwrap();
        set_modified(&staged, modified).unwrap();
        if atomic { fs::rename(staged, &file).unwrap(); }
        for &(mode, old, new) in &pairs {
            prop_assert!(paths(mode, old).is_empty());
            prop_assert_eq!(paths(mode, new), [name]);
        }
        let notes = metadata().unwrap();
        prop_assert_eq!(notes.len(), 1);
        let expected_title = format!("THÉE {suffix}");
        prop_assert_eq!(notes[0].structure.title.as_str(), expected_title.trim_end());
        let renamed = "renamed.md";
        fs::rename(&file, vault.root_path.join(renamed)).unwrap();
        prop_assert_eq!(paths(Mode::Tag, "recent"), [renamed]);
        prop_assert!(paths(Mode::Name, "record").is_empty());
        fs::remove_file(vault.root_path.join(renamed)).unwrap();
        prop_assert!(paths(Mode::Tag, "recent").is_empty());
    }
}
