import { useState } from 'react';
import { closeConflict, type Choice, type ConflictQuestion } from '../stores/ui.ts';
import { Button, Modal } from './ui.tsx';

/** Shows both versions side by side. Nothing is replaced until the user has chosen. */
export function ConflictDialog({ question }: { question: ConflictQuestion }) {
  const { id, name, who, parts, resolve, saveCopy, canWait } = question;
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const whose = who === 'You' ? 'The other version' : `${who}’s version`;
  const finish = (chosen: Record<string, Choice>) => {
    closeConflict(id);
    resolve(chosen);
  };
  const all = (choice: Choice) => Object.fromEntries(parts.map((part) => [part.id, choice]));
  const isSingle = parts.length === 1;
  return (
    <Modal
      title={
        who === 'You'
          ? `Two changes to “${name}”`
          : `You and ${who === 'Someone else' ? 'someone else' : who} changed “${name}”`
      }
      size="large"
      onClose={() => canWait && closeConflict(id)}
    >
      <p className="mb-3">
        {who === 'You' ? 'Another change was' : `${who}’s change was`} saved first. Choose which
        version to keep{isSingle ? '' : ' for each part'}. Changes to other parts are already
        merged.
      </p>
      <div className="max-h-[55vh] space-y-4 overflow-y-auto">
        {parts.map((part) => (
          <fieldset key={part.id}>
            <legend className="mb-1 font-semibold">{part.label}</legend>
            <div className="grid grid-cols-2 gap-3">
              {(['mine', 'theirs'] as const).map((choice) => {
                const title = choice === 'mine' ? 'Your version' : whose;
                const isChosen = choices[part.id] === choice;
                return (
                  <div
                    key={choice}
                    className={`flex min-w-0 flex-col rounded border ${isChosen ? 'border-accent' : 'border-line'}`}
                  >
                    {isSingle ? (
                      <p className="px-2 py-1 text-xs text-muted">{title}</p>
                    ) : (
                      <label className="flex items-center gap-2 px-2 py-1 text-xs">
                        <input
                          type="radio"
                          name={part.id}
                          checked={isChosen}
                          onChange={() => setChoices({ ...choices, [part.id]: choice })}
                          className="accent-accent"
                        />
                        {title}
                      </label>
                    )}
                    <pre
                      tabIndex={0}
                      aria-label={`${part.label}, ${title}`}
                      className="max-h-60 min-h-12 overflow-auto border-t border-line bg-canvas p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap select-text"
                    >
                      {part[choice] || '(empty)'}
                    </pre>
                  </div>
                );
              })}
            </div>
            {part.mine === part.theirs && (
              <p className="mt-1 text-xs text-muted">
                They look the same because secret values and files are not shown here.
              </p>
            )}
          </fieldset>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {canWait && <Button onClick={() => closeConflict(id)}>Decide later</Button>}
        {saveCopy && (
          <Button
            onClick={() => {
              closeConflict(id);
              saveCopy();
            }}
          >
            Save mine as copy
          </Button>
        )}
        <Button onClick={() => finish(all('theirs'))}>Keep theirs</Button>
        <Button onClick={() => finish(all('mine'))}>Keep mine</Button>
        {!isSingle && (
          <Button
            variant="primary"
            disabled={parts.some((part) => !choices[part.id])}
            onClick={() => finish(choices)}
          >
            Use what I chose
          </Button>
        )}
      </div>
    </Modal>
  );
}
