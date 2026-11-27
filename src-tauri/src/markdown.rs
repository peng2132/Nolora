use crate::files::{basename, join, parent_path, Error, Result};
use pulldown_cmark::{html, CowStr, Event, LinkType, Options, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

const OPTIONS: Options = Options::ENABLE_TABLES
    .union(Options::ENABLE_TASKLISTS)
    .union(Options::ENABLE_STRIKETHROUGH)
    .union(Options::ENABLE_FOOTNOTES)
    .union(Options::ENABLE_YAML_STYLE_METADATA_BLOCKS)
    .union(Options::ENABLE_WIKILINKS);

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub target: String,
    pub wiki: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Structure {
    pub title: String,
    pub tags: Vec<String>,
    pub links: Vec<Link>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Tags {
    Single(String),
    Many(Vec<String>),
}

#[derive(Default, Deserialize)]
struct Frontmatter {
    title: Option<String>,
    tags: Option<Tags>,
}

pub fn parse_structure(text: &str) -> Structure {
    let mut structure = Structure::default();
    let (mut heading, mut metadata) = (false, false);
    let mut title = String::new();
    for event in Parser::new_ext(text, OPTIONS) {
        match event {
            Event::Start(Tag::MetadataBlock(_)) => metadata = true,
            Event::End(TagEnd::MetadataBlock(_)) => metadata = false,
            Event::Text(value) if metadata => {
                if let Ok(frontmatter) = serde_yaml_ng::from_str::<Frontmatter>(&value) {
                    structure.title = frontmatter
                        .title
                        .unwrap_or_default()
                        .trim()
                        .chars()
                        .take(180)
                        .collect();
                    let tags = match frontmatter.tags {
                        Some(Tags::Single(tag)) => vec![tag],
                        Some(Tags::Many(tags)) => tags,
                        None => vec![],
                    };
                    structure.tags = tags
                        .into_iter()
                        .map(|tag| {
                            tag.trim()
                                .trim_start_matches('#')
                                .nfc()
                                .take(96)
                                .collect::<String>()
                        })
                        .filter(|tag| !tag.is_empty())
                        .take(64)
                        .collect();
                    structure.tags.sort();
                    structure.tags.dedup();
                }
            }
            Event::Start(Tag::Heading { .. }) if title.is_empty() => heading = true,
            Event::End(TagEnd::Heading(_)) => heading = false,
            Event::Text(value) | Event::Code(value) if heading => {
                title.extend(
                    value
                        .chars()
                        .take(180usize.saturating_sub(title.chars().count())),
                );
            }
            Event::Start(Tag::Link {
                dest_url,
                link_type,
                ..
            }) if structure.links.len() < 4096 => {
                structure.links.push(Link {
                    target: dest_url.into_string(),
                    wiki: matches!(link_type, LinkType::WikiLink { .. }),
                });
            }
            _ => (),
        }
    }
    if structure.title.is_empty() {
        structure.title = title.trim().to_owned();
    }
    structure
}

pub fn note_name(path: &str) -> &str {
    let name = basename(path);
    name.rsplit_once('.').map_or(name, |(stem, _)| stem)
}

pub fn external_url(target: &str) -> bool {
    url::Url::parse(target).is_ok_and(|url| matches!(url.scheme(), "https" | "http" | "mailto"))
}

pub fn relative_target(source: &str, target: &str) -> Result<String> {
    let target = target.split(['#', '?']).next().unwrap_or("");
    let decoded = percent_encoding::percent_decode_str(target)
        .decode_utf8()
        .map_err(|_| Error::new("path", "链接路径无效"))?;
    let mut path: Vec<&str> = parent_path(source)
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    for part in decoded.split('/') {
        match part {
            "." => (),
            ".." if path.pop().is_some() => (),
            _ if crate::files::eligible_name(part) => path.push(part),
            _ => return Err(Error::new("path", "链接不在当前笔记库内")),
        }
    }
    Ok(path.join("/"))
}

pub fn link_path<'a>(
    source: &str,
    link: &Link,
    mut candidates: impl Iterator<Item = &'a str>,
) -> Result<String> {
    let (name_with_extension, wiki_name) = link_target(source, link)?;
    let raw = link.target.split('#').next().unwrap_or("");
    if raw.is_empty() {
        return Ok(name_with_extension);
    }
    let relative_nfc: String = name_with_extension.nfc().collect();
    let mut relative_matches = Vec::new();
    let mut name_matches = Vec::new();
    for candidate in candidates.by_ref() {
        if candidate == name_with_extension {
            return Ok(candidate.to_owned());
        }
        if candidate.nfc().eq(relative_nfc.chars()) {
            relative_matches.push(candidate);
        }
        if wiki_name.as_ref().is_some_and(|name| {
            basename(candidate).nfc().eq(name.chars()) || note_name(candidate).nfc().eq(name.chars())
        }) {
            name_matches.push(candidate);
        }
    }
    let matches = if relative_matches.is_empty() {
        name_matches
    } else {
        relative_matches
    };
    match matches.as_slice() {
        [path] => Ok((*path).to_owned()),
        [] => Err(Error::new(
            "missing",
            format!("找不到「{}」", basename(raw)),
        )),
        _ => Err(Error::new(
            "ambiguous",
            format!("有多篇笔记名为「{}」", basename(raw)),
        )),
    }
}

pub fn link_target(source: &str, link: &Link) -> Result<(String, Option<String>)> {
    let raw = link.target.split('#').next().unwrap_or("");
    if raw.is_empty() {
        return Ok((source.to_owned(), None));
    }
    let mut path = relative_target(source, raw)?;
    let wiki_name = (link.wiki && !raw.contains('/')).then(|| basename(&path).nfc().collect());
    if !crate::files::markdown_name(&path) {
        path.push_str(".md");
    }
    Ok((path, wiki_name))
}

pub fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

pub fn render(text: &str) -> String {
    let mut events = Vec::new();
    let mut image: Option<(String, String)> = None;
    let mut metadata = false;
    for event in Parser::new_ext(text, OPTIONS) {
        if let Some((target, alt)) = &mut image {
            match event {
                Event::End(TagEnd::Image) => {
                    let is_http = url::Url::parse(target)
                        .is_ok_and(|url| matches!(url.scheme(), "https" | "http"));
                    let html = if is_http {
                        format!(
                            "<img data-asset=\"{}\" alt=\"{}\" loading=\"lazy\">",
                            escape(target),
                            escape(alt)
                        )
                    } else if external_url(target) {
                        format!(
                            "<a class=\"remote-image\" data-link=\"{}\">{}</a>",
                            escape(target),
                            escape(alt)
                        )
                    } else {
                        format!(
                            "<img data-asset=\"{}\" alt=\"{}\" loading=\"lazy\">",
                            escape(target),
                            escape(alt)
                        )
                    };
                    events.push(Event::Html(CowStr::from(html)));
                    image = None;
                }
                Event::Text(value) | Event::Code(value) => alt.push_str(&value),
                _ => (),
            }
            continue;
        }
        match event {
            Event::Start(Tag::MetadataBlock(_)) => metadata = true,
            Event::End(TagEnd::MetadataBlock(_)) => metadata = false,
            _ if metadata => (),
            Event::Html(raw) | Event::InlineHtml(raw) => events.push(Event::Text(raw)),
            Event::Start(Tag::Image { dest_url, .. }) => {
                image = Some((dest_url.into_string(), String::new()))
            }
            Event::Start(Tag::Link {
                dest_url,
                link_type,
                ..
            }) => {
                let wiki = matches!(link_type, LinkType::WikiLink { .. });
                events.push(Event::Html(CowStr::from(format!(
                    "<a href=\"#\" data-link=\"{}\" data-wiki=\"{wiki}\">",
                    escape(&dest_url)
                ))));
            }
            Event::End(TagEnd::Link) => events.push(Event::InlineHtml(CowStr::from("</a>"))),
            other => events.push(other),
        }
    }
    let mut output = String::new();
    html::push_html(&mut output, events.into_iter());
    output
}

pub fn suggested_link(source: &str, raw: &str) -> Result<String> {
    let path = relative_target(source, raw)?;
    if crate::files::markdown_name(&path) {
        Ok(path)
    } else {
        Ok(join(parent_path(&path), &format!("{}.md", basename(&path))))
    }
}

pub fn image_format(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if data.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if data.get(4..12) == Some(b"ftypavif") {
        Some("image/avif")
    } else {
        None
    }
}

pub fn image_extension(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/avif" => "avif",
        _ => "bin",
    }
}
