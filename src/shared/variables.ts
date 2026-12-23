/** Highest priority first. */
export const scopeNames = ['local', 'data', 'environment', 'project', 'global'] as const;
export type ScopeName = (typeof scopeNames)[number];

export const scopeLabels: Record<ScopeName, string> = {
  local: 'Script',
  data: 'Data file',
  environment: 'Environment',
  project: 'Project',
  global: 'Global',
};

export interface VariableValue {
  /** Undefined when this computer has no value for a secret. */
  value: string | undefined;
  isSecret: boolean;
}

export type Scopes = Partial<Record<ScopeName, ReadonlyMap<string, VariableValue>>>;

export interface VariableProblem {
  name: string;
  kind: 'undefined' | 'no-value' | 'loop';
}

export interface Resolved {
  text: string;
  problems: VariableProblem[];
  /** Values of the secrets that were used. */
  secrets: string[];
}

/** Matches "{{name}}". Names cannot contain braces. */
export const variablePattern = /\{\{([^{}]+)\}\}/g;

export const isVariableName = (name: string) => /^[^{}$][^{}]*$/.test(name.trim());

const dynamicValues: Record<string, () => string> = {
  $guid: () => crypto.randomUUID(),
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $randomInt: () => String(Math.floor(Math.random() * 1001)),
};

export const dynamicDescriptions: Record<string, string> = {
  $guid: 'A new UUID each time',
  $timestamp: 'The current time in seconds',
  $randomInt: 'A random whole number from 0 to 1000',
};

/** Stops values that refer to each other from growing without end. */
const MAX_REPLACEMENTS = 10_000;

export class VariableSet {
  readonly #scopes: Scopes;

  constructor(scopes: Scopes) {
    this.#scopes = scopes;
  }

  /** Every defined name, those that come first in priority first. */
  names(): string[] {
    return [...new Set(scopeNames.flatMap((s) => [...(this.#scopes[s]?.keys() ?? [])]))];
  }

  find(name: string): (VariableValue & { scope: ScopeName }) | undefined {
    for (const scope of scopeNames) {
      const found = this.#scopes[scope]?.get(name);
      if (found) return { ...found, scope };
    }
    return undefined;
  }

  /**
   * Replaces every "{{name}}", also inside values. One that cannot be replaced is left
   * as it is and listed as a problem. `encode` is applied to each value put in the text.
   */
  resolve(text: string, encode: (value: string) => string = (value) => value): Resolved {
    const problems = new Map<string, VariableProblem>();
    const secrets = new Set<string>();
    let replacements = 0;
    const fail = (name: string, kind: VariableProblem['kind'], original: string) => {
      problems.set(name, { name, kind });
      return original;
    };

    const expand = (part: string, parents: readonly string[]): string =>
      part.replace(variablePattern, (original, inner: string) => {
        const name = inner.trim();
        const dynamic = Object.hasOwn(dynamicValues, name) ? dynamicValues[name] : undefined;
        if (dynamic) return dynamic();
        const found = this.find(name);
        if (!found) return fail(name, 'undefined', original);
        if (found.value === undefined) return fail(name, 'no-value', original);
        if (parents.includes(name) || ++replacements > MAX_REPLACEMENTS) {
          return fail(name, 'loop', original);
        }
        const value = expand(found.value, [...parents, name]);
        if (found.isSecret && value !== '') secrets.add(value);
        return parents.length === 0 ? encode(value) : value;
      });

    return { text: expand(text, []), problems: [...problems.values()], secrets: [...secrets] };
  }
}

interface VariableLike {
  id: string;
  scope: 'global' | 'project' | 'environment';
  projectId: string | null;
  environmentId: string | null;
  key: string;
  isSecret: boolean;
  enabled: boolean;
}

/** Variables that apply to a request in this project with this environment chosen. */
export const variablesInScope = <T extends VariableLike>(
  variables: Iterable<T>,
  { projectId, environmentId }: { projectId: string | null; environmentId: string | null },
): T[] =>
  [...variables].filter(
    (v) =>
      v.enabled &&
      v.key !== '' &&
      (v.scope === 'global' ||
        (v.scope === 'project' && v.projectId === projectId) ||
        (v.scope === 'environment' && v.environmentId === environmentId)),
  );

/** Adds what scripts made on this computer. A variable that is in the table comes first. */
export function addScriptValues(
  scopes: Scopes,
  scope: 'environment' | 'project',
  entries: Iterable<readonly [string, VariableValue]>,
): Scopes {
  return { ...scopes, [scope]: new Map([...entries, ...(scopes[scope] ?? [])]) };
}

/** If a name appears twice in one scope, the last one counts. */
export function buildScopes<T extends VariableLike>(
  variables: readonly T[],
  valueOf: (variable: T) => string | undefined,
): Scopes {
  const scopes: Record<VariableLike['scope'], Map<string, VariableValue>> = {
    environment: new Map(),
    project: new Map(),
    global: new Map(),
  };
  for (const variable of variables) {
    const { key, scope, isSecret } = variable;
    scopes[scope].set(key, { value: valueOf(variable), isSecret });
  }
  return scopes;
}
