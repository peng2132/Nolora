//! WebKit paces page rendering near 60 fps unless told otherwise, so on a 120 Hz or 144 Hz display
//! every scroll-driven and script-driven animation in the window ran at half the screen's rate
//! (measured: 57 fps on a 144 Hz display, 113 fps with the preference off). The preference is read
//! only when a web view is created, and Tauri creates its web view itself, so the creation call is
//! wrapped here to turn the preference off first. Everything is looked up at run time and skipped
//! when WebKit does not offer it, in which case the web view is created exactly as before.

use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{msg_send, sel};
use std::{ffi::CStr, sync::OnceLock};

#[repr(C)]
#[derive(Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

type Init = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, Rect, *mut AnyObject) -> *mut AnyObject;

static ORIGINAL: OnceLock<Init> = OnceLock::new();
const FEATURE: &[u8] = b"PreferPageRenderingUpdatesNear60FPSEnabled";

unsafe extern "C-unwind" fn init(
    this: *mut AnyObject,
    cmd: Sel,
    frame: Rect,
    configuration: *mut AnyObject,
) -> *mut AnyObject {
    if let Some(configuration) = configuration.as_ref() {
        follow_display(configuration);
    }
    let original = ORIGINAL.get().expect("set before the method was replaced");
    original(this, cmd, frame, configuration)
}

unsafe fn follow_display(configuration: &AnyObject) {
    let Some(preferences_class) = AnyClass::get(c"WKPreferences") else {
        return;
    };
    let listed: bool = msg_send![preferences_class, respondsToSelector: sel!(_features)];
    if !listed {
        return;
    }
    let preferences: *mut AnyObject = msg_send![configuration, preferences];
    let Some(preferences) = preferences.as_ref() else {
        return;
    };
    let settable: bool = msg_send![preferences, respondsToSelector: sel!(_setEnabled:forFeature:)];
    if !settable {
        return;
    }
    let features: *mut AnyObject = msg_send![preferences_class, _features];
    let Some(features) = features.as_ref() else {
        return;
    };
    let count: usize = msg_send![features, count];
    for index in 0..count {
        let feature: *mut AnyObject = msg_send![features, objectAtIndex: index];
        let Some(feature) = feature.as_ref() else {
            continue;
        };
        let key: *mut AnyObject = msg_send![feature, key];
        let Some(key) = key.as_ref() else { continue };
        let name: *const std::ffi::c_char = msg_send![key, UTF8String];
        if !name.is_null() && CStr::from_ptr(name).to_bytes() == FEATURE {
            let _: () = msg_send![preferences, _setEnabled: false, forFeature: feature];
            return;
        }
    }
}

/// Lets web views created from now on render at the display's refresh rate. Call before any window exists.
pub fn follow_display_refresh_rate() {
    unsafe {
        let Some(class) = AnyClass::get(c"WKWebView") else {
            return;
        };
        let Some(method) = class.instance_method(sel!(initWithFrame:configuration:)) else {
            return;
        };
        let original: Init = std::mem::transmute::<Imp, Init>(method.implementation());
        if ORIGINAL.set(original).is_ok() {
            method.set_implementation(std::mem::transmute::<Init, Imp>(init));
        }
    }
}
