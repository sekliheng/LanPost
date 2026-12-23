import MarkdownIt from 'markdown-it';

/** Links go to a request in the same project, or to a web page. Anything else stays text. */
const allowedLink = /^(?:https?:\/\/|request:[0-9a-f-]{36}$)/i;
const requestLink = /^request:([0-9a-f-]{36})$/i;

export const requestIdOf = (href: string): string | undefined => requestLink.exec(href)?.[1];

const markdown = new MarkdownIt({ html: false, linkify: true });
markdown.linkify.set({ fuzzyEmail: false });
markdown.validateLink = (url) => allowedLink.test(url.trim());

// Loading an image would tell a server who reads the document and when.
markdown.renderer.rules.image = (tokens, index) => {
  const token = tokens[index];
  const { escapeHtml } = markdown.utils;
  const text = token?.content ?? '';
  const address = String(token?.attrGet('src') ?? '');
  return `<span class="image-note" title="${escapeHtml(address)}">Image not loaded${text ? `: ${escapeHtml(text)}` : ''}</span>`;
};

markdown.core.ruler.push('links-and-tables', ({ tokens, env }) => {
  const { hasRequest } = env as { hasRequest?: (id: string) => boolean };
  for (const token of tokens) {
    const align = /^text-align:(right|center)$/.exec(String(token.attrGet('style') ?? ''))?.[1];
    if (token.attrs) token.attrs = token.attrs.filter(([name]) => name !== 'style');
    if (align) token.attrSet('class', `align-${align}`);
    for (const child of token.children ?? []) {
      const id = child.type === 'link_open' && requestIdOf(String(child.attrGet('href') ?? ''));
      if (!id || (hasRequest?.(id) ?? true)) continue;
      child.attrs = [
        ['class', 'link-broken'],
        ['title', 'This request was deleted, or is not in this project.'],
      ];
    }
  }
});

/** Markdown as HTML. The caller still has to sanitize it before it goes in a page. */
export const renderMarkdown = (text: string, hasRequest: (id: string) => boolean): string =>
  markdown.render(text, { hasRequest });
