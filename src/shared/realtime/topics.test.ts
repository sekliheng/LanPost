import { describe, expect, it } from 'vitest';
import { filterProblem, isEverything, matchesTopic, topicProblem } from './topics.ts';

it.each([
  ['home/light', 'home/light', true],
  ['home/light', 'home/light/1', false],
  ['home/+/light', 'home/kitchen/light', true],
  ['home/+/light', 'home/light', false],
  ['home/+', 'home/', true],
  ['home/#', 'home', true],
  ['home/#', 'home/a/b', true],
  ['home/#', 'homes/a', false],
  ['#', 'any/thing', true],
  ['#', '$SYS/uptime', false],
  ['+/uptime', '$SYS/uptime', false],
  ['$SYS/#', '$SYS/uptime', true],
  ['$share/group/home/+', 'home/x', true],
])('%s and %s: %s', (filter, topic, expected) => {
  expect(matchesTopic(filter, topic)).toBe(expected);
});

describe('problems', () => {
  it.each(['#', '+', 'a/+/b/#', '/', '$share/g/a/#', 'a//b', '{x}'])('accepts %s', (filter) => {
    expect(filterProblem(filter)).toBeUndefined();
  });
  it.each(['', 'a#', 'a/#/b', 'a+/b', '#/a', '$share/a', '$share//a', 'a\0'])(
    'refuses %j',
    (filter) => expect(filterProblem(filter)).toBeDefined(),
  );
  it('refuses wildcards when publishing', () => {
    expect(topicProblem('a/+')).toContain('Wildcards');
    expect(topicProblem('a/#')).toContain('Wildcards');
    expect(topicProblem('')).toBeDefined();
    expect(topicProblem('a/b')).toBeUndefined();
  });
});

it('knows which filters ask for everything', () => {
  expect(['#', ' # ', '+/#', '$share/g/#'].every(isEverything)).toBe(true);
  expect(['a/#', '+', '$SYS/#'].some(isEverything)).toBe(false);
});
