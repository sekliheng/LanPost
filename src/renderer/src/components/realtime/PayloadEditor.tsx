import { formatJson, isJson } from '../../../../shared/format.ts';
import { formatLabels, payloadSchema, type Payload } from '../../../../shared/realtime/request.ts';
import { variablePattern } from '../../../../shared/variables.ts';
import { CodeEditor } from '../CodeEditor.tsx';
import { FileField } from '../FileField.tsx';
import { Button, inputStyle } from '../ui.tsx';

const formats = Object.entries(formatLabels);

/** Keeps the text when only its meaning changes. */
function withFormat(payload: Payload, format: string): Payload {
  if (format === 'file') return { format, file: null };
  const text = payload.format === 'file' ? '' : payload.text;
  return payloadSchema.parse({ format, text });
}

/** What is wrong with JSON. Variables stand for a value that is not known yet. */
function problemWith(payload: Payload): string | undefined {
  if (payload.format !== 'json' || payload.text.trim() === '') return undefined;
  try {
    JSON.parse(payload.text.replace(variablePattern, '0'));
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

interface PayloadProps {
  /** What it is, such as "Message". */
  label: string;
  payload: Payload;
  onChange: (payload: Payload) => void;
}

interface FormatProps extends PayloadProps {
  canBeFile?: boolean;
}

/** Chooses the format, and tidies JSON. */
export function PayloadFormat({ label, payload, onChange, canBeFile = true }: FormatProps) {
  return (
    <>
      <select
        aria-label={`${label} format`}
        value={payload.format}
        onChange={(event) => onChange(withFormat(payload, event.target.value))}
        className={`${inputStyle} h-6 px-1 text-xs`}
      >
        {formats
          .filter(([format]) => canBeFile || format !== 'file')
          .map(([format, name]) => (
            <option key={format} value={format}>
              {name}
            </option>
          ))}
      </select>
      {payload.format === 'json' && (
        <Button
          variant="quiet"
          className="h-6 px-2 text-xs"
          disabled={!isJson(payload.text)}
          onClick={() => onChange({ ...payload, text: formatJson(payload.text) })}
        >
          Format
        </Button>
      )}
    </>
  );
}

export function PayloadEditor({ label, payload, onChange }: PayloadProps) {
  const problem = problemWith(payload);
  return (
    <>
      {problem && (
        <p
          role="status"
          className="shrink-0 truncate px-3 pb-1 text-xs text-danger"
          title={problem}
        >
          Not valid JSON: {problem}
        </p>
      )}
      <div className="min-h-24 flex-1 border-t border-line">
        {payload.format === 'file' ? (
          <div className="flex p-3">
            <FileField
              label={`the ${label.toLowerCase()}`}
              file={payload.file}
              onChange={(file) => onChange({ ...payload, file })}
            />
          </div>
        ) : (
          <CodeEditor
            label={label}
            placeholder={`${label}. It can use {{variables}}.`}
            value={payload.text}
            marksVariables
            language={payload.format === 'json' ? 'json' : 'plaintext'}
            onChange={(text) => onChange({ ...payload, text })}
          />
        )}
      </div>
    </>
  );
}
