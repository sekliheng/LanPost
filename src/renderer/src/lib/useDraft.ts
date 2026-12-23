import { useCallback, useEffect, useRef, useState } from 'react';

const DELAY_MS = 500;

/**
 * Text or settings that save themselves shortly after the last change, and at once when the
 * field is left, removed or the window closes. Shows `value` again if saving fails. `save` gets
 * the revision that was shown when the user started to type.
 */
export function useDraft<T>(
  value: T,
  save: (value: T, base: number) => Promise<void>,
  revision = 0,
): { value: T; change: (value: T) => void; flush: () => void } {
  const [draft, setDraft] = useState<{ value: T }>();
  const pending = useRef<{ value: T; base: number }>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latestSave = useRef(save);
  const latestRevision = useRef(revision);
  useEffect(() => {
    latestSave.current = save;
    latestRevision.current = revision;
  });

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const next = pending.current;
    if (!next) return;
    pending.current = undefined;
    void latestSave.current(next.value, next.base).finally(() => {
      // Something newer may have been typed while this was being saved.
      if (!pending.current) setDraft(undefined);
    });
  }, []);
  const change = useCallback(
    (next: T) => {
      pending.current = { value: next, base: pending.current?.base ?? latestRevision.current };
      setDraft({ value: next });
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, DELAY_MS);
    },
    [flush],
  );
  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);
  return { value: draft ? draft.value : value, change, flush };
}
