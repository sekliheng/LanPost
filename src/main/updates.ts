import { z } from 'zod';
import { APP_NAME, REPOSITORY } from '../shared/app.ts';
import { versionSchema, type UpdateCheck } from '../shared/ipc.ts';
import { emptyRequest, newRow } from '../shared/requests.ts';
import type { BodyStore } from './http/bodyStore.ts';
import { sendRequest, type Network } from './http/engine.ts';
import { AppError } from './services/errors.ts';

/** Leaves out drafts and trial versions. */
export const LATEST_RELEASE = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
export const releasePage = (version: string) =>
  `https://github.com/${REPOSITORY}/releases/tag/v${version}`;

const releaseSchema = z.object({
  tag_name: z
    .string()
    .transform((tag) => tag.replace(/^v/, ''))
    .pipe(versionSchema),
});

/** Numbers are compared as numbers, so 0.10.0 is newer than 0.9.0. */
export function isNewer(version: string, than: string): boolean {
  const [a, b] = [version, than].map((text) => text.split('.').map((part) => parseInt(part, 10)));
  for (let i = 0; i < 3; i++) {
    const difference = (a?.[i] ?? 0) - (b?.[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

interface Tools {
  network: Network;
  bodies: BodyStore;
  /** The version that is running. */
  current: string;
  address?: string;
}

/** Runs only when someone asks for it. Sends nothing but the name and version of the app. */
export async function checkForUpdates(tools: Tools): Promise<UpdateCheck> {
  const { network, bodies, current, address = LATEST_RELEASE } = tools;
  const request = emptyRequest();
  const { outcome } = await sendRequest({
    request: {
      ...request,
      url: address,
      headers: [newRow('Accept', 'application/vnd.github+json')],
      settings: { ...request.settings, timeoutMs: 15_000 },
    },
    network,
    findFile: () => undefined,
    newWriter: () => bodies.newWriter(),
    signal: new AbortController().signal,
  });
  if (!outcome.ok) {
    const { title, hints } = outcome.failure;
    throw new AppError('not_allowed', ['Could not check for updates.', title, ...hints].join(' '));
  }
  bodies.discard(outcome.body);
  if (outcome.status === 403 || outcome.status === 429) {
    throw new AppError(
      'not_allowed',
      'GitHub allows only a number of checks per hour from one network. Try again later.',
    );
  }
  const release = outcome.status === 200 ? readRelease(outcome.body.shown.toString()) : undefined;
  if (release === undefined) {
    throw new AppError(
      'not_found',
      `Could not check for updates. GitHub did not name a release of ${APP_NAME} (status ${outcome.status}). Try again later.`,
    );
  }
  return { version: release, isNewer: isNewer(release, current) };
}

function readRelease(text: string): string | undefined {
  try {
    return releaseSchema.safeParse(JSON.parse(text)).data?.tag_name;
  } catch {
    return undefined;
  }
}
