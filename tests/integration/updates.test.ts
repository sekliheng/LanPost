import type { RequestListener } from 'node:http';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { BodyStore } from '../../src/main/http/bodyStore.ts';
import type { Network } from '../../src/main/http/engine.ts';
import { checkForUpdates, isNewer, LATEST_RELEASE, releasePage } from '../../src/main/updates.ts';
import { temporaryFolder } from './helpers.ts';
import { startHttp } from './httpServers.ts';

const network: Network = {
  userAgent: 'TreePost/0.2.0',
  proxyFor: () => Promise.resolve(undefined),
  trustedCertificates: () => Promise.resolve([]),
  clientCertificateFor: () => Promise.resolve(undefined),
};
const check = (address: string, current = '0.2.0') =>
  checkForUpdates({
    ...{ network, current, address },
    bodies: new BodyStore(join(temporaryFolder(), 'bodies')),
  });
const answering =
  (status: number, body: unknown): RequestListener =>
  (_, response) =>
    void response.writeHead(status).end(JSON.stringify(body));

it.each([
  ['0.2.1', '0.2.0', true],
  ['0.10.0', '0.9.9', true],
  ['1.0.0', '0.99.0', true],
  ['0.2.0', '0.2.0', false],
  ['0.1.9', '0.2.0', false],
])('%s is newer than %s: %s', (version, than, expected) => {
  expect(isNewer(version, than)).toBe(expected);
});

it('finds a newer release, and knows when there is none', async () => {
  const url = await startHttp(answering(200, { tag_name: 'v0.3.0', body: 'Notes' }));
  expect(await check(url)).toEqual({ version: '0.3.0', isNewer: true });
  expect(await check(url, '0.3.0')).toEqual({ version: '0.3.0', isNewer: false });
});

it('sends nothing but the name and version of the app', async () => {
  let seen: Record<string, unknown> = {};
  const url = await startHttp((request, response) => {
    seen = { ...request.headers };
    response.end('{"tag_name":"v0.2.0"}');
  });
  await check(url);
  expect(seen).toMatchObject({ 'user-agent': 'TreePost/0.2.0' });
  const known = ['accept', 'accept-encoding', 'connection', 'host', 'user-agent'];
  expect(Object.keys(seen).filter((name) => !known.includes(name))).toEqual([]);
});

it.each([
  ['too many checks', 403, {}, 'Try again later'],
  ['no release', 404, {}, 'status 404'],
  ['a strange version', 200, { tag_name: 'v1.0/../../evil' }, 'did not name a release'],
])('explains %s', async (_, status, body, message) => {
  await expect(check(await startHttp(answering(status, body)))).rejects.toThrow(message);
});

it('explains that GitHub cannot be reached', async () => {
  await expect(check('http://127.0.0.1:1/')).rejects.toThrow('Could not check for updates.');
});

it('uses the pages of this project', () => {
  expect(LATEST_RELEASE).toBe('https://api.github.com/repos/sekliheng/TreePost/releases/latest');
  expect(releasePage('0.3.0')).toBe('https://github.com/sekliheng/TreePost/releases/tag/v0.3.0');
});
