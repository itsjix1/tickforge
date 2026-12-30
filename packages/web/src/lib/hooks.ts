import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

function mediaHook(query: string): () => boolean {
  const media = matchMedia(query);
  const subscribe = (listener: () => void) => {
    media.addEventListener('change', listener);
    return () => {
      media.removeEventListener('change', listener);
    };
  };
  return () => useSyncExternalStore(subscribe, () => media.matches);
}

/** True for one-column layouts, where panels are shown one at a time. */
export const useIsCompact = mediaHook('(max-width: 719px)');

function subscribeResize(listener: () => void): () => void {
  window.addEventListener('resize', listener);
  return () => {
    window.removeEventListener('resize', listener);
  };
}

function subscribeNetwork(listener: () => void): () => void {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

/** False only if the device is certain that it has no network. */
export const useIsOnline = () => useSyncExternalStore(subscribeNetwork, () => navigator.onLine);

/** True once `value` has been true for this long. */
export function useLasting(value: boolean, ms: number): boolean {
  const [isLasting, setIsLasting] = useState(false);
  useEffect(() => {
    if (!value) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setIsLasting(true);
    }, ms);
    return () => {
      clearTimeout(timer);
      setIsLasting(false);
    };
  }, [value, ms]);
  return value && isLasting;
}

/** Newer than the types of the compiler. */
declare global {
  interface Window {
    readonly CloseWatcher?: new () => EventTarget & { destroy(): void };
  }
}

/** Calls `onClose` for Escape and, where the browser supports it, for Android's back button. */
export function useCloseRequest(onClose: () => void): void {
  useEffect(() => {
    if (window.CloseWatcher !== undefined) {
      const watcher = new window.CloseWatcher();
      watcher.addEventListener('close', onClose);
      return () => {
        watcher.destroy();
      };
    }
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('keydown', close);
    };
  }, [onClose]);
}

/** Heights in pixels: everything around the order book, and one row of each side. */
const AROUND_BOOK = 206;
const ROW_PAIR = 48;

/** Price levels per side that fit beside the chart. */
export const useBookRows = () =>
  useSyncExternalStore(subscribeResize, () =>
    Math.min(18, Math.max(12, Math.floor((innerHeight - AROUND_BOOK) / ROW_PAIR))),
  );

export const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export type Screen = 'trade' | 'portfolio' | 'leaderboard' | 'help';

const SCREENS: readonly Screen[] = ['trade', 'portfolio', 'leaderboard', 'help'];

function subscribeHash(listener: () => void): () => void {
  window.addEventListener('hashchange', listener);
  return () => {
    window.removeEventListener('hashchange', listener);
  };
}

/** The screen is part of the URL, so that links and the back button work. */
export function useScreen(): Screen {
  const hash = useSyncExternalStore(subscribeHash, () => location.hash);
  return SCREENS.find((screen) => hash === `#/${screen}`) ?? 'trade';
}

const FLASH: KeyframeAnimationOptions = { duration: 450, easing: 'ease-out' };

function flash(element: HTMLElement | null, color: string): void {
  if (!prefersReducedMotion()) {
    element?.animate([{ backgroundColor: color }, { backgroundColor: 'transparent' }], FLASH);
  }
}

const NEUTRAL = 'rgb(243 242 247 / 14%)';

/**
 * Lights an element up for a moment when `value` changes while it still shows
 * the same `subject`. Works on the element itself, so nothing renders again.
 */
export function useFlash(
  ref: RefObject<HTMLElement | null>,
  subject: unknown,
  value: unknown,
  color = NEUTRAL,
): void {
  const previous = useRef({ subject, value });
  useEffect(() => {
    const { current } = previous;
    if (current.subject === subject && current.value !== value) {
      flash(ref.current, color);
    }
    previous.current = { subject, value };
  }, [ref, subject, value, color]);
}

/** Lights up a row that has just been added to a list. */
export function useFlashWhenNew(ref: RefObject<HTMLElement | null>, isNew: boolean): void {
  const wasNew = useRef(isNew);
  useEffect(() => {
    if (wasNew.current) {
      wasNew.current = false;
      flash(ref.current, NEUTRAL);
    }
  }, [ref]);
}
