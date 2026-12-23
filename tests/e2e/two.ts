import type { Page } from '@playwright/test';
import { chooseFromMenu, enterName, expect, modifier, sidebar } from './launch.ts';

export const url = (page: Page) => page.getByRole('combobox', { name: 'URL' });
export const row = (page: Page, name: string) => sidebar(page).getByRole('treeitem', { name });
export const openNetwork = (page: Page) =>
  page.getByRole('button', { name: 'Network', exact: true }).click();
export const turnOn = async (page: Page) => {
  await openNetwork(page);
  await page.getByRole('switch', { name: 'Share on the local network' }).click();
  await expect(page.getByText(/^On, at 127\.0\.0\.1:/)).toBeVisible();
};

export async function saveRequest(page: Page, address: string, name: string): Promise<void> {
  await page.keyboard.press(`${modifier}+t`);
  await url(page).fill(address);
  await page.keyboard.press(`${modifier}+s`);
  await enterName(page, name);
}

export async function createProject(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Create a project' }).click();
  await enterName(page, name);
}

export async function shareProject(
  page: Page,
  name: string,
  role: 'viewer' | 'editor' = 'viewer',
): Promise<string> {
  await row(page, name).click({ button: 'right' });
  await chooseFromMenu(page, 'Share on local network…');
  await page.getByLabel('Role for new people').selectOption(role);
  await page.getByRole('button', { name: /^Share (project|document)$/ }).click();
  await page.getByRole('button', { name: 'Create invite code' }).click();
  return page.getByRole('textbox', { name: 'Invite code' }).inputValue();
}

/** Two people who share a project with one request. Bob joins with the given role. */
export async function shareWithBob(
  a: Page,
  b: Page,
  address: string,
  role: 'viewer' | 'editor',
): Promise<void> {
  await createProject(a, 'Shop');
  await saveRequest(a, address, 'List');
  await turnOn(a);
  await turnOn(b);
  const code = await shareProject(a, 'Shop', role);
  await b.getByRole('textbox', { name: 'Invite code' }).fill(code);
  await b.getByRole('button', { name: 'Join with code' }).click();
  await expect(a.getByRole('button', { name: 'Remove Bob' })).toBeVisible();
  await a.getByRole('button', { name: 'Done' }).click();
  await row(b, 'Shop').click();
  await row(b, 'List').click();
  await a.getByRole('tab', { name: /List/ }).click();
}
