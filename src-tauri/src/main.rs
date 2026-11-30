#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backup;
#[cfg(target_os = "macos")]
mod catalog_versions;
mod commands;
mod documents;
mod files;
#[cfg(target_os = "macos")]
mod frame_rate;
mod history;
mod library;
mod locale;
mod markdown;
mod relations;
mod search;
#[cfg(test)]
mod tests;
mod updater;

fn main() {
    #[cfg(target_os = "macos")]
    frame_rate::follow_display_refresh_rate();
    commands::run();
}
