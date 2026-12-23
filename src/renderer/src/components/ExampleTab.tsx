import { useEffect, useState } from 'react';
import { formatBytes } from '../../../shared/format.ts';
import { openUnsaved } from '../lib/actions.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { useReady } from '../stores/data.ts';
import { ResponseTabs } from './ResponseView.tsx';
import { Button, methodColor, statusColor } from './ui.tsx';

export function ExampleTab({ id }: { id: string }) {
  const example = useReady((s) => s.examples.get(id));
  const parent = useReady((s) => s.requests.get(example?.requestId ?? ''));
  const [body, setBody] = useState<Uint8Array>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    unwrap(api.getExampleBody({ id })).then(setBody, (cause: unknown) =>
      setError(messageOf(cause)),
    );
  }, [id]);

  if (!example) return <p className="p-8 text-muted">This example was deleted.</p>;
  const { request, status, statusText, headers } = example;
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-line p-3">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold">{example.name}</h1>
          <p className="truncate text-xs text-muted select-text">
            Example of {parent?.name}:{' '}
            <span className={`font-semibold ${methodColor(request.method)}`}>{request.method}</span>{' '}
            {request.url}
          </p>
        </div>
        <Button onClick={() => openUnsaved(request, parent?.projectId)}>
          Open request in new tab
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        {error && (
          <p role="alert" className="p-6 text-danger">
            {error}
          </p>
        )}
        {body && (
          <ResponseTabs
            headers={headers}
            body={body}
            summary={
              <>
                <span className={`font-semibold ${statusColor(status)}`}>
                  {status} {statusText}
                </span>
                <span>{formatBytes(body.length)}</span>
              </>
            }
          />
        )}
      </div>
    </div>
  );
}
