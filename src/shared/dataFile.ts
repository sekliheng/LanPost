/** Rows for the runner. Each one is used by one iteration. */
export interface DataFile {
  columns: string[];
  rows: Record<string, unknown>[];
}

export class DataFileError extends Error {}

export const MAX_ROWS = 50_000;

/** Reads a CSV file with a header row, or a JSON list of objects. */
export function readDataFile(source: string, isJson: boolean): DataFile {
  const text = source.replace(/^\uFEFF/, '');
  const rows = isJson ? readJson(text) : readCsv(text);
  if (rows.length === 0) throw new DataFileError('This file has no rows.');
  if (rows.length > MAX_ROWS) {
    throw new DataFileError(`This file has more than ${MAX_ROWS.toLocaleString('en')} rows.`);
  }
  return { columns: [...new Set(rows.flatMap((row) => Object.keys(row)))], rows };
}

function readJson(text: string): Record<string, unknown>[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new DataFileError(`This is not valid JSON. ${(error as Error).message}`);
  }
  if (!Array.isArray(data)) {
    throw new DataFileError('The JSON has to be a list, with one object for each iteration.');
  }
  return data.map((row: unknown, index) => {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) {
      throw new DataFileError(`Item ${index + 1} of the list is not an object.`);
    }
    return Object.fromEntries(Object.entries(row));
  });
}

function readCsv(text: string): Record<string, unknown>[] {
  const [header, ...lines] = splitCsv(text);
  if (!header) return [];
  const names = header.cells.map((name) => name.trim());
  const [repeated] = names.filter((name, index) => names.indexOf(name) !== index);
  if (names.includes('')) throw new DataFileError('A column has no name in the first row.');
  if (repeated !== undefined) {
    throw new DataFileError(`The column “${repeated}” is in the first row twice.`);
  }
  return lines.map(({ line, cells }) => {
    if (cells.length > names.length) {
      throw new DataFileError(
        `Line ${line} has ${cells.length} values, but there are ${names.length} columns. Put quotes around values that contain a comma.`,
      );
    }
    return Object.fromEntries(names.map((name, index) => [name, cells[index] ?? '']));
  });
}

/** Spreadsheets in some languages use semicolons, so the first line decides. */
function separatorOf(text: string): string {
  const first = (/^.*/.exec(text)?.[0] ?? '').replace(/"[^"]*"/g, '');
  const count = (separator: string) => first.split(separator).length;
  return [',', ';', '\t'].reduce((best, next) => (count(next) > count(best) ? next : best));
}

function splitCsv(text: string): { line: number; cells: string[] }[] {
  const separator = separatorOf(text);
  const rows: { line: number; cells: string[] }[] = [];
  let line = 1;
  let start = 1;
  let cells: string[] = [];
  let cell = '';
  let isQuoted = false;
  const endRow = () => {
    cells.push(cell);
    if (cells.length > 1 || cell !== '') rows.push({ line: start, cells });
    cells = [];
    cell = '';
    start = line;
  };
  for (let i = 0; i < text.length; i++) {
    const letter = text.charAt(i);
    if (letter === '\n') line += 1;
    if (isQuoted) {
      if (letter !== '"') cell += letter;
      else if (text.charAt(i + 1) === '"') {
        cell += '"';
        i += 1;
      } else isQuoted = false;
    } else if (letter === '"' && cell === '') isQuoted = true;
    else if (letter === separator) {
      cells.push(cell);
      cell = '';
    } else if (letter === '\n') endRow();
    else if (letter !== '\r' || text.charAt(i + 1) !== '\n') cell += letter;
  }
  if (isQuoted) throw new DataFileError(`A quote that starts near line ${start} is never closed.`);
  endRow();
  return rows;
}
