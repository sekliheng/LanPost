import { AlertCircle, AlertTriangle, Check, Trash2 } from 'lucide-react';
import { ContextMenu, Dialog, DropdownMenu, Tooltip as RadixTooltip } from 'radix-ui';
import { useRef, type ComponentProps, type ReactNode } from 'react';

const buttonStyles = {
  // The ring is outside the button: on its red it could not be seen.
  primary:
    'bg-primary text-primary-ink focus-visible:outline-offset-2 enabled:hover:bg-primary-hover enabled:active:bg-primary-pressed disabled:bg-raised disabled:text-field',
  secondary:
    'border border-line bg-raised enabled:hover:border-field enabled:active:bg-line disabled:text-field',
  danger:
    'border border-danger text-danger enabled:hover:bg-selected enabled:active:bg-raised disabled:border-line disabled:text-field',
  quiet:
    'text-muted enabled:hover:bg-raised enabled:hover:text-ink enabled:active:bg-line aria-pressed:bg-selected aria-pressed:text-ink disabled:text-field',
};

export function Button({
  variant = 'secondary',
  className = '',
  ...props
}: ComponentProps<'button'> & { variant?: keyof typeof buttonStyles }) {
  return (
    <button
      type="button"
      className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded px-3 font-medium whitespace-nowrap ${buttonStyles[variant]} ${className}`}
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
        className={`inline-flex size-6 shrink-0 items-center justify-center rounded text-muted enabled:hover:bg-raised enabled:hover:text-ink enabled:active:bg-line disabled:text-field ${className}`}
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
          className="z-50 rounded border border-line bg-float px-2 py-1 text-xs shadow-md"
        >
          {label}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}

export const inputStyle =
  'h-7 min-w-0 rounded border border-field bg-raised px-2 select-text placeholder:text-muted disabled:border-line disabled:text-field';

export function Checkbox({
  label,
  className = '',
  ...props
}: ComponentProps<'input'> & { label: string }) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      className={`size-3.5 shrink-0 ${className}`}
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
        <Dialog.Overlay className="fixed inset-0 z-40 bg-shade" />
        <Dialog.Content
          aria-describedby={undefined}
          className={`fixed left-1/2 z-50 -translate-x-1/2 rounded-lg border border-line bg-float p-4 shadow-xl ${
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
  | {
      label: string;
      run: () => void;
      /** Takes something away. */
      danger?: boolean;
      disabled?: boolean;
      checked?: boolean;
    }
  | 'line';

const menuStyle =
  'z-50 min-w-44 rounded-md border border-line bg-float p-1 shadow-lg max-h-96 overflow-y-auto';
const menuItemStyle =
  'flex h-7 items-center rounded px-2 outline-none data-highlighted:bg-raised data-disabled:text-field active:bg-line';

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
        className={`${menuItemStyle} ${entry.danger && !entry.disabled ? 'text-danger' : ''}`}
      >
        <span className="flex-1">{entry.label}</span>
        {entry.danger && <Trash2 size={13} aria-hidden className="ml-3" />}
        {entry.checked && <Check size={14} className="ml-3 text-brand" />}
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
  'h-8 px-2.5 text-muted border-b-2 border-transparent hover:text-ink data-[state=active]:text-ink data-[state=active]:border-brand';

const methodColors: Record<string, string> = {
  GET: 'text-success',
  POST: 'text-warning',
  PUT: 'text-info',
  PATCH: 'text-patch',
  DELETE: 'text-delete',
  WS: 'text-live',
  IO: 'text-live',
  MQ: 'text-live',
};

/** An address without the part that is almost always the same. */
export const shortUrl = (url: string) => url.replace(/^(?:http|ws|mqtt)s?:\/\//i, '');

export const methodColor = (method: string) => methodColors[method.toUpperCase()] ?? 'text-muted';

const statusColor = (status: number) =>
  status < 300
    ? 'text-success'
    : status < 400
      ? 'text-info'
      : status < 500
        ? 'text-warning'
        : 'text-danger';

/** The status of a response. A server error also has an icon, as red alone could be the brand. */
export function HttpStatus({
  status,
  text = '',
  className = '',
  ...props
}: ComponentProps<'span'> & { status: number; text?: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 ${statusColor(status)} ${className}`}
      {...props}
    >
      {status >= 500 && <AlertCircle size="1.1em" aria-hidden className="shrink-0" />}
      {`${status} ${text}`.trim()}
    </span>
  );
}

const noteTones = {
  error: { Icon: AlertCircle, color: 'text-danger' },
  warning: { Icon: AlertTriangle, color: 'text-warning' },
};

/** A problem in words, with an icon, so that its color is never the only sign. */
export function Note({
  tone = 'error',
  className = '',
  children,
  ...props
}: ComponentProps<'p'> & { tone?: keyof typeof noteTones }) {
  const { Icon, color } = noteTones[tone];
  return (
    <p className={`flex gap-1.5 ${color} ${className}`} {...props}>
      <Icon size="1.15em" aria-hidden className="mt-[0.15em] shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
