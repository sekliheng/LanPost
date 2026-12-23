import {
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Folder,
  FolderOpen,
  Library,
  MoreHorizontal,
  Plus,
  Search,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Tree, type NodeApi, type NodeRendererProps, type TreeApi } from 'react-arborist';
import type { RecordRef } from '../../../shared/records.ts';
import {
  createFolder,
  createProject,
  createRequest,
  createWorkspace,
  deleteItem,
  deleteWorkspace,
  duplicateItem,
  moveItem,
  openPage,
  openRecord,
  renameItem,
  renameWorkspace,
  switchWorkspace,
} from '../lib/actions.ts';
import { buildTree, canDrop, type TreeItem } from '../lib/tree.ts';
import { useSize } from '../lib/useSize.ts';
import { activeWorkspace, inOrder, useReady } from '../stores/data.ts';
import { useTabs } from '../stores/tabs.ts';
import { useUi } from '../stores/ui.ts';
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

const refOf = ({ type, id }: TreeItem): RecordRef => ({ type, id });

/** macOS has no key for this, so the event is made here. */
function openMenuAt(element: Element): void {
  const { left, bottom } = element.getBoundingClientRect();
  element.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, clientX: left + 40, clientY: bottom }),
  );
}

/** Moves an item one place up or down among its neighbours. */
function shiftItem(node: NodeApi<TreeItem>, step: -1 | 1): void {
  const siblings = node.parent?.children ?? [];
  const index = siblings.findIndex((sibling) => sibling.id === node.id);
  if (!siblings[index + step]) return;
  const parent = node.parent && !node.parent.isRoot ? refOf(node.parent.data) : null;
  const before = siblings[step === 1 ? index + 2 : index - 1];
  moveItem(refOf(node.data), parent, before?.id ?? null);
}

function entriesFor(item: TreeItem): MenuEntry[] {
  const ref = refOf(item);
  const isParent = item.type === 'project' || item.type === 'folder';
  return [
    ...(isParent
      ? ([
          { label: 'New request', run: () => createRequest(ref) },
          { label: 'New folder…', run: () => createFolder(ref) },
          'line',
          {
            label: item.type === 'project' ? 'Auth and variables' : 'Auth',
            run: () => openPage(item.type === 'project' ? 'project' : 'folder', item.id),
          },
        ] satisfies MenuEntry[])
      : ([{ label: 'Open', run: () => openRecord(ref) }, 'line'] satisfies MenuEntry[])),
    { label: 'Rename…', run: () => renameItem(ref, item.name) },
    { label: 'Duplicate', run: () => duplicateItem(ref) },
    'line',
    { label: 'Delete', danger: true, run: () => deleteItem(ref, item.name) },
  ];
}

/** Which folders are open, kept while the sidebar shows something else. */
const openFolders: Record<string, boolean> = {};

export function ProjectSidebar() {
  const { projects, folders, requests, examples } = useReady((s) => s);
  const workspaceId = useReady((s) => activeWorkspace(s).id);
  const activeRecordId = useTabs((s) => s.tabs.find((t) => t.id === s.activeTabId)?.recordId);
  const [search, setSearch] = useState('');
  const [treeRef, { width, height }] = useSize();
  const tree = useRef<TreeApi<TreeItem>>(null);
  const [menuItem, setMenuItem] = useState<TreeItem>();
  const items = useMemo(
    () => buildTree({ projects, folders, requests, examples }, workspaceId),
    [projects, folders, requests, examples, workspaceId],
  );

  const revealed = useUi((s) => s.revealed);
  useEffect(() => {
    if (!revealed) return;
    const folder = folders.get(revealed);
    const item = folder ?? requests.get(revealed);
    if (!item) return;
    let parent = folder ? folder.parentId : requests.get(revealed)?.folderId;
    tree.current?.open(item.projectId);
    while (parent) {
      tree.current?.open(parent);
      parent = folders.get(parent)?.parentId;
    }
    useUi.setState({ revealed: undefined });
  }, [revealed, folders, requests]);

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
      </div>
      {items.length === 0 ? (
        <div className="px-4 py-6 text-center text-muted">
          <p className="mb-3">Projects hold your requests, in folders if you like.</p>
          <Button onClick={createProject}>Create a project</Button>
        </div>
      ) : (
        <RightClickMenu entries={menuItem ? entriesFor(menuItem) : []}>
          <div
            ref={treeRef}
            className="min-h-0 flex-1"
            onKeyDown={(event) => {
              // The row with the focus, which the tree itself can be slow to notice.
              const row = (event.target as Element).querySelector(':scope > [data-item-id]');
              const node = row && tree.current?.get(row.getAttribute('data-item-id'));
              if (!node) return;
              if (event.key === 'F2') renameItem(refOf(node.data), node.data.name);
              else if (event.key === 'F10' && event.shiftKey) openMenuAt(event.target as Element);
              else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                shiftItem(node, event.key === 'ArrowUp' ? -1 : 1);
              } else return;
              event.preventDefault();
              event.stopPropagation();
            }}
            onContextMenuCapture={(event) => {
              const row = (event.target as Element).closest('[data-item-id]');
              // The keyboard menu key acts on the focused row.
              const node = row
                ? tree.current?.get(row.getAttribute('data-item-id'))
                : event.button !== 2 && tree.current?.focusedNode;
              if (node) setMenuItem(node.data);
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
              disableDrag={search.trim() !== ''}
              disableDrop={({ parentNode, dragNodes }) => {
                const parent = parentNode.isRoot ? null : parentNode.data;
                return dragNodes.some((node) => !canDrop(node.data, parent));
              }}
              onMove={({ dragNodes, parentNode, index }) => {
                const [dragged] = dragNodes;
                if (!dragged) return;
                const siblings = parentNode ? parentNode.data.children : items;
                // The index counts the dragged item itself if it is already in this list.
                const next = siblings?.slice(index).find((child) => child.id !== dragged.id);
                moveItem(
                  refOf(dragged.data),
                  parentNode ? refOf(parentNode.data) : null,
                  next?.id ?? null,
                );
              }}
              onActivate={(node) => openRecord(refOf(node.data))}
              onDelete={({ nodes }) => {
                for (const { data } of nodes) deleteItem(refOf(data), data.name);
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
  `${item.name} ${item.badge} ${url}`.toLowerCase().includes(term.toLowerCase());

function Row({ node, style, dragHandle }: NodeRendererProps<TreeItem>) {
  const { type, name, badge, children } = node.data;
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
      {type === 'project' && <Library size={14} className="shrink-0 text-accent" />}
      {type === 'folder' && <FolderIcon size={14} className="shrink-0 text-muted" />}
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
      {/* For the mouse. By keyboard, Shift+F10 opens the same menu. */}
      <span
        aria-hidden
        className="opacity-0 group-hover:opacity-100 has-data-[state=open]:opacity-100"
        onClick={(event) => event.stopPropagation()}
      >
        <Menu entries={entriesFor(node.data)}>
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
    </div>
  );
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
