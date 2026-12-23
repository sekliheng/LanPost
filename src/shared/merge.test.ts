import { describe, expect, it } from 'vitest';
import { overlapping, rebase, settle } from './merge.ts';
import { emptyRequest, newRow } from './requests.ts';

const base = { ...emptyRequest(), url: 'http://a', method: 'GET' };

describe('rebasing unsaved edits', () => {
  it('takes what others changed in other fields', () => {
    const mine = { ...base, url: 'http://mine' };
    const now = { ...base, method: 'POST' };
    const result = rebase(base, mine, now);
    expect(result).toEqual({
      draft: { ...base, url: 'http://mine', method: 'POST' },
      base: now,
      conflicts: [],
    });
  });

  it('reports a field that both changed, and keeps our version until it is settled', () => {
    const mine = { ...base, url: 'http://mine', description: 'x' };
    const now = { ...base, url: 'http://theirs', method: 'POST' };
    const result = rebase(base, mine, now);
    expect(result.conflicts).toEqual(['url']);
    expect(result.draft).toMatchObject({ url: 'http://mine', method: 'POST', description: 'x' });
    // Asking again gives the same answer, so it survives a restart.
    expect(rebase(result.base, result.draft, now).conflicts).toEqual(['url']);

    const theirs = settle(result, now, 'url', 'theirs');
    expect(theirs.draft).toMatchObject({ url: 'http://theirs', description: 'x' });
    const kept = settle(result, now, 'url', 'mine');
    expect(kept.draft.url).toBe('http://mine');
    expect(rebase(kept.base, kept.draft, now).conflicts).toEqual([]);
  });

  it('sees the URL and its parameters as one', () => {
    const mine = { ...base, params: [newRow('a', '1')] };
    expect(rebase(base, mine, { ...base, url: 'http://b' }).conflicts).toEqual(['url']);
    expect(overlapping(['params', 'body'], ['pathVariables', 'headers'])).toEqual(['params']);
  });

  it('has no conflict if both made the same change', () => {
    const same = { ...base, url: 'http://same' };
    expect(rebase(base, same, same)).toEqual({ draft: same, base: same, conflicts: [] });
  });
});
