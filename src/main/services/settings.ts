import { z } from 'zod';
import { defaultSettings, settingsSchema, type Settings } from '../../shared/settings.ts';
import type { Db } from '../db/database.ts';
import type { EventBus } from './events.ts';

const windowStateSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  maximized: z.boolean(),
});
export type WindowState = z.infer<typeof windowStateSchema>;

const SETTINGS_KEY = 'app';
const WINDOW_KEY = 'window';

export class SettingsService {
  readonly #db: Db;
  readonly #events: EventBus;

  constructor(db: Db, events: EventBus) {
    this.#db = db;
    this.#events = events;
  }

  get(): Settings {
    const saved = z.record(z.string(), z.unknown()).safeParse(this.#read(SETTINGS_KEY));
    const merged = { ...defaultSettings, ...(saved.success ? saved.data : {}) };
    // One unreadable setting falls back to its default without losing the others.
    return z
      .object({
        theme: settingsSchema.shape.theme.catch(defaultSettings.theme),
        activeWorkspaceId: settingsSchema.shape.activeWorkspaceId.catch(null),
      })
      .parse(merged);
  }

  update(changes: Partial<Settings>): Settings {
    const settings = settingsSchema.parse({ ...this.get(), ...changes });
    this.#write(SETTINGS_KEY, settings);
    this.#events.emit({ type: 'settings', settings });
    return settings;
  }

  getWindowState(): WindowState | undefined {
    return windowStateSchema.safeParse(this.#read(WINDOW_KEY)).data;
  }

  setWindowState(state: WindowState): void {
    this.#write(WINDOW_KEY, windowStateSchema.parse(state));
  }

  #read(key: string): unknown {
    const row = this.#db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      { value: string } | undefined;
    return row && JSON.parse(row.value);
  }

  #write(key: string, value: unknown): void {
    this.#db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), Date.now());
  }
}
