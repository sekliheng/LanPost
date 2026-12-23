import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { RecordEvent } from '../../../shared/ipc.ts';
import type { Workspace } from '../../../shared/records.ts';

const workspace = (id: string, revision: number, more: Partial<Workspace> = {}): Workspace => ({
  id,
  revision,
  name: `${id}${revision}`,
  description: '',
  position: 1,
  createdAt: 1,
  updatedAt: revision,
  updatedBy: 'd',
  deletedAt: null,
  ...more,
});
const event = (record: Workspace): RecordEvent => ({
  type: 'record',
  recordType: 'workspace',
  operation: 'update',
  seq: 1,
  record,
});

describe('applyRecordEvent', () => {
  let apply: typeof import('./data.ts').applyRecordEvent;
  beforeAll(async () => {
    vi.stubGlobal('window', {});
    ({ applyRecordEvent: apply } = await import('./data.ts'));
  });

  it('adds in order, replaces and removes', () => {
    const list = apply([workspace('b', 1, { position: 2 })], event(workspace('a', 1)));
    expect(list.map((w) => w.id)).toEqual(['a', 'b']);
    expect(apply(list, event(workspace('a', 2)))[0]?.name).toBe('a2');
    expect(apply(list, event(workspace('a', 2, { deletedAt: 5 }))).map((w) => w.id)).toEqual(['b']);
  });

  it('ignores an event older than what is shown', () => {
    const list = [workspace('a', 3)];
    expect(apply(list, event(workspace('a', 2)))).toBe(list);
  });
});
