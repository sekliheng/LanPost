import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { hasSecretInScript } from '../../../shared/findSecrets.ts';
import { fieldLabel } from '../../../shared/merge.ts';
import type { Folder, Project } from '../../../shared/records.ts';
import type { Auth } from '../../../shared/auth.ts';
import { chooseEnvironment, edit, editField, reportFailure } from '../lib/actions.ts';
import { describeAuth } from '../lib/comparison.ts';
import { useDraft } from '../lib/useDraft.ts';
import { useTabMemory } from '../lib/useTabMemory.ts';
import { ItemAccessContext, useAccess, useHost, useIsShared } from '../lib/sharing.ts';
import { useVariableSet, VariablesContext } from '../lib/variables.ts';
import { getReady, useReady } from '../stores/data.ts';
import { AuthEditor } from './AuthEditor.tsx';
import { Markdown } from './Markdown.tsx';
import { ScriptsEditor } from './ScriptsEditor.tsx';
import { Button, Note } from './ui.tsx';
import { VariablesTable } from './VariablesTable.tsx';

const Gone = ({ what }: { what: string }) => (
  <p className="p-8 text-muted">This {what} was deleted.</p>
);

function Page({
  title,
  help,
  action,
  children,
}: {
  title: string;
  help: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="p-6">
      <div className="mb-5 flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold">{title}</h1>
          <p className="text-muted">{help}</p>
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

const Heading = ({ children }: { children: string }) => (
  <h2 className="mb-2 font-semibold">{children}</h2>
);

/** Comes from an import. */
const Description = ({ text, projectId }: { text: string; projectId: string }) =>
  text.trim() === '' ? null : (
    <section className="mb-8 max-w-3xl">
      <Heading>Description</Heading>
      <Markdown text={text} projectId={projectId} />
    </section>
  );

/** Says whose item this is, and what can still be filled in. */
function SharedNote({ projectId }: { projectId: string }) {
  const host = useHost(projectId);
  const access = useAccess(projectId);
  if (!host) return null;
  return (
    <p className="mb-5 rounded border border-line bg-panel px-3 py-2">
      Shared by {host.name}
      {!host.isOnline && `, who is offline. Nothing here can be changed until ${host.name} is back`}
      {host.isOnline && access === 'view' && `. Only ${host.name} and editors can change it`}
      {host.isOnline && access === 'edit' && '. What you change here is changed for everyone'}. The
      passwords and values you add for this computer are yours alone.
    </p>
  );
}

function SavedAuth({
  item,
  name,
  revision,
  auth,
  place,
}: {
  name: string;
  revision: number;
  item: { type: 'project' | 'folder'; id: string };
  auth: Auth;
  place: { projectId: string; folderId: string | null };
}) {
  const access = useAccess(place.projectId);
  const isReadOnly = access === 'view';
  const draft = useDraft<Auth>(
    auth,
    (next, base) =>
      reportFailure(
        editField({
          ...{ item, base, name, label: 'Auth', mine: describeAuth(next) },
          theirs: () => {
            const now = getReady()[`${item.type}s`].get(item.id);
            return now ? describeAuth(now.auth) : '';
          },
          save: (revision) => edit({ kind: 'updateAuth', item, base: revision, auth: next }),
        }),
      ),
    revision,
  );
  return (
    <ItemAccessContext value={access}>
      <AuthEditor
        auth={draft.value}
        saved={auth}
        onChange={draft.change}
        place={place}
        canInherit={item.type === 'folder'}
        isReadOnly={isReadOnly}
      />
    </ItemAccessContext>
  );
}

type ScriptField = 'preRequestScript' | 'testScript';

/** One script that saves itself. A likely secret waits until the user agrees to share it. */
function useSavedScript(
  item: { type: 'project' | 'folder'; id: string },
  record: Project | Folder,
  field: ScriptField,
  isShared: boolean,
) {
  const saved = record[field];
  const [held, setHeld] = useTabMemory<string | undefined>(`${item.id}:${field}`, undefined);
  const save = (next: string, base = record.revision) =>
    reportFailure(
      editField({
        ...{ item, base, name: record.name, label: fieldLabel(field), mine: next },
        theirs: () => getReady()[`${item.type}s`].get(item.id)?.[field] ?? '',
        save: (revision) =>
          edit({ kind: 'updateScripts', item, base: revision, changes: { [field]: next } }),
      }),
    );
  const draft = useDraft(
    held ?? saved,
    (next, base) => {
      if (isShared && hasSecretInScript(next) && !hasSecretInScript(saved)) {
        setHeld(next);
        return Promise.resolve();
      }
      setHeld(undefined);
      return next === saved ? Promise.resolve() : save(next, base);
    },
    record.revision,
  );
  return {
    value: draft.value,
    change: draft.change,
    isHeld: held !== undefined,
    share: () => {
      if (held === undefined) return;
      void save(held).then(() => setHeld(undefined));
    },
  };
}

function SavedScripts({
  item,
  record,
  projectId,
}: {
  item: { type: 'project' | 'folder'; id: string };
  record: Project | Folder;
  projectId: string;
}) {
  const isReadOnly = useAccess(projectId) === 'view';
  const isShared = useIsShared(projectId);
  const before = useSavedScript(item, record, 'preRequestScript', isShared);
  const after = useSavedScript(item, record, 'testScript', isShared);
  const held = [before, after].filter(({ isHeld }) => isHeld);
  return (
    <section className="mb-8">
      <Heading>Scripts</Heading>
      <p className="mb-2 text-xs text-muted">
        They run for every request in this {item.type}. Scripts of the project come first, then
        those of folders, then those of the request.
      </p>
      <div className="flex h-72 flex-col rounded border border-field">
        <ScriptsEditor
          memoryKey={`${item.id}:script`}
          scripts={{ preRequestScript: before.value, testScript: after.value }}
          {...(!isReadOnly && {
            onChange: ({ preRequestScript, testScript }) => {
              if (preRequestScript !== undefined) before.change(preRequestScript);
              if (testScript !== undefined) after.change(testScript);
            },
          })}
        />
      </div>
      {held.length > 0 && (
        <div role="alert" className="mt-2 flex flex-wrap items-center gap-2">
          <Note tone="warning">
            Not saved yet: this looks like it holds a secret, and the project is shared. Use a
            secret variable instead.
          </Note>
          <Button onClick={() => held.forEach(({ share }) => share())}>Share anyway</Button>
        </div>
      )}
    </section>
  );
}

export function ProjectPage({ id }: { id: string }) {
  const project = useReady((s) => s.projects.get(id));
  const variables = useVariableSet(id);
  if (!project) return <Gone what="project" />;
  return (
    <VariablesContext value={variables}>
      <Page title={project.name} help="Auth, scripts and variables for everything in this project.">
        <SharedNote projectId={id} />
        <Description text={project.description} projectId={id} />
        <section className="mb-8">
          <Heading>Auth</Heading>
          <SavedAuth
            item={{ type: 'project', id }}
            name={project.name}
            revision={project.revision}
            auth={project.auth}
            place={{ projectId: id, folderId: null }}
          />
        </section>
        <SavedScripts item={{ type: 'project', id }} record={project} projectId={id} />
        <section>
          <Heading>Project variables</Heading>
          <VariablesTable projectId={id} environmentId={null} />
        </section>
      </Page>
    </VariablesContext>
  );
}

export function FolderPage({ id }: { id: string }) {
  const folder = useReady((s) => s.folders.get(id));
  const variables = useVariableSet(folder?.projectId ?? null);
  if (!folder) return <Gone what="folder" />;
  const place = { projectId: folder.projectId, folderId: folder.parentId };
  return (
    <VariablesContext value={variables}>
      <Page title={folder.name} help="Auth and scripts for the requests in this folder.">
        <SharedNote projectId={folder.projectId} />
        <Description text={folder.description} projectId={folder.projectId} />
        <section className="mb-8">
          <Heading>Auth</Heading>
          <SavedAuth
            item={{ type: 'folder', id }}
            name={folder.name}
            revision={folder.revision}
            auth={folder.auth}
            place={place}
          />
        </section>
        <SavedScripts item={{ type: 'folder', id }} record={folder} projectId={folder.projectId} />
      </Page>
    </VariablesContext>
  );
}

export function EnvironmentPage({ id }: { id: string }) {
  const environment = useReady((s) => s.environments.get(id));
  const project = useReady((s) => s.projects.get(environment?.projectId ?? ''));
  const chosen = useReady((s) => s.settings.activeEnvironments[environment?.projectId ?? '']);
  const variables = useVariableSet(environment?.projectId ?? null, id);
  if (!environment || !project) return <Gone what="environment" />;
  return (
    <VariablesContext value={variables}>
      <Page
        title={environment.name}
        help={`Environment of “${project.name}”. Its variables come before those of the project.`}
        action={
          chosen === id ? (
            <span className="flex h-7 items-center gap-1.5">
              <Check size={14} aria-hidden className="text-success" /> In use
            </span>
          ) : (
            <Button onClick={() => chooseEnvironment(project.id, id)}>Use this environment</Button>
          )
        }
      >
        <SharedNote projectId={project.id} />
        <VariablesTable projectId={project.id} environmentId={id} />
      </Page>
    </VariablesContext>
  );
}

export function GlobalsPage() {
  const variables = useVariableSet(null);
  return (
    <VariablesContext value={variables}>
      <Page
        title="Global variables"
        help="Available in every project on this computer. They are never shared."
      >
        <VariablesTable projectId={null} environmentId={null} />
      </Page>
    </VariablesContext>
  );
}
