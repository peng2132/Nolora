use crate::{
    documents::DOCUMENT_LIMIT,
    files::{self, Error, Result},
    library::Vault,
};
use cap_fs_ext::DirExt;
use cap_std::fs::Dir;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

const MAX_ARCHIVE_FILE_BYTES: u64 = 100 * 1024 * 1024;
const ENCODE_SEGMENT: &AsciiSet = &NON_ALPHANUMERIC.remove(b'.').remove(b'-').remove(b'_');

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStats {
    pub path: String,
    pub assets_dir: String,
    pub notes: u32,
    pub folders: u32,
    pub images: u32,
    pub total_bytes: u64,
    pub orphan_images: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupResult {
    pub path: String,
    pub files: u32,
    pub bytes: u64,
}

fn is_image_name(name: &str) -> bool {
    let Some(ext) = Path::new(name).extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif"
    )
}

struct ScannedFile {
    dir: Dir,
    name: String,
    rel: String,
    size: u64,
}

fn scan_vault(root: &Dir) -> Result<(u32, u32, u64, Vec<ScannedFile>, Vec<String>)> {
    let mut stack = vec![(root.try_clone()?, String::new())];
    let mut folders: u32 = 0;
    let mut notes: u32 = 0;
    let mut total_bytes: u64 = 0;
    let mut files_list = Vec::new();
    let mut note_bodies = Vec::new();

    while let Some((dir, parent)) = stack.pop() {
        let Ok(entries) = dir.entries() else {
            continue;
        };
        let mut children = Vec::new();
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if !files::eligible_name(&name) {
                continue;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            children.push((name, kind));
        }
        children.sort_by(|a, b| a.0.cmp(&b.0));

        for (name, kind) in children {
            let rel = files::join(&parent, &name);
            if kind.is_dir() {
                folders = folders.saturating_add(1);
                if let Ok(sub) = dir.open_dir_nofollow(&name) {
                    stack.push((sub, rel));
                }
            } else if kind.is_file() {
                let Ok(meta) = files::normal_metadata(&dir, &name) else {
                    continue;
                };
                let size = meta.len();
                total_bytes = total_bytes.saturating_add(size);
                if files::markdown_name(&name) {
                    notes = notes.saturating_add(1);
                    if let Ok(bytes) = files::read_bytes(&dir, &name, DOCUMENT_LIMIT) {
                        note_bodies.push(String::from_utf8_lossy(&bytes).into_owned());
                    }
                }
                files_list.push(ScannedFile {
                    dir: dir.try_clone()?,
                    name,
                    rel,
                    size,
                });
            }
        }
    }

    Ok((notes, folders, total_bytes, files_list, note_bodies))
}

fn encode_rel(rel: &str) -> String {
    rel.split('/')
        .map(|part| utf8_percent_encode(part, ENCODE_SEGMENT).to_string())
        .collect::<Vec<_>>()
        .join("/")
}

fn find_orphan_assets<'a>(files_list: &'a [ScannedFile], note_bodies: &[String]) -> Vec<&'a ScannedFile> {
    let mut orphans = Vec::new();
    for item in files_list {
        if !item.rel.starts_with("assets/") || !is_image_name(&item.name) {
            continue;
        }
        let encoded_rel = encode_rel(&item.rel);
        let encoded_name = encode_rel(&item.name);
        let referenced = note_bodies.iter().any(|body| {
            body.contains(&item.rel)
                || body.contains(&encoded_rel)
                || body.contains(&item.name)
                || body.contains(&encoded_name)
        });
        if !referenced {
            orphans.push(item);
        }
    }
    orphans
}

pub fn collect_stats(vault: &Vault) -> Result<VaultStats> {
    let (notes, folders, total_bytes, files_list, note_bodies) = scan_vault(&vault.root)?;
    let images = files_list
        .iter()
        .filter(|item| is_image_name(&item.name))
        .count() as u32;
    let orphan_images = find_orphan_assets(&files_list, &note_bodies).len() as u32;
    let path = vault.root_path.to_string_lossy().into_owned();
    let assets_dir = PathBuf::from(&vault.root_path)
        .join("assets")
        .to_string_lossy()
        .into_owned();
    Ok(VaultStats {
        path,
        assets_dir,
        notes,
        folders,
        images,
        total_bytes,
        orphan_images,
    })
}

pub fn clean_orphan_images(vault: &Vault) -> Result<u32> {
    vault.require_writer()?;
    let (_, _, _, files_list, note_bodies) = scan_vault(&vault.root)?;
    let orphans = find_orphan_assets(&files_list, &note_bodies);
    let mut removed: u32 = 0;
    for orphan in orphans {
        let absolute = files::checked_absolute(&vault.root_path, &orphan.rel)?;
        #[cfg(target_os = "macos")]
        let result = {
            use trash::macos::{DeleteMethod, TrashContextExtMacos};
            let mut trash = trash::TrashContext::new();
            trash.set_delete_method(DeleteMethod::NsFileManager);
            trash.delete(&absolute)
        };
        #[cfg(not(target_os = "macos"))]
        let result = trash::delete(&absolute);
        result.map_err(|_| Error::new("trash", "系统废纸篓不可用"))?;
        removed = removed.saturating_add(1);
    }
    Ok(removed)
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

struct ZipRecord {
    name: Vec<u8>,
    crc: u32,
    size: u32,
    offset: u32,
}

fn write_zip_entry<W: Write>(
    writer: &mut W,
    written: &mut u64,
    records: &mut Vec<ZipRecord>,
    archive_path: &str,
    data: &[u8],
) -> Result<()> {
    let name = archive_path.as_bytes();
    let size = u32::try_from(data.len()).map_err(|_| Error::new("size", "单个文件超出 ZIP 大小上限"))?;
    let offset = u32::try_from(*written).map_err(|_| Error::new("size", "备份包总大小超出 4GB 上限"))?;
    let name_len = u16::try_from(name.len()).map_err(|_| Error::new("path", "文件名过长"))?;
    let crc = crc32(data);

    let mut header = Vec::with_capacity(30 + name.len());
    header.extend_from_slice(&0x0403_4B50u32.to_le_bytes());
    header.extend_from_slice(&20u16.to_le_bytes()); // version needed
    header.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 filename flag
    header.extend_from_slice(&0u16.to_le_bytes()); // Store (no compression)
    header.extend_from_slice(&0u16.to_le_bytes()); // mod time
    header.extend_from_slice(&0x5421u16.to_le_bytes()); // mod date
    header.extend_from_slice(&crc.to_le_bytes());
    header.extend_from_slice(&size.to_le_bytes());
    header.extend_from_slice(&size.to_le_bytes());
    header.extend_from_slice(&name_len.to_le_bytes());
    header.extend_from_slice(&0u16.to_le_bytes()); // extra len
    header.extend_from_slice(name);

    writer.write_all(&header)?;
    writer.write_all(data)?;
    *written = written
        .checked_add(header.len() as u64 + data.len() as u64)
        .ok_or_else(|| Error::new("size", "备份体积过大"))?;

    records.push(ZipRecord {
        name: name.to_vec(),
        crc,
        size,
        offset,
    });
    Ok(())
}

pub fn write_zip_backup(vault: &Vault, dest: &Path) -> Result<BackupResult> {
    vault.require_live()?;
    let parent = dest
        .parent()
        .ok_or_else(|| Error::new("path", "备份保存路径无效"))?;
    fs::create_dir_all(parent)?;
    let (_, _, _, mut files_list, _) = scan_vault(&vault.root)?;
    files_list.sort_by(|a, b| a.rel.cmp(&b.rel));

    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    let mut written: u64 = 0;
    let mut records = Vec::new();

    for item in &files_list {
        if item.size > MAX_ARCHIVE_FILE_BYTES {
            return Err(Error::new(
                "size",
                format!("文件「{}」超过 100 MB 备份限制", item.rel),
            ));
        }
        let bytes = files::read_bytes(&item.dir, &item.name, MAX_ARCHIVE_FILE_BYTES)?;
        write_zip_entry(&mut temp, &mut written, &mut records, &item.rel, &bytes)?;
    }

    let prefs = vault.preferences.lock().unwrap().clone();
    if let Ok(meta_bytes) = serde_json::to_vec_pretty(&prefs) {
        write_zip_entry(
            &mut temp,
            &mut written,
            &mut records,
            ".nolora-meta/preferences.json",
            &meta_bytes,
        )?;
    }

    let cd_offset = u32::try_from(written).map_err(|_| Error::new("size", "备份包总大小超出 4GB 上限"))?;
    let mut cd_size: u32 = 0;
    for rec in &records {
        let name_len = rec.name.len() as u16;
        let mut entry = Vec::with_capacity(46 + rec.name.len());
        entry.extend_from_slice(&0x0201_4B50u32.to_le_bytes());
        entry.extend_from_slice(&20u16.to_le_bytes());
        entry.extend_from_slice(&20u16.to_le_bytes());
        entry.extend_from_slice(&0x0800u16.to_le_bytes());
        entry.extend_from_slice(&0u16.to_le_bytes());
        entry.extend_from_slice(&0u16.to_le_bytes());
        entry.extend_from_slice(&0x5421u16.to_le_bytes());
        entry.extend_from_slice(&rec.crc.to_le_bytes());
        entry.extend_from_slice(&rec.size.to_le_bytes());
        entry.extend_from_slice(&rec.size.to_le_bytes());
        entry.extend_from_slice(&name_len.to_le_bytes());
        entry.extend_from_slice(&0u16.to_le_bytes());
        entry.extend_from_slice(&0u16.to_le_bytes());
        entry.extend_from_slice(&0u16.to_le_bytes());
        entry.extend_from_slice(&0u16.to_le_bytes());
        entry.extend_from_slice(&0u32.to_le_bytes());
        entry.extend_from_slice(&rec.offset.to_le_bytes());
        entry.extend_from_slice(&rec.name);
        temp.write_all(&entry)?;
        cd_size = cd_size
            .checked_add(entry.len() as u32)
            .ok_or_else(|| Error::new("size", "备份索引过大"))?;
    }

    let count = u16::try_from(records.len()).map_err(|_| Error::new("size", "备份文件数量超出 ZIP 上限"))?;
    let mut eocd = Vec::with_capacity(22);
    eocd.extend_from_slice(&0x0605_4B50u32.to_le_bytes());
    eocd.extend_from_slice(&0u16.to_le_bytes());
    eocd.extend_from_slice(&0u16.to_le_bytes());
    eocd.extend_from_slice(&count.to_le_bytes());
    eocd.extend_from_slice(&count.to_le_bytes());
    eocd.extend_from_slice(&cd_size.to_le_bytes());
    eocd.extend_from_slice(&cd_offset.to_le_bytes());
    eocd.extend_from_slice(&0u16.to_le_bytes());
    temp.write_all(&eocd)?;

    let total_bytes = written + u64::from(cd_size) + eocd.len() as u64;
    temp.as_file().sync_all()?;
    temp.persist(dest).map_err(|error| error.error)?;
    files::sync_dir(&files::root_handle(parent)?)?;

    Ok(BackupResult {
        path: dest.to_string_lossy().into_owned(),
        files: records.len() as u32,
        bytes: total_bytes,
    })
}
