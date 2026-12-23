import {
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  FileText,
  FileUp,
  Folder,
  FolderOpen,
  Library,
  MoreHorizontal,
  Plus,
  Search,
  Users,
  WifiOff,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Tree, type NodeApi, type NodeRendererProps, type TreeApi } from 'react-arborist';
import { requestTypes } from '../../../shared/realtime/request.ts';
import type { RecordRef } from '../../../shared/records.ts';
import {
  createFolder,
  createProject,
  createRequest,
  newRequestLabel,
  createWorkspace,
  deleteItem,
  deleteWorkspace,
  duplicateItem,
  copyDocument,
  createDocument,
  leaveRoot,
  openActivity,
  moveItem,
  openPage,
  openRunner,
  openRecord,
  openShare,
  renameItem,
  renameWorkspace,
  switchWorkspace,
} from '../lib/actions.ts';
import { canEdit, hostInfo } from '../lib/sharing.ts';
import { buildTree, canDrop, isSameKind, SHARED_GROUP, type TreeItem } from '../lib/tree.ts';
import { useSize } from '../lib/useSize.ts';
import { activeWorkspace, getReady, inOrder, useReady } from '../stores/data.ts';
import { useTabs } from '../stores/tabs.ts';
import { openDialog, useUi } from '../stores/ui.ts';
import { Viewers } from './People.tsx';
import {
  Button,
  IconButton,
  inputStyle,
  Menu,
  methodColor,
  RightClickMenu,
  statusColor,
  type MenuEntry,
} from './ui.tsx';

const refOf = ({ type, id }: TreeItem): RecordRef | undefined =>
  type === 'group' ? undefined : { type, id };

/** What may be changed: our own items, and what others let us edit while they are online. */
const isEditable = (item: TreeItem) => item.type !== 'group' && canEdit(item.rootId, getReady());
const editableRef = (item: TreeItem) => (isEditable(item) ? refOf(item) : undefined);

/** Something shared can be renamed by editors, but only its owner can delete or move it. */
const isSharedRoot = (item: TreeItem) => item.hostPeerId !== null && item.id === item.rootId;
const removableRef = (item: TreeItem) => (isSharedRoot(item) ? undefined : editableRef(item));

/** macOS has no key for this, so the event is made here. */
function openMenuAt(element: Element): void {
  const { left, bottom } = element.getBoundingClientRect();
  element.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, clientX: left + 40, clientY: bottom }),
  );
}

/** Moves an item one place up or down among its neighbours. */
function shiftItem(node: NodeApi<TreeItem>, step: -1 | 1): void {
  const item = removableRef(node.data);
  const siblings = (node.parent?.children ?? []).filter(({ data }) => isSameKind(node.data, data));
  const index = siblings.findIndex((sibling) => sibling.id === node.id);
  if (!item || !siblings[index + step]) return;
  const parent = node.parent && !node.parent.isRoot ? (refOf(node.parent.data) ?? null) : null;
  const before = siblings[step === 1 ? index + 2 : index - 1];
  moveItem(item, parent, before?.id ?? null);
}

/** Groups of entries, with lines between those that are not empty. */
const joinGroups = (groups: MenuEntry[][]): MenuEntry[] =>
  groups
    .filter((group) => group.length > 0)
    .flatMap((group, i) => (i > 0 ? ['line', ...group] : group));

function entriesFor(item: TreeItem, sharedIds: ReadonlySet<string>): MenuEntry[] {
  const ref = refOf(item);
  if (!ref) return [];
  const { id, name, type } = item;
  const isOwn = item.hostPeerId === null;
  const isRoot = isSharedRoot(item);
  const canChange = isEditable(item);
  const isParent = type === 'project' || type === 'folder';
  const making: MenuEntry[] = [
    ...requestTypes.map((type) => ({
      label: newRequestLabel(type),
      run: () => createRequest(ref, type),
    })),
    { label: 'New folder…', run: () => createFolder(ref) },
    ...(type === 'project' ? [{ label: 'New document…', run: () => createDocument(id) }] : []),
  ];
  const opening: MenuEntry = isParent
    ? {
        label: type === 'project' ? 'Auth, scripts and variables' : 'Auth and scripts',
        run: () => openPage(type === 'project' ? 'project' : 'folder', id),
      }
    : { label: 'Open', run: () => openRecord(ref) };
  const canShare = isOwn && (type === 'project' || type === 'document');
  return joinGroups([
    isParent && canChange ? making : [],
    [opening, ...(isParent ? [{ label: 'Run…', run: () => openRunner(id) }] : [])],
    [
      ...(canChange ? [{ label: 'Rename…', run: () => renameItem(ref, name) }] : []),
      ...(canChange && !isRoot ? [{ label: 'Duplicate', run: () => duplicateItem(ref) }] : []),
      ...(canChange && !isRoot && (type === 'folder' || type === 'request' || type === 'document')
        ? [{ label: 'Move to…', run: () => openDialog({ kind: 'move', itemId: id, name }) }]
        : []),
      ...(isRoot && type === 'project'
        ? [{ label: 'Duplicate to my projects', run: () => duplicateItem(ref) }]
        : []),
      ...(!isOwn && type === 'document'
        ? [{ label: 'Duplicate to my projects…', run: () => copyDocument(id) }]
        : []),
    ],
    [
      ...(canShare
        ? [
            {
              label: sharedIds.has(id) ? 'Sharing…' : 'Share on local network…',
              run: () => openShare(id),
            },
          ]
        : []),
      ...(type === 'project' || isRoot || (type === 'document' && sharedIds.has(id))
        ? [{ label: 'Activity', run: () => openActivity(id) }]
        : []),
    ],
    type === 'project'
      ? [
          { label: 'API docs', run: () => openPage('docs', id) },
          { label: 'Export…', run: () => openDialog({ kind: 'export', projectId: id }) },
        ]
      : [],
    [
      ...(isRoot ? [{ label: `Leave ${type}…`, danger: true, run: () => leaveRoot(id) }] : []),
      ...(canChange && !isRoot
        ? [{ label: 'Delete', danger: true, run: () => deleteItem(ref, name) }]
        : []),
    ],
  ]);
}

/** Which folders are open, kept while the sidebar shows something else. */
const openFolders: Record<string, boolean> = { [SHARED_GROUP]: true };

export function ProjectSidebar() {
  const { projects, folders, requests, examples, documents } = useReady((s) => s);
  const workspaceId = useReady((s) => activeWorkspace(s).id);
  const activeRecordId = useTabs((s) => s.tabs.find((t) => t.id === s.activeTabId)?.recordId);
  const [search, setSearch] = useState('');
  const [treeRef, { width, height }] = useSize();
  const tree = useRef<TreeApi<TreeItem>>(null);
  const [menuItem, setMenuItem] = useState<TreeItem>();
  const items = useMemo(
    () => buildTree({ projects, folders, requests, examples, documents }, workspaceId),
    [projects, folders, requests, examples, documents, workspaceId],
  );

  const sharedIds = useSharedIds();
  const revealed = useUi((s) => s.revealed);
  useEffect(() => {
    if (!revealed) return;
    const folder = folders.get(revealed);
    const item = folder ?? requests.get(revealed) ?? documents.get(revealed);
    if (!item) return;
    let parent = folder ? folder.parentId : requests.get(revealed)?.folderId;
    tree.current?.open(SHARED_GROUP);
    if (item.projectId) tree.current?.open(item.projectId);
    while (parent) {
      tree.current?.open(parent);
      parent = folders.get(parent)?.parentId;
    }
    useUi.setState({ revealed: undefined });
  }, [revealed, folders, requests, documents]);

  return (
    <nav aria-label="Projects" className="flex h-full flex-col bg-panel">
      <WorkspaceSwitcher />
      <div className="flex items-center gap-1 px-2 pb-2">
        <div className="relative min-w-0 flex-1">
          <Search size={13} className="absolute top-2 left-2 text-muted" />
          <input
            type="search"
            aria-label="Search projects"
            placeholder="Search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className={`${inputStyle} w-full pl-7`}
          />
        </div>
        <IconButton label="New project" onClick={createProject}>
          <Plus size={15} />
        </IconButton>
        <IconButton label="Import" onClick={() => openDialog({ kind: 'import' })}>
          <FileUp size={14} />
        </IconButton>
      </div>
      {items.length === 0 ? (
        <div className="px-4 py-6 text-center text-muted">
          <p className="mb-3">Projects hold your requests, in folders if you like.</p>
          <div className="flex flex-col items-center gap-2">
            <Button onClick={createProject}>Create a project</Button>
            <Button variant="quiet" onClick={() => openDialog({ kind: 'import' })}>
              Import one
            </Button>
          </div>
        </div>
      ) : (
        <RightClickMenu entries={menuItem ? entriesFor(menuItem, sharedIds) : []}>
          <div
            ref={treeRef}
            className="min-h-0 flex-1"
            onKeyDown={(event) => {
              // The row with the focus, which the tree itself can be slow to notice.
              const row = (event.target as Element).querySelector(':scope > [data-item-id]');
              const node = row && tree.current?.get(row.getAttribute('data-item-id'));
              if (!node) return;
              const editable = editableRef(node.data);
              if (event.key === 'F2') {
                if (editable) renameItem(editable, node.data.name);
              } else if (event.key === 'F10' && event.shiftKey) openMenuAt(event.target as Element);
              else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                shiftItem(node, event.key === 'ArrowUp' ? -1 : 1);
              } else return;
              event.preventDefault();
              event.stopPropagation();
            }}
            onContextMenuCapture={(event) => {
              const target = event.target as Element;
              // The keyboard acts on the row around it, which has the focus.
              const row =
                target.closest('[data-item-id]') ?? target.querySelector(':scope > [data-item-id]');
              const node = row
                ? tree.current?.get(row.getAttribute('data-item-id'))
                : event.button !== 2 && tree.current?.focusedNode;
              if (node && node.data.type !== 'group') setMenuItem(node.data);
              else event.preventDefault();
            }}
          >
            <Tree
              ref={tree}
              aria-label="Project tree"
              data={items}
              width={width}
              height={height}
              rowHeight={26}
              indent={14}
              openByDefault={false}
              initialOpenState={openFolders}
              onToggle={(id) => {
                openFolders[id] = tree.current?.isOpen(id) ?? false;
              }}
              disableMultiSelection
              {...(activeRecordId ? { selection: activeRecordId } : {})}
              searchTerm={search.trim()}
              searchMatch={(node, term) => matches(node.data, term, requests.get(node.id)?.url)}
              disableDrag={(item) => search.trim() !== '' || !removableRef(item)}
              disableDrop={({ parentNode, dragNodes }) => {
                const parent = parentNode.isRoot ? null : parentNode.data;
                return dragNodes.some((node) => !canDrop(node.data, parent, isEditable));
              }}
              onMove={({ dragNodes, parentNode, index }) => {
                const [dragged] = dragNodes;
                const item = dragged && removableRef(dragged.data);
                if (!item) return;
                const siblings = parentNode ? parentNode.data.children : items;
                // The index counts the dragged item itself if it is already in this list.
                const next = siblings
                  ?.slice(index)
                  .find((child) => child.id !== dragged.id && isSameKind(dragged.data, child));
                moveItem(
                  item,
                  parentNode ? (refOf(parentNode.data) ?? null) : null,
                  next?.id ?? null,
                );
              }}
              onActivate={(node) => {
                const item = refOf(node.data);
                if (item) openRecord(item);
              }}
              onDelete={({ nodes }) => {
                for (const { data } of nodes) {
                  const item = removableRef(data);
                  if (item) deleteItem(item, data.name);
                }
              }}
            >
              {Row}
            </Tree>
          </div>
        </RightClickMenu>
      )}
    </nav>
  );
}

const matches = (item: TreeItem, term: string, url = '') =>
  item.type !== 'group' &&
  `${item.name} ${item.badge} ${url}`.toLowerCase().includes(term.toLowerCase());

function Row({ node, style, dragHandle }: NodeRendererProps<TreeItem>) {
  const { type, name, badge, children, rootId, hostPeerId } = node.data;
  const sharedIds = useSharedIds();
  const lan = useReady((s) => s.lan);
  const host = rootId === node.id && hostPeerId ? hostInfo(lan, hostPeerId) : undefined;
  const isOpenInTab = useTabs(
    (s) => s.tabs.find((t) => t.id === s.activeTabId)?.recordId === node.id,
  );
  const Arrow = node.isOpen ? ChevronDown : ChevronRight;
  const FolderIcon = node.isOpen ? FolderOpen : Folder;
  return (
    <div
      ref={dragHandle}
      style={style}
      data-item-id={node.id}
      onClick={() => type !== 'request' && node.isInternal && node.toggle()}
      className={`group mx-1.5 flex h-6.5 items-center gap-1 rounded pr-1 ${
        node.willReceiveDrop ? 'ring-1 ring-accent' : ''
      } ${isOpenInTab ? 'bg-selected' : 'hover:bg-hover'} ${node.isFocused ? 'outline-1 -outline-offset-1 outline-accent' : ''}`}
    >
      <span
        className="flex w-4 shrink-0 justify-center text-muted"
        onClick={(event) => {
          if (!children) return;
          event.stopPropagation();
          node.toggle();
        }}
      >
        {children && children.length > 0 && <Arrow size={13} />}
      </span>
      {type === 'group' && <Users size={14} className="shrink-0 text-muted" />}
      {type === 'project' && <Library size={14} className="shrink-0 text-accent" />}
      {type === 'folder' && <FolderIcon size={14} className="shrink-0 text-muted" />}
      {type === 'document' && <FileText size={14} className="shrink-0 text-muted" />}
      {type === 'request' && (
        <span
          className={`w-9 shrink-0 overflow-hidden text-[10px] font-bold ${methodColor(badge)}`}
        >
          {badge.slice(0, 5)}
        </span>
      )}
      {type === 'example' && (
        <span className={`shrink-0 text-[10px] font-bold ${statusColor(Number(badge))}`}>
          {badge}
        </span>
      )}
      <span className={`min-w-0 flex-1 truncate ${type === 'project' ? 'font-medium' : ''}`}>
        {name}
      </span>
      <Viewers itemId={node.id} />
      {host && (
        <span
          title={host.isOnline ? `Shared by ${host.name}` : `${host.name} is offline`}
          className="flex max-w-24 shrink-0 items-center gap-1 text-xs text-muted"
        >
          {!host.isOnline && <WifiOff size={11} aria-hidden className="shrink-0" />}
          <span className="truncate">{host.name}</span>
          {!host.isOnline && <span className="sr-only">, offline</span>}
        </span>
      )}
      {sharedIds.has(node.id) && (
        <span title="Shared on the local network" className="shrink-0 text-muted">
          <Users size={12} aria-hidden />
          <span className="sr-only">, shared</span>
        </span>
      )}
      {/* For the mouse. By keyboard, Shift+F10 opens the same menu. */}
      {type !== 'group' && (
        <span
          aria-hidden
          className="opacity-0 group-hover:opacity-100 has-data-[state=open]:opacity-100"
          onClick={(event) => event.stopPropagation()}
        >
          <Menu entries={entriesFor(node.data, sharedIds)}>
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Actions for ${name}`}
              className="flex size-5 items-center justify-center rounded text-muted hover:text-ink"
            >
              <MoreHorizontal size={14} />
            </button>
          </Menu>
        </span>
      )}
    </div>
  );
}

function useSharedIds(): ReadonlySet<string> {
  const shares = useReady((s) => s.lan.shares);
  return useMemo(() => new Set(shares.map(({ rootId }) => rootId)), [shares]);
}

function WorkspaceSwitcher() {
  const workspaces = useReady((s) => s.workspaces);
  const current = useReady(activeWorkspace);
  return (
    <div className="p-2">
      <Menu
        entries={[
          ...inOrder(workspaces.values()).map(({ id, name }) => ({
            label: name,
            checked: id === current.id,
            run: () => switchWorkspace(id),
          })),
          'line',
          { label: 'New workspace…', run: createWorkspace },
          { label: 'Rename workspace…', run: renameWorkspace },
          {
            label: 'Delete workspace',
            danger: true,
            disabled: workspaces.size === 1,
            run: deleteWorkspace,
          },
        ]}
      >
        <button
          type="button"
          aria-label={`Workspace: ${current.name}`}
          className="flex h-7 w-full items-center gap-2 rounded px-2 text-left font-semibold hover:bg-hover"
        >
          <span className="min-w-0 flex-1 truncate">{current.name}</span>
          <ChevronsUpDown size={13} className="text-muted" />
        </button>
      </Menu>
    </div>
  );
}
