/** The part of a filter that is compared with topics. Shared subscriptions have a group first. */
const withoutGroup = (filter: string) => filter.replace(/^\$share\/[^/]*\//, '');

const byteLength = (text: string) => new TextEncoder().encode(text).length;

function commonProblem(text: string): string | undefined {
  if (text === '') return 'Enter a topic.';
  if (text.includes('\0')) return 'A topic cannot hold a null character.';
  if (byteLength(text) > 65_535) return 'This topic is too long.';
  return undefined;
}

/** What is wrong with a topic to publish to. */
export function topicProblem(topic: string): string | undefined {
  if (/[+#]/.test(topic)) return 'Wildcards (+ and #) only work in subscriptions.';
  return commonProblem(topic);
}

/** What is wrong with a topic filter of a subscription. */
export function filterProblem(filter: string): string | undefined {
  const problem = commonProblem(filter);
  if (problem) return problem;
  if (/^\$share(\/|$)/.test(filter) && !/^\$share\/[^/+#]+\/./.test(filter)) {
    return 'Write a shared subscription as $share/group/topic.';
  }
  const levels = withoutGroup(filter).split('/');
  if (levels.some((level) => level.includes('+') && level !== '+')) {
    return 'A + must be a whole level, as in home/+/light.';
  }
  const hash = levels.findIndex((level) => level.includes('#'));
  if (hash !== -1 && (levels[hash] !== '#' || hash !== levels.length - 1)) {
    return 'A # must be the whole last level, as in home/#.';
  }
  return undefined;
}

/** Whether a subscription gets the messages of a topic. */
export function matchesTopic(filter: string, topic: string): boolean {
  const wanted = withoutGroup(filter).split('/');
  const levels = topic.split('/');
  // Topics of the broker itself are not part of "everything".
  if (topic.startsWith('$') && /^[+#]$/.test(wanted[0] ?? '')) return false;
  for (const [i, level] of wanted.entries()) {
    if (level === '#') return true;
    if (i >= levels.length || (level !== '+' && level !== levels[i])) return false;
  }
  return wanted.length === levels.length;
}

/** Whether a filter asks for everything on the broker. */
export const isEverything = (filter: string): boolean =>
  /^(?:\+\/)*#$/.test(withoutGroup(filter.trim()));
