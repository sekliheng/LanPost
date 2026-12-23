import { useId } from 'react';
import type { Will } from '../../../../shared/realtime/request.ts';
import { topicProblem } from '../../../../shared/realtime/topics.ts';
import { variablePattern } from '../../../../shared/variables.ts';
import { Autocomplete } from '../Autocomplete.tsx';
import { Toggle } from '../RequestEditor.tsx';
import { inputStyle } from '../ui.tsx';
import { PayloadEditor, PayloadFormat } from './PayloadEditor.tsx';
import { QosAndRetain } from './TopicComposer.tsx';

/** What the broker tells others if this client is lost. */
export function WillEditor({ will, onChange }: { will: Will; onChange: (will: Will) => void }) {
  const topicId = useId();
  const { enabled, topic, payload } = will;
  const change = (changes: Partial<Will>) => onChange({ ...will, ...changes });
  const setPayload = (
    next: Parameters<React.ComponentProps<typeof PayloadEditor>['onChange']>[0],
  ) => {
    if (next.format !== 'file') change({ payload: next });
  };
  const problem = topic.trim() && topicProblem(topic.replace(variablePattern, 'x'));
  return (
    <div className="flex h-full min-h-64 flex-col">
      <div className="max-w-lg shrink-0 p-4">
        <Toggle
          label="Leave a last will"
          help="The broker sends this message if the connection is lost without a goodbye. Changes apply from the next time you connect."
          checked={enabled}
          onChange={(isOn) => change({ enabled: isOn })}
        />
      </div>
      {enabled && (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-2 px-2 pb-1">
            <label htmlFor={topicId} className="pl-1 text-xs text-muted">
              Topic
            </label>
            <div className="min-w-32 flex-1">
              <Autocomplete
                id={topicId}
                placeholder="devices/me/status"
                value={topic}
                onValueChange={(next) => change({ topic: next })}
                className={`${inputStyle} h-6 w-full font-mono text-xs`}
              />
            </div>
            <QosAndRetain label="last will" value={will} onChange={change} />
            <PayloadFormat
              label="Last will"
              payload={payload}
              canBeFile={false}
              onChange={setPayload}
            />
          </div>
          {problem && (
            <p role="status" className="px-3 pb-1 text-xs text-danger">
              {problem}
            </p>
          )}
          <PayloadEditor label="Last will" payload={payload} onChange={setPayload} />
        </>
      )}
    </div>
  );
}
