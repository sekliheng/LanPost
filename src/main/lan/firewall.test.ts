import { describe, expect, it } from 'vitest';
import { checkWindowsFirewall, judgeFirewall, type FirewallAnswer } from './firewall.ts';

const judge = (answer: Partial<FirewallAnswer>) =>
  judgeFirewall({
    ...{ rules: [], profiles: ['Domain', 'Private', 'Public'], networks: ['Private'] },
    ...answer,
  });
const allow = (profile: string) => ({ action: 'Allow', profile });
const block = (profile: string) => ({ action: 'Block', profile });

describe('the Windows firewall', () => {
  it('lets others in if a rule allows it, or if it is off', () => {
    expect(judge({ rules: [allow('Private')] })).toBe('ok');
    expect(judge({ rules: [allow('Private, Public')], networks: ['Public'] })).toBe('ok');
    expect(judge({ rules: [allow('Any')], networks: ['DomainAuthenticated'] })).toBe('ok');
    expect(judge({ profiles: ['Public'] })).toBe('ok');
    expect(judge({ networks: [] })).toBe('ok');
    expect(judge({ rules: [allow('Private')], networks: ['Public', 'Private'] })).toBe('ok');
  });

  it('keeps others out if the user declined, was not asked, or is on another kind of network', () => {
    expect(judge({ rules: [block('Private'), block('Public')] })).toBe('blocked');
    expect(judge({ rules: [allow('Private'), block('Private')] })).toBe('blocked');
    expect(judge({})).toBe('not_allowed');
    expect(judge({ rules: [allow('Private')], networks: ['Public'] })).toBe('other_network');
  });

  it.runIf(process.platform === 'win32')(
    'can be read without an administrator',
    async () => {
      expect(await checkWindowsFirewall(process.execPath)).not.toBe('unknown');
    },
    30_000,
  );
});
