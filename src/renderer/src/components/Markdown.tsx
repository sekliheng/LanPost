import DOMPurify from 'dompurify';
import { useMemo } from 'react';
import { renderMarkdown, requestIdOf } from '../../../shared/markdown.ts';
import { openLinkFromDocument, openRecord } from '../lib/actions.ts';
import { useReady } from '../stores/data.ts';

const tags = [
  ...['a', 'blockquote', 'br', 'code', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'li'],
  ...['ol', 'p', 'pre', 's', 'span', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul'],
];

/** The text can come from other people, so only plain formatting gets through. */
const clean = (html: string): string =>
  DOMPurify.sanitize(html, {
    ALLOWED_TAGS: tags,
    ALLOWED_ATTR: ['href', 'title', 'class', 'start'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:https?|request):/i,
  });

/** Shows Markdown. Links never leave the app without a question. */
export function Markdown({ text, projectId }: { text: string; projectId: string | null }) {
  const requests = useReady((s) => s.requests);
  const html = useMemo(
    () =>
      clean(
        renderMarkdown(
          text,
          (id) => projectId !== null && requests.get(id)?.projectId === projectId,
        ),
      ),
    [text, requests, projectId],
  );
  return (
    <div
      className="markdown select-text"
      onClick={(event) => {
        const link = (event.target as Element).closest('a');
        if (!link) return;
        event.preventDefault();
        const href = link.getAttribute('href') ?? '';
        const id = requestIdOf(href);
        if (id) openRecord({ type: 'request', id });
        else if (href) openLinkFromDocument(href);
      }}
      onAuxClick={(event) => event.preventDefault()}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
