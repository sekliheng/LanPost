import { useEffect, useRef, useState } from 'react';
import { openLinkFromDocument } from '../lib/actions.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { useReady } from '../stores/data.ts';
import { openDialog } from '../stores/ui.ts';
import { Button, Note } from './ui.tsx';

const RELOAD_MS = 500;

/** The API docs of a project, as they would be exported. */
export function DocsPage({ projectId }: { projectId: string }) {
  const name = useReady((s) => s.projects.get(projectId)?.name);
  const [html, setHtml] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      unwrap(api.getDocs({ projectId })).then(
        (page) => isCurrent && (setHtml(page), setError(undefined)),
        (cause: unknown) => isCurrent && setError(messageOf(cause)),
      );
    void load();
    const stop = api.onEvent(({ type }) => {
      if (type !== 'records') return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), RELOAD_MS);
    });
    return () => {
      isCurrent = false;
      clearTimeout(timer);
      stop();
    };
  }, [projectId]);

  if (name === undefined) return <p className="p-8 text-muted">This project was deleted.</p>;
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-line p-3">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold">API docs of {name}</h1>
          <p className="text-xs text-muted">
            Made from your requests, examples and documents. Secrets are left out.
          </p>
        </div>
        <Button onClick={() => openDialog({ kind: 'export', projectId, format: 'docs' })}>
          Export…
        </Button>
      </div>
      {error && (
        <Note role="alert" className="p-6">
          {error}
        </Note>
      )}
      {html === undefined && !error && <p className="p-6 text-muted">Loading…</p>}
      {html !== undefined && <DocsFrame title={`API docs of ${name}`} html={html} />}
    </div>
  );
}

/**
 * Scripts and forms are blocked. The app can reach into the page, because links in a page
 * without an address of its own would otherwise lead out of it.
 */
function DocsFrame({ title, html }: { title: string; html: string }) {
  const scrolled = useRef(0);
  const follow = (event: MouseEvent) => {
    const link = (event.target as Element).closest('a');
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute('href') ?? '';
    if (href.startsWith('#')) link.ownerDocument.getElementById(href.slice(1))?.scrollIntoView();
    else if (href) openLinkFromDocument(href);
  };
  return (
    <iframe
      title={title}
      sandbox="allow-same-origin"
      srcDoc={html}
      onLoad={({ currentTarget }) => {
        const { contentDocument: page, contentWindow: view } = currentTarget;
        if (!page || !view) return;
        page.addEventListener('click', follow);
        page.addEventListener('auxclick', (event) => event.preventDefault());
        // The page is loaded again after each change.
        view.scrollTo(0, scrolled.current);
        page.addEventListener('scroll', () => (scrolled.current = view.scrollY));
      }}
      className="min-h-0 flex-1"
    />
  );
}
