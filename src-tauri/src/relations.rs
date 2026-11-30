use crate::{files, library::Note, markdown};
use serde::Serialize;
use std::{borrow::Borrow, collections::{HashMap, HashSet}};
use unicode_normalization::UnicodeNormalization;

#[derive(Serialize)]
pub struct Relations {
    nodes: Vec<RelationNote>,
    edges: Vec<[usize; 2]>,
}

#[derive(Serialize)]
struct RelationNote {
    path: String,
    title: String,
}

fn add_match(index: &mut HashMap<String, Option<usize>>, key: String, id: usize) {
    index
        .entry(key)
        .and_modify(|previous| {
            if *previous != Some(id) {
                *previous = None;
            }
        })
        .or_insert(Some(id));
}

impl Relations {
    pub fn from_notes(notes: &[impl Borrow<Note>]) -> Self {
        let mut exact = HashMap::<&str, usize>::with_capacity(notes.len());
        let mut normalized = HashMap::with_capacity(notes.len());
        let mut names = HashMap::with_capacity(notes.len());
        for (id, note) in notes.iter().enumerate() {
            let note = note.borrow();
            let path = note.path.as_str();
            exact.insert(path, id);
            add_match(&mut normalized, path.nfc().collect(), id);
            add_match(&mut names, files::basename(path).nfc().collect(), id);
            add_match(&mut names, markdown::note_name(path).nfc().collect(), id);
        }

        let mut edges = Vec::new();
        let mut seen = HashSet::new();
        for (source, note) in notes.iter().enumerate() {
            let note = note.borrow();
            seen.clear();
            for link in &note.structure.links {
                let Ok((relative, name)) = markdown::link_target(&note.path, link) else {
                    continue;
                };
                let target = if let Some(&id) = exact.get(relative.as_str()) {
                    Some(id)
                } else if let Some(id) = normalized.get(&relative.nfc().collect::<String>()) {
                    *id
                } else {
                    name.as_ref()
                        .and_then(|key| names.get(key))
                        .copied()
                        .flatten()
                };
                if let Some(target) = target.filter(|id| *id != source && seen.insert(*id)) {
                    edges.push([source, target]);
                }
            }
        }
        let nodes = notes
            .iter()
            .map(|note| {
                let note = note.borrow();
                RelationNote { path: note.path.clone(), title: note.structure.title.clone() }
            })
            .collect();
        Self { nodes, edges }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn graph_matches_note_navigation_without_duplicate_or_guessed_links() {
        let paths = [
            "随笔/起点.md",
            "随笔/同名.md",
            "资料/同名.md",
            "资料/Café.md",
            "工作/别处.md",
        ];
        let notes: Vec<_> = paths.iter().zip([
            "[[同名]]\n[同一条](同名.md#片段)\n[资料](../资料/同名.md)\n[[Cafe\u{301}]]\n[网站](https://example.com)\n[本页](#片段)\n[[缺失]]",
            "[[起点]]", "", "", "[[同名]]",
        ]).map(|(path, text)| Note {
            structure: markdown::parse_structure(text),
            ..Note::fallback((*path).into(), 0)
        }).collect();

        let graph = Relations::from_notes(&notes);
        assert_eq!(graph.edges, [[0, 1], [0, 2], [0, 3], [1, 0]]);
        for [from, to] in graph.edges {
            assert!(notes[from]
                .structure
                .links
                .iter()
                .any(
                    |link| markdown::link_path(paths[from], link, paths.iter().copied())
                        .as_deref()
                        .ok()
                        == Some(paths[to])
                ));
        }
    }
}
