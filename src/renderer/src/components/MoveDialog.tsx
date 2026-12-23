import { useState } from 'react';
import { moveItem } from '../lib/actions.ts';
import { canEdit } from '../lib/sharing.ts';
import { buildTree, listTargets } from '../lib/tree.ts';
import { activeWorkspace, getReady } from '../stores/data.ts';
import { closeDialog } from '../stores/ui.ts';
import { Button, inputStyle, Modal } from './ui.tsx';

/** Does by keyboard what dragging to another folder does with the mouse. */
export function MoveDialog({ itemId, name }: { itemId: string; name: string }) {
  const [{ item, targets }] = useState(() => {
    const ready = getReady();
    const tree = buildTree(ready, activeWorkspace(ready).id);
    return listTargets(tree, itemId, ({ rootId }) => canEdit(rootId, ready));
  });
  const [targetId, setTargetId] = useState(targets[0]?.id ?? '');
  const move = () => {
    const target = targets.find(({ id }) => id === targetId);
    closeDialog();
    if (item && target) moveItem(item, { type: target.type, id: target.id }, null);
  };
  if (targets.length === 0) {
    return (
      <Modal title={`Move “${name}”`} onClose={closeDialog}>
        <p>There is no other place for it. Create a folder or project first.</p>
        <div className="mt-4 flex justify-end">
          <Button onClick={closeDialog}>Close</Button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title={`Move “${name}”`} onClose={closeDialog}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          move();
        }}
      >
        <label htmlFor="move-place" className="mb-1 block text-muted">
          Move to
        </label>
        <select
          id="move-place"
          autoFocus
          value={targetId}
          onChange={(event) => setTargetId(event.target.value)}
          className={`${inputStyle} h-8 w-full`}
        >
          {targets.map(({ id, depth, name: label }) => (
            <option key={id} value={id}>
              {'\u2003'.repeat(depth) + label}
            </option>
          ))}
        </select>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button type="submit" variant="primary">
            Move
          </Button>
        </div>
      </form>
    </Modal>
  );
}
