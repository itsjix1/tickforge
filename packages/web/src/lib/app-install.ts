import { Slice } from './slice.ts';

/** Only in browsers based on Chromium. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<{ readonly outcome: 'accepted' | 'dismissed' }>;
}

/**
 * `prompt` opens the question of the browser. An iPhone or iPad has none, so the page can
 * only explain what to do.
 */
export type InstallWay = 'prompt' | 'instructions';

export const isInstalled = () =>
  matchMedia('(display-mode: standalone)').matches ||
  ('standalone' in navigator && navigator.standalone === true);

/** An iPad calls itself a Mac, but no Mac has a touch screen. */
const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);

/** Knows whether and how this page can be installed as an app. */
export class AppInstall {
  readonly way = new Slice<InstallWay | null>(null);
  #question: InstallPromptEvent | null = null;

  /** Early, because the browser announces its question only once. */
  start(): void {
    if (isInstalled()) {
      return;
    }
    if (isIos()) {
      this.way.set('instructions');
      return;
    }
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      this.#question = event as InstallPromptEvent;
      this.way.set('prompt');
    });
    window.addEventListener('appinstalled', () => {
      this.#forget();
    });
  }

  async ask(): Promise<void> {
    const question = this.#question;
    this.#forget(); // Each question can be shown once. The browser may offer another.
    await question?.prompt();
  }

  #forget(): void {
    this.#question = null;
    this.way.set(null);
  }
}

export const appInstall = new AppInstall();
