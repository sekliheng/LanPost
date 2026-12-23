import { useEffect, useState } from 'react';
import type { FileRef } from '../../../shared/requests.ts';
import { attempt } from '../lib/actions.ts';
import { api, unwrap } from '../lib/api.ts';
import { useItemAccess } from '../lib/sharing.ts';
import { Button, Note } from './ui.tsx';

/** Shows a chosen file by name. Only main knows where it is. */
export function FileField({
  file,
  label,
  onChange,
}: {
  file: FileRef | null;
  label: string;
  onChange: (file: FileRef | null) => void;
}) {
  const [isKnown, setKnown] = useState(true);
  const fileId = file?.fileId;
  const isShared = useItemAccess() !== 'own';
  /** What this user picked for a field of someone else. Others keep seeing the first name. */
  const [ownName, setOwnName] = useState<string>();

  useEffect(() => {
    if (!fileId) return;
    let isCurrent = true;
    attempt(async () => {
      const known = await unwrap(api.getKnownFiles([fileId]));
      if (isCurrent) setKnown(known.includes(fileId));
    });
    return () => {
      isCurrent = false;
    };
  }, [fileId]);

  const choose = () =>
    attempt(async () => {
      const chosen = await unwrap(
        // In someone else's request, this is our file for the owner's field, not a change to it.
        api.chooseFile(isShared && fileId ? { fileId } : {}),
      );
      if (!chosen) return;
      setKnown(true);
      if (chosen.fileId !== fileId) onChange(chosen);
      else setOwnName(chosen.fileName);
    });

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 px-2">
      <Button
        className="h-6 px-2 text-xs"
        aria-label={`Choose a file for ${label}`}
        onClick={choose}
      >
        {file ? 'Change' : 'Choose file'}
      </Button>
      {file && <span className="min-w-0 truncate select-text">{file.fileName}</span>}
      {file && ownName && ownName !== file.fileName && (
        <span className="min-w-0 truncate text-xs text-muted">using {ownName} here</span>
      )}
      {file && !isKnown && (
        <Note tone="warning" className="shrink-0 text-xs">
          Not found on this computer
        </Note>
      )}
      {file && (
        <Button variant="quiet" className="ml-auto h-6 px-2 text-xs" onClick={() => onChange(null)}>
          Remove
        </Button>
      )}
    </div>
  );
}
