import { useCallback, useEffect, useRef, useState } from 'react';

const DELAY_MS = 500;

/**
 * Text or settings that save themselves shortly after the last change, and at once when the
 * field is left, removed or the window closes. Shows `value` again if saving fails.
 */
export function useDraft<T>(
  value: T,
  save: (value: T) => Promise<void>,
): { value: T; change: (value: T) => void; flush: () => void } {
  const [draft, setDraft] = useState<{ value: T }>();
  const pending = useRef<{ value: T }>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latestSave = useRef(save);
  useEffect(() => {
    latestSave.current = save;
  });

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const next = pending.current;
    if (!next) return;
    pending.current = undefined;
    void latestSave.current(next.value).finally(() => {
      // Something newer may have been typed while this was being saved.
      if (!pending.current) setDraft(undefined);
    });
  }, []);
  const change = useCallback(
    (next: T) => {
      pending.current = { value: next };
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
