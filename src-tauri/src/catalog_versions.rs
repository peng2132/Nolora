use crate::{
    files,
    library::{FileChange, FileVersion},
};
use cap_std::fs::Dir;
use std::{mem::MaybeUninit, os::fd::AsRawFd};

const COMMON: u32 = libc::ATTR_CMN_RETURNED_ATTRS
    | libc::ATTR_CMN_NAME
    | libc::ATTR_CMN_DEVID
    | libc::ATTR_CMN_OBJTYPE
    | libc::ATTR_CMN_MODTIME
    | libc::ATTR_CMN_CHGTIME
    | libc::ATTR_CMN_FILEID;
const REGULAR: u32 = 1;
const DIRECTORY: u32 = 2;

struct BlockStamp {
    entries: usize,
    bytes: usize,
    digest: blake3::Hash,
}

#[derive(Default)]
pub struct DirectoryStamp(Vec<BlockStamp>);

#[repr(align(8))]
pub struct DirectoryBuffer([u8; 64 * 1024]);

impl Default for DirectoryBuffer {
    fn default() -> Self {
        Self([0; 64 * 1024])
    }
}

impl DirectoryBuffer {
    fn read_blocks(
        &mut self,
        dir: &Dir,
        mut visit: impl FnMut(usize, &[u8]) -> Option<()>,
    ) -> Option<()> {
        // A fresh open gets its own directory offset, including at the library root.
        let listing = dir.open_dir(".").ok()?;
        let fd = listing.as_raw_fd();
        let mut stat = MaybeUninit::<libc::statfs>::uninit();
        // Both calls use a live, capability-relative directory descriptor and writable buffers.
        if unsafe { libc::fstatfs(fd, stat.as_mut_ptr()) } != 0 {
            return None;
        }
        let stat = unsafe { stat.assume_init() };
        if stat.f_fstypename[..5] != [b'a' as _, b'p' as _, b'f' as _, b's' as _, 0] {
            return None;
        }
        let mut attrs = libc::attrlist {
            bitmapcount: libc::ATTR_BIT_MAP_COUNT,
            reserved: 0,
            commonattr: COMMON,
            volattr: 0,
            dirattr: 0,
            fileattr: libc::ATTR_FILE_DATALENGTH,
            forkattr: 0,
        };
        loop {
            let count = unsafe {
                libc::getattrlistbulk(
                    fd,
                    (&mut attrs as *mut libc::attrlist).cast(),
                    self.0.as_mut_ptr().cast(),
                    self.0.len(),
                    libc::FSOPT_PACK_INVAL_ATTRS.into(),
                )
            };
            if count < 0 {
                return None;
            }
            if count == 0 {
                return Some(());
            }
            visit(count as usize, &self.0)?;
        }
    }

    pub fn matches(&mut self, dir: &Dir, stamp: &DirectoryStamp) -> bool {
        let mut expected = stamp.0.iter();
        self.read_blocks(dir, |entries, buffer| {
            let block = expected.next()?;
            // The record lengths are inside the digest. An equal count and equal bytes
            // therefore also prove the span matches the previously parsed block.
            (entries == block.entries && blake3::hash(buffer.get(..block.bytes)?) == block.digest)
                .then_some(())
        })
        .is_some()
            && expected.next().is_none()
    }

    pub fn read(
        &mut self,
        dir: &Dir,
        parent: &str,
        mut stamp: Option<&mut DirectoryStamp>,
    ) -> Option<(Vec<String>, Vec<(String, FileVersion)>, u32)> {
        let mut folders = Vec::new();
        let mut notes = Vec::new();
        let mut skipped = 0;
        self.read_blocks(dir, |count, buffer| {
            let mut remaining = buffer;
            for _ in 0..count {
                // Darwin packs the length and returned masks first, then fields in attribute
                // order with four-byte alignment. Check every span before reading it.
                let size = u32::from_ne_bytes(remaining.get(..4)?.try_into().ok()?) as usize;
                if size < 88 {
                    return None;
                }
                let row = remaining.get(..size)?;
                remaining = &remaining[size..];
                if u32::from_ne_bytes(row[4..8].try_into().ok()?) & COMMON != COMMON {
                    return None;
                }
                let start = 24usize
                    .checked_add_signed(i32::from_ne_bytes(row[24..28].try_into().ok()?) as isize)?;
                let length = u32::from_ne_bytes(row[28..32].try_into().ok()?) as usize;
                let bytes = row
                    .get(start..start.checked_add(length)?)?
                    .strip_suffix(&[0])?;
                let Ok(name) = std::str::from_utf8(bytes) else {
                    skipped += 1;
                    continue;
                };
                if name.contains('/') {
                    return None;
                }
                if !files::eligible_name(name) {
                    continue;
                }
                let kind = u32::from_ne_bytes(row[36..40].try_into().ok()?);
                if kind == DIRECTORY {
                    folders.push(files::join(parent, name));
                    continue;
                }
                if kind != REGULAR || !files::markdown_name(name) {
                    continue;
                }
                if u32::from_ne_bytes(row[16..20].try_into().ok()?) & libc::ATTR_FILE_DATALENGTH
                    == 0
                {
                    return None;
                }
                let device = u32::from_ne_bytes(row[32..36].try_into().ok()?).into();
                let mtime = i64::from_ne_bytes(row[40..48].try_into().ok()?);
                let mtime_ns = i64::from_ne_bytes(row[48..56].try_into().ok()?);
                let seconds = i64::from_ne_bytes(row[56..64].try_into().ok()?);
                let nanos = i64::from_ne_bytes(row[64..72].try_into().ok()?);
                let inode = u64::from_ne_bytes(row[72..80].try_into().ok()?);
                let length =
                    u64::try_from(i64::from_ne_bytes(row[80..88].try_into().ok()?)).ok()?;
                if !(0..1_000_000_000).contains(&mtime_ns) || !(0..1_000_000_000).contains(&nanos) {
                    return None;
                }
                let modified = (mtime as i128 * 1_000_000_000 + mtime_ns as i128).max(0) as u64;
                notes.push((
                    files::join(parent, name),
                    FileVersion {
                        stamp: (modified, length),
                        change: Some(FileChange {
                            device,
                            inode,
                            seconds,
                            nanos,
                        }),
                    },
                ));
            }
            if let Some(stamp) = &mut stamp {
                let bytes = buffer.len() - remaining.len();
                stamp.0.push(BlockStamp {
                    entries: count,
                    bytes,
                    digest: blake3::hash(&buffer[..bytes]),
                });
            }
            Some(())
        })?;
        Some((folders, notes, skipped))
    }
}
