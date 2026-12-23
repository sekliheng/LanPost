import { FileUp, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { rowsToText, textToRows } from '../../../shared/headers.ts';
import { newFormRow, newRow, type FormRow, type Row } from '../../../shared/requests.ts';
import { Autocomplete } from './Autocomplete.tsx';
import { FileField } from './FileField.tsx';
import { Button, Checkbox, IconButton } from './ui.tsx';

const cell = 'h-7 w-full min-w-0 bg-transparent px-2 select-text focus-visible:bg-canvas';

interface Shared<T extends Row> {
  /** What one row is, for labels, such as "header". */
  noun: string;
  rows: readonly T[];
  onChange: (rows: T[]) => void;
}

/** An editable list with an empty row at the end for adding more. */
function RowTable<T extends Row>({
  noun,
  rows,
  onChange,
  blank,
  keySuggestions = [],
  valueSuggestions,
  renderValue,
}: Shared<T> & {
  blank: () => T;
  keySuggestions?: readonly string[];
  valueSuggestions?: (key: string) => readonly string[];
  /** Replaces the value field. */
  renderValue?: (row: T, change: (changes: Partial<T>) => void, label: string) => React.ReactNode;
}) {
  // Typing in the extra row turns it into a real one with the same ID, so focus stays.
  const [extra, setExtra] = useState(blank);
  const change = (row: T, changes: Partial<T>) => {
    if (row.id === extra.id) {
      onChange([...rows, { ...row, ...changes }]);
      setExtra(blank());
    } else {
      onChange(rows.map((r) => (r.id === row.id ? { ...r, ...changes } : r)));
    }
  };
  const all = rows.some((row) => row.id === extra.id) ? rows : [...rows, extra];

  return (
    <table className="w-full table-fixed border-collapse">
      <thead className="text-left text-xs text-muted">
        <tr>
          <th className="w-8">
            <span className="sr-only">On</span>
          </th>
          <th className="px-2 py-1 font-normal">Name</th>
          <th className="px-2 font-normal">Value</th>
          <th className="w-1/4 px-2 font-normal">Description</th>
          <th className="w-8">
            <span className="sr-only">Remove</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {all.map((row, index) => {
          const isExtra = row.id === extra.id;
          const label = isExtra ? `New ${noun}` : `${noun} ${index + 1}`;
          const edit = (changes: Partial<T>) => change(row, changes);
          return (
            <tr
              key={row.id}
              className={`group border-y border-line ${row.enabled ? '' : 'text-muted line-through decoration-muted/50'}`}
            >
              <td className="text-center align-middle">
                {!isExtra && (
                  <Checkbox
                    label={`Use ${label}`}
                    className="align-middle"
                    checked={row.enabled}
                    onChange={(event) => edit({ enabled: event.target.checked } as Partial<T>)}
                  />
                )}
              </td>
              <td className="border-x border-line">
                <Autocomplete
                  aria-label={`${label} name`}
                  placeholder={isExtra ? 'Name' : ''}
                  value={row.key}
                  onValueChange={(key) => edit({ key } as Partial<T>)}
                  suggestions={keySuggestions}
                  className={cell}
                />
              </td>
              <td>
                {renderValue?.(row, edit, label) ?? (
                  <Autocomplete
                    aria-label={`${label} value`}
                    placeholder={isExtra ? 'Value' : ''}
                    value={row.value}
                    onValueChange={(value) => edit({ value } as Partial<T>)}
                    suggestions={valueSuggestions?.(row.key) ?? []}
                    className={cell}
                  />
                )}
              </td>
              <td className="border-l border-line">
                <input
                  aria-label={`${label} description`}
                  placeholder={isExtra ? 'Description' : ''}
                  value={row.description}
                  onChange={(event) => edit({ description: event.target.value } as Partial<T>)}
                  className={cell}
                />
              </td>
              <td className="text-center">
                {!isExtra && (
                  <IconButton
                    label={`Remove ${label}`}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                    onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
                  >
                    <Trash2 size={13} />
                  </IconButton>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function KeyValueTable({
  title,
  ...table
}: Shared<Row> & {
  title: string;
  keySuggestions?: readonly string[];
  valueSuggestions?: (key: string) => readonly string[];
}) {
  const { rows, onChange, noun } = table;
  // The text is kept here while editing, so lines are not tidied up under the cursor.
  const [text, setText] = useState<string>();
  return (
    <section aria-label={title}>
      <div className="flex h-8 items-center justify-between pr-1 pl-2">
        <h3 className="text-xs font-semibold text-muted">{title}</h3>
        <Button
          variant="quiet"
          className="h-6 px-2 text-xs"
          onClick={() => setText(text === undefined ? rowsToText(rows) : undefined)}
        >
          {text === undefined ? 'Bulk edit' : 'Back to table'}
        </Button>
      </div>
      {text === undefined ? (
        <RowTable {...table} blank={newRow} />
      ) : (
        <div className="px-2">
          <textarea
            aria-label={`${title} as text`}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              onChange(textToRows(event.target.value, rows));
            }}
            spellCheck={false}
            rows={10}
            className="w-full resize-y rounded border border-line bg-canvas p-2 font-mono text-xs select-text"
          />
          <p className="text-xs text-muted">
            One {noun} per line, as “name: value”. Start a line with // to turn it off.
          </p>
        </div>
      )}
    </section>
  );
}

export function FormTable({ rows, onChange }: Omit<Shared<FormRow>, 'noun'>) {
  return (
    <RowTable
      noun="field"
      rows={rows}
      onChange={onChange}
      blank={newFormRow}
      renderValue={(row, change, label) => (
        <div className="flex items-center">
          {row.kind === 'file' ? (
            <FileField file={row.file} label={label} onChange={(file) => change({ file })} />
          ) : (
            <input
              aria-label={`${label} value`}
              value={row.value}
              onChange={(event) => change({ value: event.target.value })}
              className={cell}
            />
          )}
          <IconButton
            label={row.kind === 'file' ? 'Use text instead' : 'Use a file instead'}
            aria-pressed={row.kind === 'file'}
            className={`mr-1 ${row.kind === 'file' ? 'text-accent' : ''}`}
            onClick={() => change({ kind: row.kind === 'file' ? 'text' : 'file' })}
          >
            <FileUp size={13} />
          </IconButton>
        </div>
      )}
    />
  );
}
