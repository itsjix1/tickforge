import { createContext, use } from 'react';
import type { MarketSession } from './session.ts';

export const SessionContext = createContext<MarketSession | null>(null);

export function useSession(): MarketSession {
  const session = use(SessionContext);
  if (session === null) {
    throw new Error('SessionContext is missing');
  }
  return session;
}
