import type { StreamStatus } from '@tickforge/client';
import { useIsOnline } from '../lib/hooks.ts';
import { useSlice } from '../lib/slice.ts';
import { useSession } from './context.ts';

export type ConnectionState = StreamStatus | 'paused' | 'offline';

/** States in which the page tries to connect, which is pointless without a network. */
const TRYING: ReadonlySet<StreamStatus> = new Set([
  'connecting',
  'disconnected',
  'limited',
  'waking',
]);

/**
 * What the page can say about its data. A connection counts more than what the device
 * says about its network, because a server on the same computer needs none.
 */
export function useConnection(): ConnectionState {
  const session = useSession();
  const status = useSlice(session.status);
  const isPaused = useSlice(session.isPaused);
  const isWaking = useSlice(session.isWaking);
  const isOnline = useIsOnline();
  if (isPaused) {
    return 'paused';
  }
  if (!isOnline && TRYING.has(status)) {
    return 'offline';
  }
  return isWaking ? 'waking' : status;
}

/** False as soon as shown prices can be out of date. */
export const useIsLive = () => useSlice(useSession().status) === 'connected';
