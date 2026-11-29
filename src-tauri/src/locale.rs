use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::OnceLock};

pub const PREFERENCE_FILE: &str = "language.json";

macro_rules! locales {
    ($($variant:ident => $id:literal),+ $(,)?) => {
        #[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
        pub enum Locale {
            $(#[serde(rename = $id)] $variant),+
        }

        impl Locale {
            pub fn id(self) -> &'static str {
                match self { $(Self::$variant => $id),+ }
            }

            fn messages(self) -> &'static HashMap<String, String> {
                match self {
                    $(Self::$variant => {
                        static MESSAGES: OnceLock<HashMap<String, String>> = OnceLock::new();
                        MESSAGES.get_or_init(|| serde_json::from_str(include_str!(
                            concat!("../../src/i18n/locales/", $id, ".json")
                        )).expect("validated locale catalog"))
                    }),+
                }
            }
        }
    };
}

locales! {
    ZhCn => "zh-CN",
    ZhHant => "zh-Hant",
    En => "en",
    Ja => "ja",
    Fr => "fr",
    Es => "es",
    De => "de",
}

impl Locale {
    // Native labels are plain text. ICU messages and error parameters are rendered in the WebView.
    pub fn text(self, key: &str) -> &'static str {
        self.messages()
            .get(key)
            .or_else(|| Self::ZhCn.messages().get(key))
            .unwrap_or_else(|| panic!("missing native translation: {key}"))
    }
}

fn match_language(language: &str) -> Option<Locale> {
    let language = language.to_ascii_lowercase();
    let mut subtags = language.split(['-', '_', '.', '@']);
    Some(match subtags.next()? {
        "zh" => match subtags.next() {
            Some("hant" | "tw" | "hk" | "mo") => Locale::ZhHant,
            _ => Locale::ZhCn,
        },
        "en" => Locale::En,
        "ja" => Locale::Ja,
        "fr" => Locale::Fr,
        "es" => Locale::Es,
        "de" => Locale::De,
        _ => return None,
    })
}

pub fn system_locale() -> Locale {
    preferred_languages()
        .iter()
        .find_map(|language| match_language(language))
        .unwrap_or(Locale::En)
}

#[cfg(target_os = "macos")]
fn preferred_languages() -> Vec<String> {
    objc2_foundation::NSLocale::preferredLanguages()
        .to_vec()
        .iter()
        .map(ToString::to_string)
        .collect()
}

#[cfg(target_os = "windows")]
fn preferred_languages() -> Vec<String> {
    use windows_sys::Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME};
    let mut count = 0;
    let mut size = 0;
    // Windows returns a list of UTF-16 strings separated by NULs. Query its required capacity first.
    unsafe {
        if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, std::ptr::null_mut(), &mut size) == 0 {
            return Vec::new();
        }
        let mut languages = vec![0; size as usize];
        if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, languages.as_mut_ptr(), &mut size) == 0 {
            return Vec::new();
        }
        languages.split(|unit| *unit == 0).take(count as usize).map(String::from_utf16_lossy).collect()
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn preferred_languages() -> Vec<String> {
    let mut languages = std::env::var("LANGUAGE").unwrap_or_default()
        .split(':').filter(|part| !part.is_empty()).map(str::to_owned).collect::<Vec<_>>();
    if let Some(language) = ["LC_ALL", "LC_MESSAGES", "LANG"].iter()
        .filter_map(|name| std::env::var(name).ok()).find(|value| !value.is_empty())
    {
        languages.push(language);
    }
    languages
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_tags_match_supported_locales() {
        for (language, expected) in [
            ("zh-Hans-CN", Some(Locale::ZhCn)),
            ("zh-Hant-HK", Some(Locale::ZhHant)),
            ("zh_TW.UTF-8", Some(Locale::ZhHant)),
            ("en-GB", Some(Locale::En)),
            ("es-419", Some(Locale::Es)),
            ("fr-CA", Some(Locale::Fr)),
            ("de-DE", Some(Locale::De)),
            ("ja-JP", Some(Locale::Ja)),
            ("ko-KR", None),
        ] {
            assert_eq!(match_language(language), expected, "{language}");
        }
    }
}
