import { describe, expect, it } from 'vitest';
import { effectiveAuth, emptyAuth, secretTextSchema, type Auth } from './auth.ts';

const bearer: Auth = { type: 'bearer', token: { text: '{{t}}', secretId: null } };

describe('auth inheritance', () => {
  const find = (folders: Record<string, [Auth, string | null]>, project: Auth) => ({
    folder: (id: string) => {
      const [auth, parentId] = folders[id] ?? [];
      return auth && { id, name: id, auth, parentId: parentId ?? null };
    },
    project: (id: string) => ({ id, name: 'Project', auth: project }),
  });
  const place = { projectId: 'p', folderId: 'inner' };
  const inherit = emptyAuth.inherit;

  it('uses the nearest parent that sets it', () => {
    const chain = find({ inner: [inherit, 'outer'], outer: [bearer, null] }, emptyAuth.basic);
    expect(effectiveAuth(inherit, place, chain)).toEqual({ auth: bearer, from: 'outer' });
    const toProject = find({ inner: [inherit, 'outer'], outer: [inherit, null] }, bearer);
    expect(effectiveAuth(inherit, place, toProject)).toEqual({ auth: bearer, from: 'Project' });
  });

  it('stops at "no auth" and at its own setting', () => {
    const chain = find({ inner: [emptyAuth.none, null] }, bearer);
    expect(effectiveAuth(inherit, place, chain).auth.type).toBe('none');
    expect(effectiveAuth(bearer, place, chain)).toEqual({ auth: bearer, from: undefined });
  });

  it('is "no auth" outside a project, and survives folders in a loop', () => {
    const loop = find({ inner: [inherit, 'outer'], outer: [inherit, 'inner'] }, inherit);
    expect(effectiveAuth(inherit, place, loop).auth.type).toBe('none');
    const nowhere = { projectId: null, folderId: null };
    expect(effectiveAuth(inherit, nowhere, loop).auth.type).toBe('none');
  });
});

it('lets a record hold references to variables, but no typed secret', () => {
  const accepts = (text: string) => secretTextSchema.safeParse({ text, secretId: null }).success;
  expect(['', '{{a}}', '{{a}}{{b}}'].map(accepts)).toEqual([true, true, true]);
  expect(['hunter2', '{{a}}x', 'x{{a}}', '{{a}} '].map(accepts)).toEqual([
    false,
    false,
    false,
    false,
  ]);
});
