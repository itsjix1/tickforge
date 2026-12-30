import { Slice } from './slice.ts';

const SCRIPT = '/sw.js';
/** A reconnect may be the sign of a new version, but many can follow each other. */
const CHECK_EVERY_MS = 30_000;
const ACTIVATION_LIMIT_MS = 10_000;

/**
 * Keeps the stored interface up to date. A new version is loaded in the background and
 * then waits: only `apply` puts it to use, and only for the page in which it is called.
 */
export class AppUpdate {
  readonly isAvailable = new Slice(false);
  #registration: ServiceWorkerRegistration | null = null;
  #checkedAt = 0;

  async start(): Promise<void> {
    if (!('serviceWorker' in navigator)) {
      return; // Also on addresses without TLS. Everything else works the same.
    }
    this.#checkedAt = Date.now();
    let registration: ServiceWorkerRegistration;
    try {
      registration = await navigator.serviceWorker.register(SCRIPT, { updateViaCache: 'none' });
    } catch {
      return; // The server is asleep, or the browser refuses to store anything.
    }
    this.#registration = registration;
    const publish = () => {
      // Without an active version, the new one is the first and does not have to wait.
      if (registration.waiting !== null && registration.active !== null) {
        this.isAvailable.set(true);
      }
    };
    const watch = () => {
      registration.installing?.addEventListener('statechange', publish);
    };
    publish();
    watch();
    registration.addEventListener('updatefound', watch);
  }

  /** Looks for a new version, at most twice a minute. */
  check(): void {
    if (this.#registration !== null && Date.now() - this.#checkedAt >= CHECK_EVERY_MS) {
      this.#checkedAt = Date.now();
      this.#registration.update().catch(() => undefined);
    }
  }

  /** Loads the page again with the newest version. */
  async apply(): Promise<void> {
    if (this.#registration !== null) {
      await activateNewest(this.#registration).catch(() => undefined);
    }
    location.reload();
  }
}

async function activateNewest(registration: ServiceWorkerRegistration): Promise<void> {
  if (registration.waiting === null) {
    await registration.update();
  }
  const worker = registration.waiting ?? registration.installing;
  if (worker === null && navigator.serviceWorker.controller !== registration.active) {
    return; // It is in use already, just not in this page.
  }
  if (worker === null || !(await isActivated(worker))) {
    // The stored page is outdated and cannot be replaced, so it must not be used again.
    await registration.unregister();
  }
}

function isActivated(worker: ServiceWorker): Promise<boolean> {
  return new Promise((resolve) => {
    const follow = () => {
      if (worker.state === 'installed') {
        worker.postMessage('activate');
      } else if (worker.state === 'activated' || worker.state === 'redundant') {
        resolve(worker.state === 'activated');
      }
    };
    worker.addEventListener('statechange', follow);
    setTimeout(() => {
      resolve(false);
    }, ACTIVATION_LIMIT_MS);
    follow();
  });
}

export const appUpdate = new AppUpdate();
