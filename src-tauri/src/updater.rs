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
pub(crate) fn update_info(app: AppHandle) -> Option<UpdateInfo> {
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
        match msi_update_target(&app) {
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
fn msi_update_target(app: &AppHandle) -> Option<&'static str> {
    use std::path::Path;
    use windows_sys::Win32::{
        Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS},
        System::ApplicationInstallationAndServicing::{
            MsiEnumRelatedProductsW, INSTALLPROPERTY_INSTALLEDLANGUAGE,
            INSTALLPROPERTY_INSTALLLOCATION,
        },
    };

    let upgrade_code = app.config().bundle.windows.wix.as_ref()?.upgrade_code?;
    let upgrade_code: Vec<_> = format!("{{{upgrade_code}}}")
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
        let language = msi_property(&product, INSTALLPROPERTY_INSTALLEDLANGUAGE)?;
        target = Some(match language.to_str()? {
            "1033" => "windows-x86_64-msi-en-US",
            "2052" => "windows-x86_64-msi-zh-CN",
            _ => return None,
        });
    }
    target
}

#[cfg(windows)]
fn msi_property(
    product: &[u16; 39],
    property: windows_sys::core::PCWSTR,
) -> Option<std::ffi::OsString> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt, ptr};
    use windows_sys::Win32::{
        Foundation::{ERROR_MORE_DATA, ERROR_SUCCESS},
        System::ApplicationInstallationAndServicing::MsiGetProductInfoW,
    };

    let mut len = 0;
    let status =
        unsafe { MsiGetProductInfoW(product.as_ptr(), property, ptr::null_mut(), &mut len) };
    if !matches!(status, ERROR_SUCCESS | ERROR_MORE_DATA) || len == 0 {
        return None;
    }
    len += 1;
    let mut value = vec![0; len as usize];
    let status =
        unsafe { MsiGetProductInfoW(product.as_ptr(), property, value.as_mut_ptr(), &mut len) };
    (status == ERROR_SUCCESS).then(|| OsString::from_wide(&value[..len as usize]))
}
