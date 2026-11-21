use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, File, Metadata, OpenOptions},
};
use serde::Serialize;
use std::{
    fs,
    io::{self, ErrorKind, Read},
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Error {
    pub code: &'static str,
    pub message: String,
}

impl Error {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new("conflict", message)
    }
}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        let (code, message) = match e.kind() {
            ErrorKind::NotFound => ("missing", "文件或文件夹已移动"),
            ErrorKind::PermissionDenied => ("permission", "没有访问权限"),
            ErrorKind::AlreadyExists => ("exists", "同名项目已存在"),
            _ => ("io", "磁盘操作未完成"),
        };
        Self::new(code, format!("{message}（{e}）"))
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
        Err(Error::new("path", "请选择笔记库内的普通文件"))
    }
}

pub fn validate_note(path: &str) -> Result<()> {
    validate_path(path)?;
    if markdown_name(path) {
        Ok(())
    } else {
        Err(Error::new("path", "请选择 Markdown 文件"))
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
    normal_metadata(dir, name)?;
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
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
    open_file(dir, name)?
        .take(limit + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(Error::new("size", "文件超过打开上限"));
    }
    Ok(bytes)
}

pub fn hash(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

pub fn revision(dir: &Dir, name: &str) -> Result<Option<String>> {
    let mut file = match open_file(dir, name) {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let mut hasher = blake3::Hasher::new();
    let mut bytes = [0; 32 * 1024];
    loop {
        let size = file.read(&mut bytes)?;
        if size == 0 {
            break;
        }
        hasher.update(&bytes[..size]);
    }
    Ok(Some(hasher.finalize().to_hex().to_string()))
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
pub fn directory_identity(_: &Dir, path: &Path) -> io::Result<String> {
    Ok(path.to_string_lossy().to_lowercase())
}

pub fn hidden_name(id: Uuid, kind: &str) -> String {
    format!(".nolora-{id}.{kind}")
}

// The two names are single components in an already opened directory.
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
    let from = CString::new(candidate)?;
    let to = CString::new(target)?;
    let fd = dir.as_raw_fd();
    #[cfg(target_os = "macos")]
    let status = unsafe {
        let flags = if swap {
            libc::RENAME_SWAP
        } else {
            libc::RENAME_EXCL
        };
        libc::renameatx_np(fd, from.as_ptr(), fd, to.as_ptr(), flags)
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
            fd,
            from.as_ptr(),
            fd,
            to.as_ptr(),
            flags,
        )
    };
    if status == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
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

pub fn atomic_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| Error::new("path", "应用数据路径无效"))?;
    fs::create_dir_all(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(&mut temp, value).map_err(io::Error::other)?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|error| error.error)?;
    sync_dir(&root_handle(parent)?)?;
    Ok(())
}

pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    match fs::File::open(path) {
        Ok(file) => serde_json::from_reader(std::io::BufReader::new(file))
            .map(Some)
            .map_err(|_| Error::new("record", "恢复记录无法读取，原件已保留")),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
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
        Err(e) if e.kind() == ErrorKind::WouldBlock => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub fn checked_absolute(root_path: &Path, relative: &str) -> Result<PathBuf> {
    validate_path(relative)?;
    let path = root_path.join(relative);
    if fs::canonicalize(&path)? != path {
        return Err(Error::new("permission", "文件路径已改变"));
    }
    Ok(path)
}

pub fn checked_directory(root: &Dir, root_path: &Path, relative: &str) -> Result<PathBuf> {
    let directory = dir_at(root, relative)?;
    let path = root_path.join(relative);
    if fs::canonicalize(&path)? != path
        || directory_identity(&directory, &path)? != directory_identity(&root_handle(&path)?, &path)?
    {
        return Err(Error::new("permission", "文件夹路径已改变"));
    }
    Ok(path)
}
