import { Popover } from 'radix-ui';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentProps, MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { dynamicDescriptions } from '../../../shared/variables.ts';
import {
  describeVariable,
  splitVariables,
  useVariables,
  type VariableInfo,
} from '../lib/variables.ts';
import { Note } from './ui.tsx';

interface Suggestion {
  text: string;
  hint?: string;
}

/** Text before the cursor that starts a variable, such as "{{ba". */
const startedVariable = /\{\{([^{}]*)$/;

/**
 * A text field with suggestions. Any other text can be typed too. Where variables apply,
 * it marks them, shows their value under the mouse, and suggests names after "{{".
 */
export function Autocomplete({
  value,
  onValueChange,
  suggestions = [],
  showAll = false,
  boxClassName = 'w-full',
  className = '',
  ...props
}: Omit<ComponentProps<'input'>, 'value' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
  suggestions?: readonly string[];
  /** Lists everything on focus, for short lists such as methods. */
  showAll?: boolean;
  /** Size and place of the field in its parent. */
  boxClassName?: string;
}) {
  const listId = useId();
  const noteId = useId();
  const variables = useVariables();
  const input = useRef<HTMLInputElement>(null);
  const marks = useRef<HTMLSpanElement>(null);
  /** Where the cursor goes once a chosen name is in the field. */
  const nextCaret = useRef<number>(undefined);
  const [isOpen, setOpen] = useState(false);
  const [isTyping, setTyping] = useState(false);
  const [selected, setSelected] = useState(-1);
  const [caret, setCaret] = useState(0);
  const [hovered, setHovered] = useState<{ info: VariableInfo; left: number; top: number }>();

  const started =
    variables && isTyping ? startedVariable.exec(value.slice(0, caret))?.[1] : undefined;
  const typed = (started ?? value).trim().toLowerCase();
  const byStart = (a: Suggestion, b: Suggestion) =>
    Number(b.text.toLowerCase().startsWith(typed)) - Number(a.text.toLowerCase().startsWith(typed));

  const variableNames = (): Suggestion[] =>
    [...(variables?.names() ?? []), ...Object.keys(dynamicDescriptions)]
      .filter((name) => name.toLowerCase().includes(typed))
      .map((text) => ({ text, hint: variables && describeVariable(variables, text).value }))
      .map(({ text, hint }) => (hint === undefined ? { text } : { text, hint }))
      .sort(byStart);
  const ordinary = (): Suggestion[] => {
    const found = suggestions
      .filter((s) => (showAll && !isTyping) || s.toLowerCase().includes(typed))
      .filter((s) => showAll || s !== value)
      .map((text) => ({ text }));
    return showAll ? found : found.sort(byStart);
  };
  const isVariable = started !== undefined;
  const matches = (isVariable ? variableNames() : ordinary()).slice(0, 12);
  const isShown = isOpen && matches.length > 0 && (isVariable || showAll || typed !== '');
  // After "{{" the first name is ready to take with Enter.
  const current = isVariable ? Math.max(selected, 0) : selected;

  const parts = variables ? splitVariables(value) : [];
  const used = parts.flatMap(({ variable }) =>
    variables && variable !== undefined ? [describeVariable(variables, variable)] : [],
  );
  const hasMarks = used.length > 0;

  const alignMarks = () => {
    if (marks.current && input.current) {
      marks.current.style.transform = `translateX(${-input.current.scrollLeft}px)`;
    }
  };
  useEffect(alignMarks, [value]);

  // Before the next key is handled, or the cursor would jump back while someone types on.
  useLayoutEffect(() => {
    if (nextCaret.current === undefined) return;
    input.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = undefined;
  });

  const close = () => {
    setOpen(false);
    setTyping(false);
    setSelected(-1);
  };
  const choose = ({ text }: Suggestion) => {
    if (started === undefined) {
      onValueChange(text);
    } else {
      const before = `${value.slice(0, caret - started.length)}${text}}}`;
      onValueChange(before + value.slice(caret).replace(/^\s*\}\}/, ''));
      nextCaret.current = before.length;
    }
    close();
  };
  const findUnderMouse = ({ clientX, clientY }: MouseEvent) => {
    const spans = [...(marks.current?.querySelectorAll('[data-variable]') ?? [])];
    const index = spans.findIndex((span) => {
      const { left, right, top, bottom } = span.getBoundingClientRect();
      return clientX >= left && clientX <= right && clientY >= top && clientY <= bottom;
    });
    const info = used[index];
    const box = spans[index]?.getBoundingClientRect();
    setHovered(info && box && { info, left: box.left, top: box.bottom + 5 });
  };

  return (
    <Popover.Root open={isShown} onOpenChange={(open) => !open && close()}>
      <span
        className={`relative block min-w-0 ${boxClassName}`}
        {...(hasMarks && {
          onMouseMove: findUnderMouse,
          onMouseLeave: () => setHovered(undefined),
        })}
      >
        <Popover.Anchor asChild>
          <input
            role="combobox"
            aria-expanded={isShown}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={isShown && current >= 0 ? `${listId}-${current}` : undefined}
            aria-describedby={hasMarks ? noteId : undefined}
            autoComplete="off"
            spellCheck={false}
            {...props}
            ref={input}
            value={value}
            onChange={(event) => {
              onValueChange(event.target.value);
              setCaret(event.target.selectionStart ?? event.target.value.length);
              setOpen(true);
              setTyping(true);
              setSelected(-1);
              setHovered(undefined);
            }}
            onScroll={alignMarks}
            onClick={() => showAll && setOpen(true)}
            onBlur={(event) => {
              close();
              props.onBlur?.(event);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : matches.length - 1;
                setSelected(
                  isShown ? (Math.max(current, step === 1 ? -1 : 0) + step) % matches.length : 0,
                );
                setOpen(true);
              } else if (event.key === 'Enter' && isShown && matches[current] !== undefined) {
                event.preventDefault();
                choose(matches[current]);
              } else if (event.key === 'Escape' && isShown) {
                event.stopPropagation();
                close();
              } else props.onKeyDown?.(event);
            }}
            className={`w-full ${className}`}
          />
        </Popover.Anchor>
        {hasMarks && (
          <>
            {/* Lies exactly over the text of the field, with only the marks visible. */}
            <span
              aria-hidden
              className={`pointer-events-none absolute inset-0 flex w-full items-center overflow-hidden ${className}`}
              style={{ color: 'transparent', background: 'none', borderColor: 'transparent' }}
            >
              <span ref={marks} className="whitespace-pre">
                {parts.map(({ text, variable }, index) =>
                  variable === undefined ? (
                    text
                  ) : (
                    <span
                      key={index}
                      data-variable
                      className={
                        variables && describeVariable(variables, variable).isMissing
                          ? 'variable-missing'
                          : 'variable'
                      }
                    >
                      {text}
                    </span>
                  ),
                )}
              </span>
            </span>
            <span id={noteId} className="sr-only">
              {used
                .map(({ name, source, value: shown }) => `${name}: ${shown || source}`)
                .join('. ')}
            </span>
          </>
        )}
      </span>
      {hovered && <VariableCard {...hovered} />}
      <Popover.Portal>
        <Popover.Content
          id={listId}
          role="listbox"
          align="start"
          sideOffset={2}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="z-50 max-h-72 max-w-120 min-w-(--radix-popover-trigger-width) overflow-y-auto rounded-md border border-line bg-float p-1 shadow-lg"
        >
          {matches.map((suggestion, index) => (
            <div
              key={suggestion.text}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === current}
              // Keeps the field focused, so blur does not close the list before the click.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(suggestion)}
              className={`flex gap-4 rounded px-2 py-1 ${index === current ? 'bg-raised' : 'hover:bg-raised'}`}
            >
              <span className="shrink-0">{suggestion.text}</span>
              {suggestion.hint !== undefined && (
                <span className="min-w-0 flex-1 truncate text-right text-muted">
                  {suggestion.hint}
                </span>
              )}
            </div>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function VariableCard({ info, left, top }: { info: VariableInfo; left: number; top: number }) {
  return createPortal(
    <div
      role="tooltip"
      style={{ left: Math.min(left, window.innerWidth - 340), top }}
      className="pointer-events-none fixed z-50 max-w-80 rounded border border-line bg-float px-2 py-1 text-xs shadow-md"
    >
      {info.isMissing ? (
        <Note>{info.source}</Note>
      ) : (
        <span className="text-muted">{info.source}</span>
      )}
      {info.value !== '' && <span className="line-clamp-4 font-mono break-all">{info.value}</span>}
    </div>,
    document.body,
  );
}
