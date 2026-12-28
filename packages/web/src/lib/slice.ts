import { useSyncExternalStore } from 'react';

const changed = new Set<() => void>();
let isScheduled = false;

function publishAll(): void {
  isScheduled = false;
  const tasks = [...changed];
  changed.clear();
  for (const publish of tasks) {
    publish();
  }
}

/**
 * One independent piece of live state. Readers see a new value at most once per
 * animation frame, however often it is set, and only its own readers render.
 */
export class Slice<Value> {
  #next: Value;
  #published: Value;
  readonly #listeners = new Set<() => void>();
  readonly #publish = () => {
    if (!Object.is(this.#next, this.#published)) {
      this.#published = this.#next;
      for (const listener of this.#listeners) {
        listener();
      }
    }
  };

  constructor(initial: Value) {
    this.#next = initial;
    this.#published = initial;
  }

  /** The latest value, also if it is not published yet. */
  get latest(): Value {
    return this.#next;
  }

  set(value: Value): void {
    this.#next = value;
    changed.add(this.#publish);
    if (!isScheduled) {
      isScheduled = true;
      requestAnimationFrame(publishAll);
    }
  }

  readonly read = (): Value => this.#published;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
}

export function useSlice<Value>(slice: Slice<Value>): Value {
  return useSyncExternalStore(slice.subscribe, slice.read);
}
