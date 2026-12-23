import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../services/errors.ts';
import { dispatch, type Handlers } from './dispatch.ts';

const handlersWith = (handlers: Partial<Handlers>) => handlers as Handlers;

describe('dispatch', () => {
  it('rejects bad input before the handler runs', async () => {
    const create = vi.fn();
    const handlers = handlersWith({ 'workspaces:create': create });
    const result = await dispatch(handlers, 'workspaces:create', { name: '   ' });
    expect(result).toEqual({
      ok: false,
      error: { code: 'invalid_input', message: 'Enter a name.' },
    });
    expect(await dispatch(handlers, 'workspaces:create', { name: 'A', extra: 1 })).toMatchObject({
      ok: false,
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('passes on messages written for the user', async () => {
    const handlers = handlersWith({
      'workspaces:list': () => {
        throw new AppError('not_allowed', 'You cannot do that.');
      },
    });
    expect(await dispatch(handlers, 'workspaces:list', undefined)).toEqual({
      ok: false,
      error: { code: 'not_allowed', message: 'You cannot do that.' },
    });
  });

  it('hides internal details and output that breaks the contract', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = handlersWith({
      'workspaces:list': () => {
        throw new Error('SQLITE_BUSY at /Users/someone');
      },
    });
    const invalid = handlersWith({ 'workspaces:list': () => [{ id: 'nope' }] as never });
    for (const handlers of [failing, invalid]) {
      const result = await dispatch(handlers, 'workspaces:list', undefined);
      expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
      expect(JSON.stringify(result)).not.toContain('SQLITE');
    }
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });
});
