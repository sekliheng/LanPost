/**
 * Re-indents JSON by moving whitespace only. Parsing and printing it would change
 * the data shown: large numbers lose digits and duplicate keys disappear.
 */
export function formatJson(text: string): string {
  const parts: string[] = [];
  let depth = 0;
  let position = 0;
  const token = /"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+|"/gs;
  const newLine = () => `\n${'  '.repeat(Math.max(depth, 0))}`;
  let previous = '';
  let match: RegExpExecArray | null;
  while ((match = token.exec(text))) {
    const [part] = match;
    position = token.lastIndex;
    if (part === '}' || part === ']') {
      depth--;
      if (previous !== '{' && previous !== '[') parts.push(newLine());
      parts.push(part);
    } else {
      if (previous === '{' || previous === '[' || previous === ',') parts.push(newLine());
      if (part === '{' || part === '[') depth++;
      parts.push(part === ':' ? ': ' : part);
    }
    previous = part;
  }
  return position === 0 ? text : parts.join('');
}

export function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const xmlToken =
  /<!--.*?-->|<!\[CDATA\[.*?\]\]>|<\?.*?\?>|<!(?:[^[>]|\[.*?\])*>|<(?:"[^"]*"|'[^']*'|[^>"'])+>|[^<]+|</gs;

/** Indents XML, but leaves an element alone if it holds text, where space would matter. */
export function formatXml(text: string): string {
  const tokens = (text.match(xmlToken) ?? []).map((token) => ({
    token,
    kind: xmlKind(token),
    holdsText: false,
  }));
  const open: typeof tokens = [];
  for (const item of tokens) {
    if (item.kind === 'open') open.push(item);
    else if (item.kind === 'close') open.pop();
    else if (item.kind === 'text') {
      const parent = open.at(-1);
      if (parent) parent.holdsText = true;
    }
  }

  let output = '';
  let previous: string | undefined;
  const path: boolean[] = [];
  for (const { token, kind, holdsText } of tokens) {
    const isInline = path.at(-1) ?? false;
    if (kind === 'space' && !isInline) continue;
    if (kind === 'close') path.pop();
    const isEmptyElement = kind === 'close' && previous === 'open';
    if (output !== '' && !isInline && !isEmptyElement) output += `\n${'  '.repeat(path.length)}`;
    output += token;
    // Everything inside an element that holds text stays inline too.
    if (kind === 'open') path.push(isInline || holdsText);
    previous = kind;
  }
  return output;
}

function xmlKind(token: string): 'text' | 'space' | 'open' | 'close' | 'other' {
  if (token.trim() === '') return 'space';
  if (!token.startsWith('<') || token === '<' || token.startsWith('<![CDATA[')) return 'text';
  if (token.startsWith('</')) return 'close';
  return /^<[!?]/.test(token) || token.endsWith('/>') ? 'other' : 'open';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1000;
    unit++;
  } while (value >= 999.5 && unit < units.length - 1);
  return `${value < 10 ? value.toFixed(2) : value < 100 ? value.toFixed(1) : value.toFixed(0)} ${units[unit]}`;
}

export function formatDuration(ms: number): string {
  if (ms < 10) return `${ms.toFixed(1)} ms`;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}
