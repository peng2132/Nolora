use serde::Serialize;
use tauri::{utils::config::BundleType, AppHandle};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateInfo {
    version: String,
    target: Option<&'static str>,
    manual_install: bool,
    restart_after_install: bool,
}

#[tauri::command]
pub(crate) async fn update_info(app: AppHandle) -> Option<UpdateInfo> {
    let updater = app.config().plugins.0.get("updater")?;
    if updater.get("pubkey")?.as_str()?.trim().is_empty() {
        return None;
    }
    let bundle = tauri::utils::platform::bundle_type()?;
    if !matches!(
        (std::env::consts::ARCH, &bundle),
        ("aarch64", BundleType::App)
            | (
                "x86_64",
                BundleType::Nsis | BundleType::Msi | BundleType::AppImage | BundleType::Deb
            )
    ) {
        return None;
    }

    #[cfg(windows)]
    let (target, manual_install) = if bundle == BundleType::Msi {
        match tauri::async_runtime::spawn_blocking(msi_update_target)
            .await
            .ok()
            .flatten()
        {
            Some(target) => (Some(target), false),
            None => (Some("windows-x86_64-msi-en-US"), true),
        }
    } else {
        (None, false)
    };
    #[cfg(not(windows))]
    let (target, manual_install) = (None, false);

    Some(UpdateInfo {
        version: app.package_info().version.to_string(),
        target,
        manual_install,
        restart_after_install: !cfg!(windows),
    })
}

#[cfg(windows)]
fn msi_update_target() -> Option<&'static str> {
    use std::path::Path;
    use windows_sys::Win32::{
        Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS},
        System::ApplicationInstallationAndServicing::{
            MsiEnumRelatedProductsW, INSTALLPROPERTY_INSTALLLOCATION,
        },
    };

    let upgrade_code: Vec<_> = env!("NOLORA_MSI_UPGRADE_CODE")
        .encode_utf16()
        .chain([0])
        .collect();
    let installed_at = std::env::current_exe()
        .ok()?
        .parent()?
        .canonicalize()
        .ok()?;
    let mut target = None;
    // Match the running copy. MSI major upgrades use the installed product's language.
    for index in 0.. {
        let mut product = [0u16; 39];
        match unsafe {
            MsiEnumRelatedProductsW(upgrade_code.as_ptr(), 0, index, product.as_mut_ptr())
        } {
            ERROR_SUCCESS => (),
            ERROR_NO_MORE_ITEMS => break,
            _ => return None,
        }
        let Some(location) = msi_property(&product, INSTALLPROPERTY_INSTALLLOCATION) else {
            continue;
        };
        if Path::new(&location).canonicalize().ok().as_ref() != Some(&installed_at) {
            continue;
        }
        if target.is_some() {
            return None;
        }
        target = Some(match msi_product_language(&product)? {
            1033 => "windows-x86_64-msi-en-US",
            2052 => "windows-x86_64-msi-zh-CN",
            _ => return None,
        });
    }
    target
}

#[cfg(windows)]
fn msi_product_language(product: &[u16; 39]) -> Option<u16> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::{
        core::w,
        Win32::{
            Foundation::ERROR_SUCCESS,
            System::ApplicationInstallationAndServicing::{
                MsiCloseHandle, MsiDatabaseOpenViewW, MsiOpenDatabaseW, MsiRecordGetInteger,
                MsiViewExecute, MsiViewFetch, INSTALLPROPERTY_LOCALPACKAGE, MSIDBOPEN_READONLY,
                MSIHANDLE,
            },
        },
    };

    struct Handle(MSIHANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe { MsiCloseHandle(self.0) };
        }
    }
    fn handle(open: impl FnOnce(&mut MSIHANDLE) -> u32) -> Option<Handle> {
        let mut id = 0;
        (open(&mut id) == ERROR_SUCCESS).then(|| Handle(id))
    }

    // The registered language can be 0. A read-only database query gets the
    // authored language without starting a competing Windows Installer session.
    let package = msi_property(product, INSTALLPROPERTY_LOCALPACKAGE)?;
    let path: Vec<_> = package.encode_wide().chain([0]).collect();
    let db = handle(|id| unsafe { MsiOpenDatabaseW(path.as_ptr(), MSIDBOPEN_READONLY, id) })?;
    let query = w!("SELECT `Value` FROM `Property` WHERE `Property` = 'ProductLanguage'");
    let view = handle(|id| unsafe { MsiDatabaseOpenViewW(db.0, query, id) })?;
    if unsafe { MsiViewExecute(view.0, 0) } != ERROR_SUCCESS {
        return None;
    }
    let row = handle(|id| unsafe { MsiViewFetch(view.0, id) })?;
    u16::try_from(unsafe { MsiRecordGetInteger(row.0, 1) }).ok()
}

#[cfg(windows)]
fn msi_property(
    product: &[u16; 39],
    property: windows_sys::core::PCWSTR,
) -> Option<std::ffi::OsString> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt, ptr};
    use windows_sys::Win32::{
        Foundation::{ERROR_MORE_DATA, ERROR_SUCCESS},
        System::ApplicationInstallationAndServicing::{
            MsiGetProductInfoExW, MSIINSTALLCONTEXT_MACHINE,
        },
    };

    // Nolora's WiX package is per-machine. The context-specific API returns
    // Windows Installer's cached LocalPackage even if the original file was moved.
    let read = |value, len: &mut u32| unsafe {
        MsiGetProductInfoExW(
            product.as_ptr(),
            ptr::null(),
            MSIINSTALLCONTEXT_MACHINE,
            property,
            value,
            len,
        )
    };
    let mut len = 0;
    let status = read(ptr::null_mut(), &mut len);
    if !matches!(status, ERROR_SUCCESS | ERROR_MORE_DATA) || len == 0 {
        return None;
    }
    len += 1;
    let mut value = vec![0; len as usize];
    let status = read(value.as_mut_ptr(), &mut len);
    (status == ERROR_SUCCESS).then(|| OsString::from_wide(&value[..len as usize]))
}
