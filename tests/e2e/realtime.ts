import type { Page } from '@playwright/test';
import { chooseFromMenu, expect, modifier } from './launch.ts';

export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
export const url = (page: Page) => page.getByRole('combobox', { name: 'URL' });
export const log = (page: Page) => page.getByRole('region', { name: 'Messages', exact: true });
export const rows = (page: Page) => log(page).getByRole('listitem');

/** Opens a tab for a new request of this type. */
export async function openRequest(page: Page, type: string, address: string): Promise<void> {
  const isEmpty = (await page.getByRole('tab').count()) === 0;
  if (isEmpty) await button(page, `New ${type} request`).click();
  else {
    await button(page, 'New request').click();
    await chooseFromMenu(page, type);
  }
  // The tab before it has a URL field as well.
  await expect(button(page, 'Connect')).toBeVisible();
  await url(page).fill(address);
}

export async function connect(page: Page): Promise<void> {
  await button(page, 'Connect').click();
  // The whole log is compared, so that a failure shows why.
  await expect(log(page)).toContainText('Connectedfor');
}

export async function write(page: Page, text: string): Promise<void> {
  await page.locator('#request .monaco-editor').click();
  await page.keyboard.press(`${modifier}+a`);
  await page.keyboard.insertText(text);
  // The editor adds closing brackets and quotes itself.
  await page.keyboard.press(
    process.platform === 'darwin' ? 'Shift+Meta+ArrowDown' : 'Shift+Control+End',
  );
  await page.keyboard.press('Delete');
}
