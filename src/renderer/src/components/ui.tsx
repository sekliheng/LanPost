import { Check } from 'lucide-react';
import { ContextMenu, Dialog, DropdownMenu, Tooltip as RadixTooltip } from 'radix-ui';
import { useRef, type ComponentProps, type ReactNode } from 'react';

const buttonStyles = {
  primary: 'bg-accent text-accent-ink hover:opacity-90',
  secondary: 'border border-line bg-raised hover:bg-hover',
  danger: 'border border-line bg-raised text-danger hover:bg-hover',
  quiet: 'text-muted hover:bg-hover hover:text-ink aria-pressed:bg-selected aria-pressed:text-ink',
};

export function Button({
  variant = 'secondary',
  className = '',
  ...props
}: ComponentProps<'button'> & { variant?: keyof typeof buttonStyles }) {
  return (
    <button
      type="button"
      className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded px-3 font-medium whitespace-nowrap disabled:opacity-50 ${buttonStyles[variant]} ${className}`}
      {...props}
    />
  );
}

export function IconButton({
  label,
  className = '',
  ...props
}: ComponentProps<'button'> & { label: string }) {
  return (
    <Tooltip label={label}>
      <button
        type="button"
        aria-label={label}
        className={`inline-flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-hover hover:text-ink ${className}`}
        {...props}
      />
    </Tooltip>
  );
}

export function Tooltip({
  label,
  side = 'bottom',
  children,
}: {
  label: string;
  side?: 'bottom' | 'right';
  children: ReactNode;
}) {
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          sideOffset={5}
          className="z-50 rounded border border-line bg-raised px-2 py-1 text-xs shadow-md"
        >
          {label}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}

export const inputStyle =
  'h-7 min-w-0 rounded border border-line bg-canvas px-2 select-text placeholder:text-muted';

export function Checkbox({
  label,
  className = '',
  ...props
}: ComponentProps<'input'> & { label: string }) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      className={`size-3.5 shrink-0 accent-accent ${className}`}
      {...props}
    />
  );
}

const modalSizes = {
  small: 'top-[20%] w-105',
  wide: 'top-[12%] w-130',
  large: 'top-[8%] w-200 max-w-[94vw]',
};

export function Modal({
  title,
  onClose,
  size = 'small',
  header,
  children,
}: {
  title: string;
  /** Above the title. */
  header?: ReactNode;
  onClose: () => void;
  size?: keyof typeof modalSizes;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          className={`fixed left-1/2 z-50 -translate-x-1/2 rounded-lg border border-line bg-raised p-4 shadow-xl ${
            modalSizes[size]
          }`}
        >
          {header}
          <Dialog.Title className="mb-3 text-sm font-semibold">{title}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export type MenuEntry =
  | { label: string; run: () => void; danger?: boolean; disabled?: boolean; checked?: boolean }
  | 'line';

const menuStyle =
  'z-50 min-w-44 rounded-md border border-line bg-raised p-1 shadow-lg max-h-96 overflow-y-auto';
const menuItemStyle =
  'flex h-7 items-center rounded px-2 outline-none data-highlighted:bg-hover data-disabled:opacity-50';

/**
 * Runs the chosen entry once the menu has given the focus back. Any earlier, and the focus
 * would leave the dialog that the entry opens.
 */
function useChoice() {
  const chosen = useRef<() => void>(undefined);
  return {
    choose: (run: () => void) => {
      chosen.current = run;
    },
    onCloseAutoFocus: () => {
      if (chosen.current) setTimeout(chosen.current);
      chosen.current = undefined;
    },
  };
}

/** The same entries work in a drop-down and a right-click menu. */
function MenuEntries({
  entries,
  parts,
  choose,
}: {
  choose: (run: () => void) => void;
  entries: readonly MenuEntry[];
  parts: Pick<typeof DropdownMenu, 'Item' | 'Separator'>;
}) {
  return entries.map((entry, index) =>
    entry === 'line' ? (
      <parts.Separator key={index} className="my-1 h-px bg-line" />
    ) : (
      <parts.Item
        key={index}
        disabled={entry.disabled ?? false}
        onSelect={() => choose(entry.run)}
        className={`${menuItemStyle} ${entry.danger ? 'text-danger' : ''}`}
      >
        <span className="flex-1">{entry.label}</span>
        {entry.checked && <Check size={14} className="ml-3 text-accent" />}
      </parts.Item>
    ),
  );
}

export function Menu({
  children,
  entries,
  align = 'start',
}: {
  /** The button that opens the menu. */
  children: ReactNode;
  entries: readonly MenuEntry[];
  align?: 'start' | 'end';
}) {
  const { choose, onCloseAutoFocus } = useChoice();
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>{children}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content {...{ align, onCloseAutoFocus }} sideOffset={4} className={menuStyle}>
          <MenuEntries entries={entries} parts={DropdownMenu} choose={choose} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function RightClickMenu({
  children,
  entries,
}: {
  children: ReactNode;
  entries: readonly MenuEntry[];
}) {
  const { choose, onCloseAutoFocus } = useChoice();
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content onCloseAutoFocus={onCloseAutoFocus} className={menuStyle}>
          <MenuEntries entries={entries} parts={ContextMenu} choose={choose} />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

export const tabStyle =
  'h-8 px-2.5 text-muted border-b-2 border-transparent hover:text-ink data-[state=active]:text-ink data-[state=active]:border-accent';

const methodColors: Record<string, string> = {
  GET: 'text-get',
  POST: 'text-post',
  PUT: 'text-put',
  PATCH: 'text-patch',
  DELETE: 'text-danger',
  WS: 'text-accent',
  IO: 'text-put',
  MQ: 'text-patch',
};

/** An address without the part that is almost always the same. */
export const shortUrl = (url: string) => url.replace(/^(?:http|ws|mqtt)s?:\/\//i, '');

export const methodColor = (method: string) => methodColors[method.toUpperCase()] ?? 'text-muted';

export const statusColor = (status: number) =>
  status < 300
    ? 'text-get'
    : status < 400
      ? 'text-put'
      : status < 500
        ? 'text-post'
        : 'text-danger';
