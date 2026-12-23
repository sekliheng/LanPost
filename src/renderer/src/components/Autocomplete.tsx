import { Popover } from 'radix-ui';
import { useId, useState } from 'react';
import type { ComponentProps } from 'react';

/** A text field with suggestions. Any other text can be typed too. */
export function Autocomplete({
  value,
  onValueChange,
  suggestions,
  showAll = false,
  ...props
}: Omit<ComponentProps<'input'>, 'value' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
  suggestions: readonly string[];
  /** Lists everything on focus, for short lists such as methods. */
  showAll?: boolean;
}) {
  const listId = useId();
  const [isOpen, setOpen] = useState(false);
  const [isTyping, setTyping] = useState(false);
  const [selected, setSelected] = useState(-1);
  const typed = value.trim().toLowerCase();
  const matches = suggestions
    .filter((s) => (showAll && !isTyping) || s.toLowerCase().includes(typed))
    .filter((s) => showAll || s !== value)
    .sort((a, b) =>
      showAll
        ? 0
        : Number(b.toLowerCase().startsWith(typed)) - Number(a.toLowerCase().startsWith(typed)),
    )
    .slice(0, 12);
  const isShown = isOpen && matches.length > 0 && (showAll || typed !== '');

  const close = () => {
    setOpen(false);
    setTyping(false);
    setSelected(-1);
  };
  const choose = (suggestion: string) => {
    onValueChange(suggestion);
    close();
  };

  return (
    <Popover.Root open={isShown} onOpenChange={(open) => !open && close()}>
      <Popover.Anchor asChild>
        <input
          role="combobox"
          aria-expanded={isShown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={isShown && selected >= 0 ? `${listId}-${selected}` : undefined}
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(event) => {
            onValueChange(event.target.value);
            setOpen(true);
            setTyping(true);
            setSelected(-1);
          }}
          onClick={() => showAll && setOpen(true)}
          onBlur={close}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const step = event.key === 'ArrowDown' ? 1 : matches.length - 1;
              setSelected(
                isShown ? (Math.max(selected, step === 1 ? -1 : 0) + step) % matches.length : 0,
              );
              setOpen(true);
            } else if (event.key === 'Enter' && isShown && matches[selected] !== undefined) {
              event.preventDefault();
              choose(matches[selected]);
            } else if (event.key === 'Escape' && isShown) {
              event.stopPropagation();
              close();
            }
          }}
          {...props}
        />
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          id={listId}
          role="listbox"
          align="start"
          sideOffset={2}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="z-50 max-h-72 min-w-(--radix-popover-trigger-width) overflow-y-auto rounded-md border border-line bg-raised p-1 shadow-lg"
        >
          {matches.map((suggestion, index) => (
            <div
              key={suggestion}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === selected}
              // Keeps the field focused, so blur does not close the list before the click.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(suggestion)}
              className={`rounded px-2 py-1 ${index === selected ? 'bg-hover' : 'hover:bg-hover'}`}
            >
              {suggestion}
            </div>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
