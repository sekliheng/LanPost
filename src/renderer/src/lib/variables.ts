import { createContext, useContext, useMemo } from 'react';
import {
  addScriptValues,
  buildScopes,
  dynamicDescriptions,
  scopeLabels,
  variablePattern,
  variablesInScope,
  VariableSet,
} from '../../../shared/variables.ts';
import type { Tab } from '../../../shared/tabs.ts';
import { getReady, useReady } from '../stores/data.ts';

const HIDDEN = '••••••';

/** The variables that apply where a field is, or undefined where there are none. */
export const VariablesContext = createContext<VariableSet | undefined>(undefined);
export const useVariables = () => useContext(VariablesContext);

/** Secret values stay in main. Here they are only known to exist. */
export function useVariableSet(projectId: string | null, environmentId?: string): VariableSet {
  const variables = useReady((s) => s.variables);
  const localVariables = useReady((s) => s.localVariables);
  const scripted = useReady((s) => s.scriptVariables);
  const chosen = useReady((s) => (projectId ? s.settings.activeEnvironments[projectId] : null));
  const environment = environmentId ?? chosen ?? null;
  return useMemo(() => {
    const list = variablesInScope(variables.values(), { projectId, environmentId: environment });
    let scopes = buildScopes(
      list.sort((a, b) => a.position - b.position),
      ({ id, isSecret, value }) => {
        const local = localVariables.get(id);
        if (isSecret) return local?.kind === 'secret' ? HIDDEN : undefined;
        return local?.kind === 'plain' ? local.value : value;
      },
    );
    for (const [scope, id] of [
      ['environment', environment],
      ['project', projectId],
    ] as const) {
      const made = scripted.get(id ?? '') ?? [];
      scopes = addScriptValues(
        scopes,
        scope,
        made.map(({ key, value }) => [key, { value: value ?? HIDDEN, isSecret: value === null }]),
      );
    }
    return new VariableSet(scopes);
  }, [variables, localVariables, scripted, projectId, environment]);
}

export interface VariableInfo {
  name: string;
  isMissing: boolean;
  /** Where it comes from, or what is wrong. */
  source: string;
  value: string;
}

export function describeVariable(set: VariableSet, name: string): VariableInfo {
  const dynamic = dynamicDescriptions[name];
  if (dynamic) return { name, isMissing: false, source: 'Dynamic', value: dynamic };
  const found = set.find(name);
  if (!found) return { name, isMissing: true, source: 'Not defined', value: '' };
  const source = scopeLabels[found.scope];
  if (found.value === undefined) {
    return { name, isMissing: true, source, value: 'Secret with no value on this computer' };
  }
  const { text, problems } = set.resolve(`{{${name}}}`);
  const [problem] = problems;
  if (problem) {
    const what = {
      loop: 'refers back to itself',
      undefined: 'is not defined',
      'no-value': 'has no value on this computer',
    }[problem.kind];
    return { name, isMissing: true, source, value: `“${problem.name}” ${what}` };
  }
  return { name, isMissing: false, source, value: text === '' ? '(empty)' : text };
}

export interface TextPart {
  text: string;
  /** Set when this part is a variable. */
  variable: string | undefined;
}

export function splitVariables(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(variablePattern)) {
    if (match.index > end) parts.push({ text: text.slice(end, match.index), variable: undefined });
    parts.push({ text: match[0], variable: match[1]?.trim() });
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push({ text: text.slice(end), variable: undefined });
  return parts;
}

/** The project whose variables a tab uses. */
export function projectOfTab({ kind, recordId, projectId }: Tab): string | null {
  const { requests, examples, folders, documents, environments, projects } = getReady();
  const id = recordId ?? '';
  const found = {
    request: () => requests.get(id)?.projectId ?? projectId,
    example: () => requests.get(examples.get(id)?.requestId ?? '')?.projectId,
    project: () => id,
    folder: () => folders.get(id)?.projectId,
    document: () => documents.get(id)?.projectId,
    activity: () => id,
    docs: () => id,
    runner: () => (projects.has(id) ? id : folders.get(id)?.projectId),
    environment: () => environments.get(id)?.projectId,
    globals: () => null,
    cookies: () => null,
    settings: () => null,
    network: () => null,
  }[kind]();
  return found && projects.has(found) ? found : null;
}
