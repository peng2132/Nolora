use crate::files::{self, Error, Result};
use serde::Serialize;
use std::{
    fs,
    io::{ErrorKind, Write},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

const SAVE_INTERVAL: u64 = 5 * 60 * 1000;
const KEEP_NEWEST: usize = 60;
const KEEP_ALWAYS: usize = 20;
const KEEP_FOR: u64 = 30 * 24 * 60 * 60 * 1000;
// Routine snapshots of a huge note would cost more disk than they are worth.
const SAVE_LIMIT: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// What a save wrote.
    Save,
    /// Disk content that the user chose to overwrite.
    Displaced,
    /// The bytes of a note before it was first rewritten as UTF-8.
    Original,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Save => "save",
            Kind::Displaced => "displaced",
            Kind::Original => "original",
        }
    }
    fn parse(name: &str) -> Option<Self> {
        [Kind::Save, Kind::Displaced, Kind::Original]
            .into_iter()
            .find(|kind| kind.name() == name)
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Version {
    pub id: String,
    /// Milliseconds since the epoch.
    pub time: u64,
    pub bytes: u64,
    pub kind: Kind,
}

fn parse_id(id: &str) -> Option<(u64, Kind)> {
    let (time, kind) = id.split_once('-')?;
    if time.len() != 13 || !time.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some((time.parse().ok()?, Kind::parse(kind)?))
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

/// Earlier versions of notes, kept in the app's data and never inside the library. Each note
/// has one folder named after a hash of its path; a `path` file inside says which note it is.
#[derive(Clone)]
pub struct History {
    dir: PathBuf,
}

impl History {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn folder(&self, path: &str) -> PathBuf {
        self.dir.join(&files::hash(path.as_bytes())[..32])
    }

    /// Newest first.
    pub fn list(&self, path: &str) -> Result<Vec<Version>> {
        let entries = match fs::read_dir(self.folder(path)) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(e.into()),
        };
        let mut versions = Vec::new();
        for entry in entries {
            let entry = entry?;
            let Some(id) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let Some((time, kind)) = parse_id(&id) else {
                continue;
            };
            let bytes = entry.metadata().map_or(0, |meta| meta.len());
            versions.push(Version { id, time, bytes, kind });
        }
        versions.sort_by(|a, b| b.id.cmp(&a.id));
        Ok(versions)
    }

    pub fn read(&self, path: &str, id: &str) -> Result<Vec<u8>> {
        // Only names this module writes are ever opened.
        parse_id(id).ok_or_else(|| Error::new("missing", "error.versionMissing"))?;
        match fs::read(self.folder(path).join(id)) {
            Ok(bytes) => Ok(bytes),
            Err(e) if e.kind() == ErrorKind::NotFound => {
                Err(Error::new("missing", "error.versionMissing"))
            }
            Err(e) => Err(e.into()),
        }
    }

    /// Stores one version and waits until it is on disk. Content equal to the newest version of
    /// the same kind is not stored twice, so a retried save leaves one copy.
    pub fn record(&self, path: &str, kind: Kind, bytes: &[u8]) -> Result<()> {
        let folder = self.folder(path);
        let newest = self.list(path)?.into_iter().find(|version| version.kind == kind);
        if let Some(newest) = newest {
            if newest.bytes == bytes.len() as u64
                && fs::read(folder.join(&newest.id)).is_ok_and(|old| old == bytes)
            {
                return Ok(());
            }
        }
        fs::create_dir_all(&folder)?;
        fs::write(folder.join("path"), path)?;
        let mut time = now();
        let mut file = loop {
            let name = format!("{time:013}-{}", kind.name());
            match fs::OpenOptions::new().write(true).create_new(true).open(folder.join(name)) {
                Ok(file) => break file,
                Err(e) if e.kind() == ErrorKind::AlreadyExists => time += 1,
                Err(e) => return Err(e.into()),
            }
        };
        file.write_all(bytes)?;
        file.sync_all()?;
        files::sync_dir(&files::root_handle(&folder)?)?;
        Ok(())
    }

    /// Called after each save. Keeps a version when the last one is old enough, then trims.
    pub fn record_save(&self, path: &str, bytes: &[u8]) -> Result<()> {
        if bytes.len() > SAVE_LIMIT {
            return Ok(());
        }
        let now = now();
        let recent = self.list(path)?.into_iter().any(|version| {
            version.kind == Kind::Save && now.saturating_sub(version.time) < SAVE_INTERVAL
        });
        if recent {
            return Ok(());
        }
        self.record(path, Kind::Save, bytes)?;
        self.trim(path, now)
    }

    fn trim(&self, path: &str, now: u64) -> Result<()> {
        let folder = self.folder(path);
        // The original-encoding copy is the only one of its kind and is never trimmed.
        let versions = self.list(path)?.into_iter().filter(|version| version.kind != Kind::Original);
        for (index, version) in versions.enumerate() {
            let expired = now.saturating_sub(version.time) > KEEP_FOR;
            if index >= KEEP_NEWEST || (index >= KEEP_ALWAYS && expired) {
                let _ = fs::remove_file(folder.join(version.id));
            }
        }
        Ok(())
    }

    /// Carries a note's versions along when its path changes. Best effort.
    pub fn relocate(&self, from: &str, to: &str) {
        let (old, new) = (self.folder(from), self.folder(to));
        if old == new || !old.is_dir() {
            return;
        }
        // The new path can already have versions, left by a note that was trashed there.
        if fs::rename(&old, &new).is_err() {
            let Ok(entries) = fs::read_dir(&old) else { return };
            for entry in entries.flatten() {
                if parse_id(&entry.file_name().to_string_lossy()).is_some() {
                    let _ = fs::rename(entry.path(), new.join(entry.file_name()));
                }
            }
            let _ = fs::remove_file(old.join("path"));
            let _ = fs::remove_dir(&old);
        }
        let _ = fs::write(new.join("path"), to);
    }

    pub fn relocate_folder(&self, from: &str, to: &str) {
        let Ok(entries) = fs::read_dir(&self.dir) else { return };
        for entry in entries.flatten() {
            let Ok(path) = fs::read_to_string(entry.path().join("path")) else {
                continue;
            };
            if let Some(suffix) = files::descendant_suffix(&path, from) {
                self.relocate(&path, &format!("{to}{suffix}"));
            }
        }
    }
}
