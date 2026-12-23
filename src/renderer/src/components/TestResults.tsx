import { AlertCircle, AlertTriangle, Check, Minus, X } from 'lucide-react';
import type { LogLine, ScriptReport } from '../../../shared/scripts.ts';
import { Note } from './ui.tsx';

const looks = {
  passed: { Icon: Check, label: 'Passed', color: 'text-success' },
  failed: { Icon: X, label: 'Failed', color: 'text-danger' },
  skipped: { Icon: Minus, label: 'Skipped', color: 'text-muted' },
};

/** What the scripts around one request checked, and which of them broke. */
export function TestResults({ tests, errors }: Pick<ScriptReport, 'tests' | 'errors'>) {
  return (
    <>
      {errors.map(({ source, message }, index) => (
        <div key={index} role="alert" className="border-b border-line px-3 py-2 select-text">
          <Note className="font-medium">{source} stopped with an error</Note>
          <p className="font-mono text-xs break-words whitespace-pre-wrap">{message}</p>
        </div>
      ))}
      {tests.length > 0 && (
        <ul aria-label="Test results" className="select-text">
          {tests.map(({ name, status, message, source }, index) => {
            const { Icon, label, color } = looks[status];
            return (
              <li key={index} className="flex gap-2 border-b border-line px-3 py-1.5">
                <Icon size={14} aria-label={label} className={`mt-0.5 shrink-0 ${color}`} />
                <div className="min-w-0 flex-1">
                  <p className="wrap-anywhere">{name}</p>
                  {message && (
                    <p className="font-mono text-xs break-words whitespace-pre-wrap text-danger">
                      {message}
                    </p>
                  )}
                </div>
                <span className="max-w-60 truncate text-xs text-muted">{source}</span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

const levelColor: Record<LogLine['level'], string> = {
  log: '',
  info: '',
  debug: 'text-muted',
  warn: 'text-warning',
  error: 'text-danger',
};

export const LogLines = ({ lines }: { lines: readonly LogLine[] }) =>
  lines.map(({ level, text }, index) => (
    <p
      key={index}
      className={`font-mono text-xs break-words whitespace-pre-wrap ${levelColor[level]}`}
    >
      {level === 'error' && <AlertCircle size={12} aria-label="Error" className="mr-1 inline" />}
      {level === 'warn' && <AlertTriangle size={12} aria-label="Warning" className="mr-1 inline" />}
      {text}
    </p>
  ));
