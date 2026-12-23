import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { z } from 'zod';
import type { FirewallStatus } from '../../shared/lan.ts';

const TIME_LIMIT_MS = 20_000;

/** Reading needs no administrator. Names of values are the same in every language of Windows. */
const script = `
$ErrorActionPreference = 'Stop'
$rules = @(Get-NetFirewallApplicationFilter |
  Where-Object { [Environment]::ExpandEnvironmentVariables($_.Program) -ieq $env:LANPOST_PROGRAM } |
  Get-NetFirewallRule |
  Where-Object { "$($_.Direction)" -eq 'Inbound' -and "$($_.Enabled)" -eq 'True' } |
  ForEach-Object { @{ action = "$($_.Action)"; profile = "$($_.Profile)" } })
$profiles = @(Get-NetFirewallProfile | Where-Object { "$($_.Enabled)" -eq 'True' } |
  ForEach-Object { "$($_.Name)" })
$networks = @(Get-NetConnectionProfile | ForEach-Object { "$($_.NetworkCategory)" })
ConvertTo-Json -Compress -Depth 4 @{ rules = $rules; profiles = $profiles; networks = $networks }
`;

const answerSchema = z.object({
  /** Rules for incoming connections to this app. */
  rules: z.array(z.object({ action: z.string(), profile: z.string() })),
  /** Kinds of network for which the firewall is on. */
  profiles: z.array(z.string()),
  /** Kinds of the networks that are connected now. */
  networks: z.array(z.string()),
});
export type FirewallAnswer = z.infer<typeof answerSchema>;

export function judgeFirewall({ rules, profiles, networks }: FirewallAnswer): FirewallStatus {
  const kinds = networks.map((name) => (name === 'DomainAuthenticated' ? 'Domain' : name));
  const guarded = kinds.filter((kind) => profiles.includes(kind));
  // One open network is enough for others to connect.
  if (guarded.length < kinds.length || kinds.length === 0) return 'ok';
  const has = (action: string, kind: string) =>
    rules.some(
      (rule) =>
        rule.action === action &&
        (rule.profile === 'Any' || rule.profile.split(', ').includes(kind)),
    );
  // A rule that blocks counts before one that allows.
  if (guarded.some((kind) => has('Allow', kind) && !has('Block', kind))) return 'ok';
  if (guarded.some((kind) => has('Block', kind))) return 'blocked';
  return rules.some(({ action }) => action === 'Allow') ? 'other_network' : 'not_allowed';
}

/** Asks Windows whether others can connect to this program. Other systems say so themselves. */
export async function checkWindowsFirewall(program: string): Promise<FirewallStatus> {
  if (process.platform !== 'win32') return 'unknown';
  const folder = process.env['SystemRoot'] ?? 'C:\\Windows';
  const shell = join(folder, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoProfile', '-NonInteractive', '-Command', script];
  const env = { ...process.env, LANPOST_PROGRAM: program };
  try {
    const output = await new Promise<string>((resolve, reject) => {
      execFile(shell, args, { env, timeout: TIME_LIMIT_MS, windowsHide: true }, (error, text) =>
        error ? reject(error) : resolve(text),
      );
    });
    return judgeFirewall(answerSchema.parse(JSON.parse(output)));
  } catch (error) {
    // Some companies do not allow PowerShell. The general help still applies.
    console.error('The firewall could not be checked', error);
    return 'unknown';
  }
}
