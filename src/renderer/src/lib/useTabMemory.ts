import { useState } from 'react';

const memory = new Map<string, unknown>();

/** Like useState, but keeps the value while another tab is shown. Cleared when the app closes. */
export function useTabMemory<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState(() => (memory.has(key) ? (memory.get(key) as T) : initial));
  const set = (next: T) => {
    memory.set(key, next);
    setValue(next);
  };
  return [value, set];
}

export function forgetTab(tabId: string): void {
  for (const key of memory.keys()) if (key.startsWith(tabId)) memory.delete(key);
}
