import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { leave } from './quit.ts';

const broken = () => {
  throw new Error('broken');
};
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => undefined));
afterEach(() => void vi.restoreAllMocks());

it.each([
  ['nothing goes wrong', () => Promise.resolve()],
  ['saying goodbye fails', () => Promise.reject(new Error('broken'))],
  ['saying goodbye fails at once', broken],
  ['saying goodbye never ends', () => new Promise(() => undefined)],
])('cleans up and exits when %s', async (_, goodbye) => {
  const done: string[] = [];
  const cleanUps = [() => void done.push('files'), () => void done.push('database')];
  await leave({ goodbye, cleanUps, exit: () => void done.push('exit'), limitMs: 20 });
  expect(done).toEqual(['files', 'database', 'exit']);
});

it('still closes the database and exits when a clean-up fails', async () => {
  const done: string[] = [];
  await leave({
    goodbye: () => Promise.resolve(),
    cleanUps: [broken, () => void done.push('database')],
    exit: () => void done.push('exit'),
  });
  expect(done).toEqual(['database', 'exit']);
});
