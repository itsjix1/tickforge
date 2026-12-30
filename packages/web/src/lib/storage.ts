import type { OrderRequest } from '@tickforge/client';

const TOKEN = 'tickforge.token';
const LANGUAGE = 'tickforge.language';
const TOUR = 'tickforge.tour';
const INSTALL = 'tickforge.install';
const SEASON = 'tickforge.season';
const PENDING_ORDER = 'tickforge.pending-order';

/** Browsers can refuse storage. The interface then works until the page is closed. */
function attempt<Result>(run: () => Result, fallback: Result): Result {
  try {
    return run();
  } catch {
    return fallback;
  }
}

function save(storage: () => Storage, key: string, value: string | null): void {
  attempt(() => {
    if (value === null) {
      storage().removeItem(key);
    } else {
      storage().setItem(key, value);
    }
  }, undefined);
}

const local = () => localStorage;
const session = () => sessionStorage;
const load = (storage: () => Storage, key: string) =>
  attempt(() => storage().getItem(key), null);

export const loadToken = (): string | null => {
  const token = load(local, TOKEN);
  return token !== null && /^[\w-]{1,128}$/.test(token) ? token : null;
};
export const saveToken = (token: string | null) => {
  save(local, TOKEN, token);
};

export const loadLanguage = () => load(local, LANGUAGE);
export const saveLanguage = (language: string) => {
  save(local, LANGUAGE, language);
};

export const isTourDone = () => load(local, TOUR) === 'done';
export const saveTourDone = () => {
  save(local, TOUR, 'done');
};

export const isInstallDismissed = () => load(local, INSTALL) === 'dismissed';
export const saveInstallDismissed = () => {
  save(local, INSTALL, 'dismissed');
};

/** The last season in which this account was used. */
export const loadSeason = (): number | null => {
  const text = load(local, SEASON);
  return text !== null && /^\d{1,9}$/.test(text) ? Number(text) : null;
};
export const saveSeason = (season: number | null) => {
  save(local, SEASON, season === null ? null : String(season));
};

/**
 * An order without a known outcome, kept for a reload of this tab. Asking again
 * with the same ID tells what became of it.
 */
export function loadPendingOrder(): OrderRequest | null {
  const text = load(session, PENDING_ORDER);
  const order = text === null ? null : attempt(() => JSON.parse(text) as unknown, null);
  return typeof order === 'object' && order !== null && 'clientOrderId' in order
    ? (order as OrderRequest)
    : null;
}
export const savePendingOrder = (order: OrderRequest | null) => {
  save(session, PENDING_ORDER, order === null ? null : JSON.stringify(order));
};
