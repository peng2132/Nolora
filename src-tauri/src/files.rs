use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, File, Metadata, OpenOptions},
};
use serde::Serialize;
use std::{
    fs,
    io::{self, BufWriter, ErrorKind, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Error {
    pub code: &'static str,
    pub message_key: &'static str,
    #[serde(skip_serializing_if = "serde_json::Map::is_empty")]
    pub params: serde_json::Map<String, serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cause: Option<Box<Error>>,
}

impl Error {
    pub fn new(code: &'static str, message_key: &'static str) -> Self {
        Self {
            code,
            message_key,
            params: serde_json::Map::new(),
            cause: None,
        }
    }
    pub fn conflict(message_key: &'static str) -> Self {
        Self::new("conflict", message_key)
    }
    pub fn with_param(mut self, name: &str, value: impl Into<serde_json::Value>) -> Self {
        self.params.insert(name.to_owned(), value.into());
        self
    }
    pub fn with_cause(mut self, cause: Self) -> Self {
        self.cause = Some(Box::new(cause));
        self
    }
}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        let (code, message) = match e.kind() {
            ErrorKind::NotFound => ("missing", "error.missingOnDisk"),
            ErrorKind::PermissionDenied => ("permission", "error.permissionDenied"),
            ErrorKind::AlreadyExists => ("exists", "error.alreadyExists"),
            _ => ("io", "error.diskOperation"),
        };
        Self::new(code, message).with_param("detail", e.to_string())
    }
}

pub fn eligible_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name != "node_modules"
        && !name.contains(['\\', ':', '\0'])
}

pub fn markdown_name(name: &str) -> bool {
    Path::new(name)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("md"))
}

pub fn validate_path(path: &str) -> Result<()> {
    if path.split('/').all(eligible_name) {
        Ok(())
    } else {
        Err(Error::new("path", "error.fileOutsideLibrary"))
    }
}

pub fn validate_note(path: &str) -> Result<()> {
    validate_path(path)?;
    if markdown_name(path) {
        Ok(())
    } else {
        Err(Error::new("path", "error.chooseMarkdown"))
    }
}

pub fn parent_path(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

pub fn basename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

pub fn descendant_suffix<'a>(path: &'a str, folder: &str) -> Option<&'a str> {
    path.strip_prefix(folder)
        .filter(|suffix| suffix.starts_with('/'))
}

pub fn join(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_owned()
    } else {
        format!("{parent}/{name}")
    }
}

pub fn dir_at(root: &Dir, path: &str) -> Result<Dir> {
    let mut dir = root.try_clone()?;
    if !path.is_empty() {
        validate_path(path)?;
        for name in path.split('/') {
            dir = dir.open_dir_nofollow(name)?;
        }
    }
    Ok(dir)
}

pub fn note_parent(root: &Dir, path: &str) -> Result<Dir> {
    validate_note(path)?;
    dir_at(root, parent_path(path))
}

pub fn normal_metadata(dir: &Dir, name: &str) -> io::Result<Metadata> {
    let metadata = dir.symlink_metadata(name)?;
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::Error::new(ErrorKind::PermissionDenied, "reparse point"));
        }
    }
    if !metadata.is_file() {
        return Err(io::Error::new(
            ErrorKind::PermissionDenied,
            "not a regular file",
        ));
    }
    Ok(metadata)
}

pub fn open_file(dir: &Dir, name: &str) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    open_regular_file(dir, name, options)
}

fn open_regular_file(dir: &Dir, name: &str, mut options: OpenOptions) -> io::Result<File> {
    normal_metadata(dir, name)?;
    options.follow(FollowSymlinks::No);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    let file = dir.open_with(name, &options)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            ErrorKind::PermissionDenied,
            "not a regular file",
        ));
    }
    Ok(file)
}

pub fn read_bytes(dir: &Dir, name: &str, limit: u64) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    read_bytes_into(dir, name, limit, &mut bytes)?;
    Ok(bytes)
}

pub fn read_bytes_into(dir: &Dir, name: &str, limit: u64, bytes: &mut Vec<u8>) -> Result<()> {
    bytes.clear();
    open_file(dir, name)?
        .take(limit + 1)
        .read_to_end(bytes)?;
    if bytes.len() as u64 > limit {
        return Err(Error::new("size", "error.fileTooLargeToOpen"));
    }
    Ok(())
}

pub fn hash(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

pub fn revision(dir: &Dir, name: &str) -> Result<Option<String>> {
    let file = match open_file(dir, name) {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    Ok(Some(hash_reader(file)?))
}

pub fn hash_reader(mut reader: impl Read) -> io::Result<String> {
    let mut hasher = blake3::Hasher::new();
    let mut bytes = [0; 32 * 1024];
    loop {
        let size = reader.read(&mut bytes)?;
        if size == 0 {
            break;
        }
        hasher.update(&bytes[..size]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

pub fn sync_file(file: &File) -> io::Result<()> {
    file.sync_all()?;
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        // Volumes without full flush support still get the regular fsync above.
        let result = unsafe { libc::fcntl(file.as_raw_fd(), libc::F_FULLFSYNC) };
        if result < 0 {
            let error = io::Error::last_os_error();
            match error.raw_os_error() {
                Some(libc::ENOTSUP | libc::EINVAL | libc::ENOTTY) => (),
                _ => return Err(error),
            }
        }
    }
    Ok(())
}

pub fn sync_saved_file(dir: &Dir, name: &str) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.read(true);
    // On Windows, FlushFileBuffers requires a handle opened with GENERIC_WRITE.
    #[cfg(windows)]
    options.write(true);
    sync_file(&open_regular_file(dir, name, options)?)
}

/// Hands what a file owns besides its bytes to the file about to replace it: extended
/// attributes (Finder tags and comments), the ACL and the creation date. Best effort.
#[cfg(target_os = "macos")]
pub fn inherit_metadata(dir: &Dir, name: &str, successor: &File) {
    use std::os::fd::AsRawFd;
    let Ok(old) = open_file(dir, name) else {
        return;
    };
    // SAFETY: both descriptors are open for the whole block, and the buffers handed to the
    // system are plain data of the sizes stated.
    unsafe {
        libc::fcopyfile(
            old.as_raw_fd(),
            successor.as_raw_fd(),
            std::ptr::null_mut(),
            libc::COPYFILE_XATTR | libc::COPYFILE_ACL,
        );
        let mut stat: libc::stat = std::mem::zeroed();
        if libc::fstat(old.as_raw_fd(), &mut stat) != 0 {
            return;
        }
        let mut list: libc::attrlist = std::mem::zeroed();
        list.bitmapcount = libc::ATTR_BIT_MAP_COUNT;
        list.commonattr = libc::ATTR_CMN_CRTIME;
        let mut created = libc::timespec {
            tv_sec: stat.st_birthtime,
            tv_nsec: stat.st_birthtime_nsec,
        };
        libc::fsetattrlist(
            successor.as_raw_fd(),
            (&raw mut list).cast(),
            (&raw mut created).cast(),
            std::mem::size_of::<libc::timespec>(),
            0,
        );
    }
}

#[cfg(not(target_os = "macos"))]
pub fn inherit_metadata(_: &Dir, _: &str, _: &File) {}

pub fn sync_dir(dir: &Dir) -> io::Result<()> {
    #[cfg(unix)]
    dir.open(".")?.sync_all()?;
    #[cfg(windows)]
    let _ = dir;
    Ok(())
}

pub fn root_handle(path: &Path) -> io::Result<Dir> {
    Dir::open_ambient_dir(path, ambient_authority())
}

#[cfg(unix)]
pub fn directory_identity(dir: &Dir, _: &Path) -> io::Result<String> {
    use cap_std::fs::MetadataExt;
    let meta = dir.dir_metadata()?;
    Ok(format!("{}:{}", meta.dev(), meta.ino()))
}

#[cfg(windows)]
pub fn directory_identity(dir: &Dir, _: &Path) -> io::Result<String> {
    use std::os::windows::io::AsRawHandle;
    windows_identity(dir.as_raw_handle())
}

#[cfg(unix)]
pub fn file_identity(file: &File) -> io::Result<String> {
    use cap_std::fs::MetadataExt;
    let meta = file.metadata()?;
    Ok(format!("{}:{}", meta.dev(), meta.ino()))
}

#[cfg(windows)]
pub fn file_identity(file: &File) -> io::Result<String> {
    use std::os::windows::io::AsRawHandle;
    windows_identity(file.as_raw_handle())
}

#[cfg(windows)]
fn windows_identity(handle: std::os::windows::io::RawHandle) -> io::Result<String> {
    use std::mem::{size_of, MaybeUninit};
    use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandleEx, FileIdInfo, FILE_ID_INFO};

    let mut info = MaybeUninit::<FILE_ID_INFO>::uninit();
    let status = unsafe { GetFileInformationByHandleEx(
        handle, FileIdInfo, info.as_mut_ptr().cast(), size_of::<FILE_ID_INFO>() as u32,
    ) };
    if status == 0 {
        return Err(io::Error::last_os_error());
    }
    let info = unsafe { info.assume_init() };
    Ok(format!("windows:{}:{}", info.VolumeSerialNumber, Uuid::from_bytes(info.FileId.Identifier)))
}

pub fn hidden_name(id: Uuid, kind: &str) -> String {
    format!(".nolora-{id}.{kind}")
}

// The two names are single components in already opened directories. With `swap` they trade
// places; without it the move fails when `new` exists.
#[cfg(unix)]
fn rename_at(
    from: std::os::fd::RawFd,
    old: &std::ffi::CStr,
    to: std::os::fd::RawFd,
    new: &std::ffi::CStr,
    swap: bool,
) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    let status = unsafe {
        let flags = if swap {
            libc::RENAME_SWAP
        } else {
            libc::RENAME_EXCL
        };
        libc::renameatx_np(from, old.as_ptr(), to, new.as_ptr(), flags)
    };
    #[cfg(target_os = "linux")]
    let status = unsafe {
        let flags = if swap {
            libc::RENAME_EXCHANGE
        } else {
            libc::RENAME_NOREPLACE
        };
        libc::syscall(
            libc::SYS_renameat2,
            from,
            old.as_ptr(),
            to,
            new.as_ptr(),
            flags,
        )
    };
    if status == 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    match error.raw_os_error() {
        // exFAT, FAT and most network volumes have no atomic exchange or exclusive rename.
        Some(libc::ENOTSUP | libc::EINVAL) => rename_plain(from, old, to, new, swap),
        _ => Err(error),
    }
}

// The same outcome as `rename_at` in separate steps, for volumes that offer nothing better.
#[cfg(unix)]
fn rename_plain(
    from: std::os::fd::RawFd,
    old: &std::ffi::CStr,
    to: std::os::fd::RawFd,
    new: &std::ffi::CStr,
    swap: bool,
) -> io::Result<()> {
    use std::ffi::CStr;
    let rename = |a_dir, a: &CStr, b_dir, b: &CStr| {
        if unsafe { libc::renameat(a_dir, a.as_ptr(), b_dir, b.as_ptr()) } == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    };
    if !swap {
        // A plain rename would overwrite a destination created after an existence check.
        // A hard link reserves the destination atomically. Filesystems without hard links
        // (and directory moves on this fallback) fail before changing an existing file.
        if unsafe { libc::linkat(from, old.as_ptr(), to, new.as_ptr(), 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let identity = |fd, name: &CStr| -> io::Result<_> {
            let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
            if unsafe { libc::fstatat(fd, name.as_ptr(), stat.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW) } != 0 {
                return Err(io::Error::last_os_error());
            }
            let stat = unsafe { stat.assume_init() };
            Ok((stat.st_dev, stat.st_ino))
        };
        if identity(from, old)? != identity(to, new)? {
            return Err(io::Error::other("source changed during exclusive move"));
        }
        // If detaching the source fails, keep both names rather than unlink a possibly
        // changed destination. No bytes need to be recovered from an interrupted move.
        if unsafe { libc::unlinkat(from, old.as_ptr(), 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
        return Ok(());
    }
    let aside = std::ffi::CString::new([old.to_bytes(), b".swap"].concat())?;
    rename(to, new, to, &aside)?;
    if let Err(error) = rename(from, old, to, new) {
        let _ = rename(to, &aside, to, new);
        return Err(error);
    }
    rename(to, &aside, from, old)
}

#[cfg(unix)]
pub fn replace(
    dir: &Dir,
    _: &Path,
    candidate: &str,
    target: &str,
    swap: bool,
    _: &str,
) -> io::Result<()> {
    use std::{ffi::CString, os::fd::AsRawFd};
    let fd = dir.as_raw_fd();
    rename_at(fd, &CString::new(candidate)?, fd, &CString::new(target)?, swap)
}

#[cfg(windows)]
pub fn replace(
    dir: &Dir,
    parent: &Path,
    candidate: &str,
    target: &str,
    swap: bool,
    backup: &str,
) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, ReplaceFileW, MOVEFILE_WRITE_THROUGH,
    };
    // cap-std performs the non-following traversal. Check the Windows path used
    // by the system replacement APIs against that parent immediately before use.
    if fs::canonicalize(parent)? != parent || !dir.dir_metadata()?.is_dir() {
        return Err(io::Error::new(
            ErrorKind::PermissionDenied,
            "directory changed",
        ));
    }
    let wide = |name: &str| {
        parent
            .join(name)
            .as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let (from, to, backup) = (wide(candidate), wide(target), wide(backup));
    let status = unsafe {
        if swap {
            ReplaceFileW(
                to.as_ptr(),
                from.as_ptr(),
                backup.as_ptr(),
                0,
                std::ptr::null(),
                std::ptr::null(),
            )
        } else {
            MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH)
        }
    };
    if status != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

// Moves one name between two already opened directories. Never replaces an existing target.
#[cfg(unix)]
pub fn relocate(
    from: &Dir,
    _: &Path,
    source: &str,
    to: &Dir,
    _: &Path,
    target: &str,
) -> io::Result<()> {
    use std::{ffi::CString, os::fd::AsRawFd};
    rename_at(
        from.as_raw_fd(),
        &CString::new(source)?,
        to.as_raw_fd(),
        &CString::new(target)?,
        false,
    )
}

#[cfg(windows)]
pub fn relocate(
    from: &Dir,
    from_path: &Path,
    source: &str,
    to: &Dir,
    to_path: &Path,
    target: &str,
) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    for (dir, path) in [(from, from_path), (to, to_path)] {
        if fs::canonicalize(path)? != path || !dir.dir_metadata()?.is_dir() {
            return Err(io::Error::new(
                ErrorKind::PermissionDenied,
                "directory changed",
            ));
        }
    }
    let wide = |path: PathBuf| path.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let (old, new) = (wide(from_path.join(source)), wide(to_path.join(target)));
    // Without MOVEFILE_REPLACE_EXISTING an existing target makes the call fail.
    if unsafe { MoveFileExW(old.as_ptr(), new.as_ptr(), MOVEFILE_WRITE_THROUGH) } != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

pub fn prepare_json(path: &Path, value: &impl Serialize) -> Result<(tempfile::NamedTempFile, Dir)> {
    let parent = path
        .parent()
        .ok_or_else(|| Error::new("path", "error.invalidAppDataPath"))?;
    fs::create_dir_all(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    {
        let mut writer = BufWriter::new(&mut temp);
        serde_json::to_writer(&mut writer, value).map_err(io::Error::other)?;
        writer.flush().map_err(io::Error::other)?;
    }
    temp.as_file().sync_all()?;
    Ok((temp, root_handle(parent)?))
}

pub fn atomic_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let (temp, parent) = prepare_json(path, value)?;
    temp.persist(path).map_err(|error| error.error)?;
    sync_dir(&parent)?;
    Ok(())
}

pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    let mut file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let unreadable = || Error::new("record", "error.recoveryRecordUnreadable");
    let size = file.metadata().map_or(u64::MAX, |meta| meta.len());
    // Parse ordinary recovery records directly from their bytes. Keep streaming large
    // records and consume the entire file even when another process grows it mid-read.
    let decoded = if size <= 1024 * 1024 {
        let mut bytes = Vec::with_capacity(size as usize + 1);
        (&mut file).take(size + 1).read_to_end(&mut bytes).map_err(|_| unreadable())?;
        if bytes.len() as u64 <= size {
            serde_json::from_slice(&bytes)
        } else {
            serde_json::from_reader(io::BufReader::new(bytes.as_slice().chain(file)))
        }
    } else {
        serde_json::from_reader(io::BufReader::new(file))
    };
    decoded.map(Some).map_err(|_| unreadable())
}

/// Moves an unreadable record aside so the app can start over without destroying it.
pub fn quarantine(path: &Path) -> Result<()> {
    let parent = fs::canonicalize(path.parent().ok_or_else(|| {
        Error::new("path", "error.invalidAppDataPath")
    })?)?;
    let name = path.file_name().and_then(|name| name.to_str()).ok_or_else(|| {
        Error::new("path", "error.invalidAppDataPath")
    })?;
    let dir = root_handle(&parent)?;
    match relocate(&dir, &parent, name, &dir, &parent, &format!("{name}.corrupt")) {
        Ok(()) => (),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {
            let aside = format!("{name}.{}.corrupt", Uuid::new_v4());
            relocate(&dir, &parent, name, &dir, &parent, &aside)?;
        }
        Err(error) => return Err(error.into()),
    }
    sync_dir(&dir)?;
    Ok(())
}

/// Reads a record the app can rebuild. A damaged one is set aside instead of blocking the app.
pub fn read_json_or_default<T: serde::de::DeserializeOwned + Default>(path: &Path) -> Result<T> {
    match read_json(path) {
        Ok(value) => Ok(value.unwrap_or_default()),
        Err(error) if error.code == "record" => {
            quarantine(path)?;
            Ok(T::default())
        }
        Err(error) => Err(error),
    }
}

pub struct Entry {
    pub path: String,
    pub is_dir: bool,
}

pub fn entries(dir: &Dir, parent: &str) -> Result<(Vec<Entry>, u32)> {
    let mut result = Vec::new();
    let mut skipped = 0;
    for entry in dir.entries()? {
        let Ok(entry) = entry else {
            skipped += 1;
            continue;
        };
        let Ok(name) = entry.file_name().into_string() else {
            skipped += 1;
            continue;
        };
        if !eligible_name(&name) {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            skipped += 1;
            continue;
        };
        if kind.is_dir() || (kind.is_file() && markdown_name(&name)) {
            result.push(Entry {
                path: join(parent, &name),
                is_dir: kind.is_dir(),
            });
        }
    }
    result.sort_by(|a, b| a.path.cmp(&b.path));
    Ok((result, skipped))
}

pub fn lock_directory(data: &Path, identity: &str) -> Result<Option<fs::File>> {
    let directory = data.join("locks");
    fs::create_dir_all(&directory)?;
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(directory.join(hash(identity.as_bytes())))?;
    match fs2::FileExt::try_lock_exclusive(&file) {
        Ok(()) => Ok(Some(file)),
        // Windows reports a lock violation, which Rust does not classify as WouldBlock.
        Err(error) if error.raw_os_error() == fs2::lock_contended_error().raw_os_error() => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub fn checked_absolute(root_path: &Path, relative: &str) -> Result<PathBuf> {
    validate_path(relative)?;
    let path = root_path.join(relative);
    if fs::canonicalize(&path)? != path {
        return Err(Error::new("permission", "error.filePathChanged"));
    }
    Ok(path)
}

pub fn checked_directory(root: &Dir, root_path: &Path, relative: &str) -> Result<PathBuf> {
    let directory = dir_at(root, relative)?;
    let path = root_path.join(relative);
    if fs::canonicalize(&path)? != path
        || directory_identity(&directory, &path)? != directory_identity(&root_handle(&path)?, &path)?
    {
        return Err(Error::new("permission", "error.folderPathChanged"));
    }
    Ok(path)
}

/// Moves a file or folder to the system trash.
pub fn to_trash(path: &Path) -> Result<()> {
    #[cfg(target_os = "macos")]
    let result = {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut trash = trash::TrashContext::new();
        // The default drives Finder through osascript, which needs an automation permission.
        trash.set_delete_method(DeleteMethod::NsFileManager);
        trash.delete(path)
    };
    #[cfg(not(target_os = "macos"))]
    let result = trash::delete(path);
    result.map_err(|_| Error::new("trash", "error.trashUnavailable"))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{ffi::CString, os::fd::AsRawFd};

    #[test]
    fn plain_renames_match_the_atomic_ones() {
        let run = tempfile::tempdir().unwrap();
        let dir = root_handle(run.path()).unwrap();
        let fd = dir.as_raw_fd();
        let name = |text: &str| CString::new(text).unwrap();
        let read = |file: &str| fs::read_to_string(run.path().join(file)).unwrap();
        fs::write(run.path().join("笔记.md"), "旧").unwrap();
        fs::write(run.path().join(".candidate"), "新").unwrap();

        // An exclusive move refuses an occupied name and leaves both files alone.
        let refused = rename_plain(fd, &name(".candidate"), fd, &name("笔记.md"), false);
        assert_eq!(refused.unwrap_err().kind(), ErrorKind::AlreadyExists);
        assert_eq!((read("笔记.md"), read(".candidate")), ("旧".into(), "新".into()));

        // A swap leaves the old file under the candidate name, as the atomic exchange does.
        rename_plain(fd, &name(".candidate"), fd, &name("笔记.md"), true).unwrap();
        assert_eq!((read("笔记.md"), read(".candidate")), ("新".into(), "旧".into()));
        assert!(!run.path().join(".candidate.swap").exists());

        // A failed swap puts the target back.
        assert!(rename_plain(fd, &name(".missing"), fd, &name("笔记.md"), true).is_err());
        assert_eq!(read("笔记.md"), "新");

        rename_plain(fd, &name(".candidate"), fd, &name("另一篇.md"), false).unwrap();
        assert_eq!(read("另一篇.md"), "旧");
    }
}
