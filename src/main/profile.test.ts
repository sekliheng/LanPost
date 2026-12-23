import { describe, expect, it } from 'vitest';
import { readProfile } from './profile.ts';

describe('readProfile', () => {
  it('uses the default profile when none is given', () => {
    expect(readProfile(['app', '.'])).toBe('default');
  });

  it('reads the name and ignores case, since some file systems do', () => {
    expect(readProfile(['app', '--profile=User-A'])).toBe('user-a');
  });

  it.each(['', '..', '../other', 'a/b', 'a\\b', '.hidden', 'a'.repeat(33)])(
    'rejects %j',
    (name) => {
      expect(() => readProfile([`--profile=${name}`])).toThrow(/profile name/);
    },
  );
});
