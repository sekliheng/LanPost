import type { AppEvent } from '../../shared/ipc.ts';

type Listener = (event: AppEvent) => void;

/** Carries committed changes to windows and, later, LAN peers. */
export class EventBus {
  readonly #listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(event: AppEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        // The change is already saved, so one bad listener must not make it look failed.
        console.error('Event listener failed', error);
      }
    }
  }
}
