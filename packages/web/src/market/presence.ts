/** Without any input for this long, nobody is assumed to be there. */
const AWAY_AFTER_MS = 10 * 60_000;
/** Phones stop pages in the background, so there is no use in staying connected for long. */
const HIDDEN_AFTER_MS = 60_000;
const CHECK_MS = 15_000;
/** Hosts can put a server to sleep that receives nothing for some minutes. */
const KEEP_AWAKE_MS = 5 * 60_000;

const INPUTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;

/**
 * `hidden` is a page in the background, such as another tab or app. After a minute it
 * becomes `away`, like a visible page that nobody uses for a longer time.
 */
export type PresenceState = 'here' | 'hidden' | 'away';

export interface PresenceEvents {
  readonly onChange: (state: PresenceState) => void;
  /** Called now and then while somebody is here, who may only be reading. */
  readonly onKeepAwake: () => void;
}

/**
 * Tells whether somebody is using this page. A forgotten tab must neither keep the
 * market running nor wake the server up again and again.
 */
export class Presence {
  readonly #events: PresenceEvents;
  #state: PresenceState = 'here';
  #lastInputAt = 0;
  #lastSignalAt = 0;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(events: PresenceEvents) {
    this.#events = events;
  }

  /** Returns the current state. Changes are reported from then on. */
  start(): PresenceState {
    this.#lastInputAt = Date.now();
    this.#lastSignalAt = Date.now();
    this.#state = document.visibilityState === 'visible' ? 'here' : 'hidden';
    this.#timer = setInterval(this.#check, CHECK_MS);
    document.addEventListener('visibilitychange', this.#onInput);
    for (const input of INPUTS) {
      window.addEventListener(input, this.#onInput, { passive: true, capture: true });
    }
    return this.#state;
  }

  stop(): void {
    clearInterval(this.#timer);
    document.removeEventListener('visibilitychange', this.#onInput);
    for (const input of INPUTS) {
      window.removeEventListener(input, this.#onInput, { capture: true });
    }
  }

  readonly #onInput = (): void => {
    this.#lastInputAt = Date.now();
    this.#update(document.visibilityState === 'visible' ? 'here' : 'hidden');
  };

  readonly #check = (): void => {
    const now = Date.now();
    const limit = this.#state === 'hidden' ? HIDDEN_AFTER_MS : AWAY_AFTER_MS;
    if (now - this.#lastInputAt >= limit) {
      this.#update('away');
    } else if (this.#state === 'here' && now - this.#lastSignalAt >= KEEP_AWAKE_MS) {
      this.#lastSignalAt = now;
      this.#events.onKeepAwake();
    }
  };

  #update(state: PresenceState): void {
    if (state !== this.#state) {
      this.#state = state;
      this.#events.onChange(state);
    }
  }
}
