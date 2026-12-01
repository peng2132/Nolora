use crate::files::{basename, join, parent_path, Error, Result};
use pulldown_cmark::{html, CowStr, Event, LinkType, Options, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

const OPTIONS: Options = Options::ENABLE_TABLES
    .union(Options::ENABLE_TASKLISTS)
    .union(Options::ENABLE_STRIKETHROUGH)
    .union(Options::ENABLE_FOOTNOTES)
    .union(Options::ENABLE_MATH)
    .union(Options::ENABLE_YAML_STYLE_METADATA_BLOCKS)
    .union(Options::ENABLE_WIKILINKS);

/// Number of lines in the leading YAML block, including both delimiters.
pub(crate) fn front_matter_lines(text: &str) -> u64 {
    if text.starts_with("---") {
        if let Some((Event::Start(Tag::MetadataBlock(_)), range)) =
            Parser::new_ext(text, OPTIONS).into_offset_iter().next()
        {
            return text[..range.end].bytes().filter(|&byte| byte == b'\n').count() as u64 + 1;
        }
    }
    0
}

#[cfg(test)]
mod invariant_tests {
    use super::*;

    #[test]
    fn inline_tags_include_combining_marks_and_yaml_duplicates_do_not_consume_the_limit() {
        let zeros = "  - same\n".repeat(64);
        let source = format!("---\ntags:\n{zeros}  - distinct\n---\n#cafe\u{301} #東京\n");
        assert_eq!(parse_structure(&source).tags, ["café", "distinct", "same", "東京"]);
    }

    #[test]
    fn nested_image_uses_the_outer_destination_and_complete_alt_text() {
        let html = render("![start ![inner](inner.png) end](outer.png) tail");
        assert!(html.contains("data-asset=\"outer.png\" alt=\"start inner end\""));
        assert!(!html.contains("inner.png"));
        assert!(html.contains(" tail"));
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub target: String,
    pub wiki: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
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

/// Collects the `#tag`s written in one run of prose. A tag starts at the beginning of a line or
/// after white space and runs over letters, digits, `_`, `-` and `/`; a bare number is not one.
fn inline_tags(source: &str, range: std::ops::Range<usize>, line_start: bool, tags: &mut Vec<String>) {
    let Some(prose) = source.get(range.clone()) else {
        return;
    };
    for (offset, _) in prose.match_indices('#') {
        let at = range.start + offset;
        let allowed = match source[..at].chars().next_back() {
            None => true,
            Some('\\') => false,
            Some(before) if before.is_whitespace() => true,
            Some(_) => offset == 0 && line_start,
        };
        // The source is read past the run on purpose: `_` and `-` can split one word into several.
        let name = &source[at + 1..];
        if !allowed || tags.len() >= 256 || name.starts_with(is_combining_mark) {
            continue;
        }
        let tag: String = name
            .chars()
            .take_while(|c| c.is_alphanumeric() || is_combining_mark(*c) || matches!(c, '_' | '-' | '/'))
            .nfc()
            .take(96)
            .collect();
        let tag = tag.trim_end_matches('/');
        if tag.chars().any(|c| !c.is_numeric()) {
            tags.push(tag.to_owned());
        }
    }
}

pub fn parse_structure(text: &str) -> Structure {
    let mut structure = Structure::default();
    let (mut heading, mut metadata) = (false, false);
    let mut title = String::new();
    // Tags are read where prose is: not in code, link or image text, front matter or raw HTML.
    let (mut code, mut linked, mut line_start) = (false, 0u32, true);
    let mut tags = Vec::new();
    for (event, range) in Parser::new_ext(text, OPTIONS).into_offset_iter() {
        match &event {
            Event::Text(_) if !metadata && !code && linked == 0 => {
                inline_tags(text, range, line_start, &mut tags)
            }
            Event::Start(Tag::CodeBlock(_)) => code = true,
            Event::End(TagEnd::CodeBlock) => code = false,
            Event::Start(Tag::Link { .. } | Tag::Image { .. }) => linked += 1,
            Event::End(TagEnd::Link | TagEnd::Image) => linked = linked.saturating_sub(1),
            _ => (),
        }
        line_start = match &event {
            Event::SoftBreak | Event::HardBreak => true,
            Event::Start(Tag::Emphasis | Tag::Strong | Tag::Strikethrough | Tag::Link { .. })
            | Event::Start(Tag::Image { .. })
            | Event::End(TagEnd::Emphasis | TagEnd::Strong | TagEnd::Strikethrough)
            | Event::End(TagEnd::Link | TagEnd::Image) => false,
            Event::Start(_) | Event::End(_) => true,
            _ => false,
        };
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
                    let mut seen = HashSet::new();
                    structure.tags = tags
                        .into_iter()
                        .map(|tag| {
                            tag.trim()
                                .trim_start_matches('#')
                                .nfc()
                                .take(96)
                                .collect::<String>()
                        })
                        .filter(|tag| !tag.is_empty() && seen.insert(tag.clone()))
                        .take(64)
                        .collect();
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
    structure.tags.extend(tags);
    structure.tags.sort();
    structure.tags.dedup();
    structure.tags.truncate(128);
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
        .map_err(|_| Error::new("path", "error.invalidLinkPath"))?;
    let mut path: Vec<&str> = parent_path(source)
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    for part in decoded.split('/') {
        match part {
            "." => (),
            ".." if path.pop().is_some() => (),
            _ if crate::files::eligible_name(part) => path.push(part),
            _ => return Err(Error::new("path", "error.linkOutsideLibrary")),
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
        [] => Err(Error::new("missing", "error.linkTargetMissing").with_param("name", basename(raw))),
        _ => Err(Error::new("ambiguous", "error.ambiguousLink").with_param("name", basename(raw))),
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
    let mut image: Option<(String, String, usize)> = None;
    let mut metadata = false;
    for event in Parser::new_ext(text, OPTIONS) {
        if let Some((target, alt, depth)) = &mut image {
            match event {
                Event::Start(Tag::Image { .. }) => *depth += 1,
                Event::End(TagEnd::Image) if *depth > 1 => *depth -= 1,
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
                Event::SoftBreak | Event::HardBreak => alt.push(' '),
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
                image = Some((dest_url.into_string(), String::new(), 1))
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
            Event::InlineMath(tex) => events.push(Event::Html(CowStr::from(format!(
                "<span class=\"math-inline\" data-math=\"{}\"></span>",
                escape(&tex)
            )))),
            Event::DisplayMath(tex) => events.push(Event::Html(CowStr::from(format!(
                "<div class=\"math-block\" data-math=\"{}\"></div>",
                escape(&tex)
            )))),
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

pub fn validated_raster(data: &[u8]) -> Option<&'static str> {
    const MAX_DIMENSION: u32 = 16_384;
    let mime = image_format(data)
        .or_else(|| data.starts_with(b"BM").then_some("image/bmp"))?;
    if mime == "image/avif" {
        let mut limits = oxideav_avif::DecodeOptions::default();
        limits.max_pixels = Some(64 * 1024 * 1024);
        oxideav_avif::decode_with(data, &limits).ok()?;
    } else {
        let format = image::ImageFormat::from_mime_type(mime)?;
        let mut reader = image::ImageReader::with_format(std::io::Cursor::new(data), format);
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(MAX_DIMENSION);
        limits.max_image_height = Some(MAX_DIMENSION);
        reader.limits(limits);
        reader.decode().ok()?;
    }
    Some(mime)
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
