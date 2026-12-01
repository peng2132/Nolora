import { useMemo } from 'react';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useLocale } from './i18n/use-locale';
import { t } from './i18n';

/** Selects the language from the two release-note sections included in the update manifest. */
function releaseNotes(body: string, chinese: boolean) {
  const headings = [...body.matchAll(/^##[ \t]+(.+?)[ \t]*\r?$/gm)];
  let zh = '', en = '';
  for (const [index, heading] of headings.entries()) {
    const title = heading[1].toLowerCase();
    if (title !== '更新内容' && title !== "what's new") continue;
    const text = body.slice(heading.index + heading[0].length, headings[index + 1]?.index).trim();
    if (title === '更新内容') zh = text;
    else en = text;
  }
  return (chinese ? zh || en : en || zh) || body.trim();
}

export function UpdateNotes({ body }: { body: string }) {
  const locale = useLocale();
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(releaseNotes(body, locale.startsWith('zh-')), { async: false }), {
    ALLOWED_TAGS: ['p', 'ul', 'ol', 'li', 'strong', 'em', 'code', 'pre', 'blockquote', 'h2', 'h3', 'h4', 'br', 'hr'],
    ALLOWED_ATTR: [],
  }), [body, locale]);
  return <div className="update-notes-body" role="region" aria-label={t('update.releaseNotes')} tabIndex={0}
    dangerouslySetInnerHTML={{ __html: html }} />;
}
