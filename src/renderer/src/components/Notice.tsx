import { X } from 'lucide-react';
import { useEffect } from 'react';
import { dismissNotice, useUi } from '../stores/ui.ts';
import { Button, IconButton } from './ui.tsx';

export function NoticeArea() {
  const notice = useUi((s) => s.notice);

  useEffect(() => {
    if (!notice || notice.tone === 'error') return;
    const timer = setTimeout(dismissNotice, 10_000);
    return () => clearTimeout(timer);
  }, [notice]);

  return (
    <div role="status" className="fixed bottom-9 left-1/2 z-30 -translate-x-1/2">
      {notice && (
        <div className="flex max-w-lg items-center gap-3 rounded-md border border-line bg-raised py-2 pr-2 pl-3 shadow-lg">
          <span className={notice.tone === 'error' ? 'text-danger' : ''}>{notice.message}</span>
          {notice.action && (
            <Button
              onClick={() => {
                notice.action?.run();
                dismissNotice();
              }}
            >
              {notice.action.label}
            </Button>
          )}
          <IconButton label="Dismiss" onClick={dismissNotice}>
            <X size={14} />
          </IconButton>
        </div>
      )}
    </div>
  );
}
