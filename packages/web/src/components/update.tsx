import { useEffect, useState } from 'react';
import { useText } from '../i18n/language.tsx';
import { appUpdate } from '../lib/app-update.ts';
import { useSlice } from '../lib/slice.ts';
import { useSession } from '../market/context.ts';

/**
 * Offers a new version. The page is loaded again only on request, and not before the
 * outcome of an order in progress is known.
 */
export function UpdatePrompt() {
  const text = useText().update;
  const { desk, status } = useSession();
  const isAvailable = useSlice(appUpdate.isAvailable);
  const isConnected = useSlice(status) === 'connected';
  const isIdle = useSlice(desk.state).phase === 'idle';
  const [answer, setAnswer] = useState<'later' | 'now' | null>(null);

  useEffect(() => {
    // The server restarts with every new version, which ends all connections.
    if (isConnected) {
      appUpdate.check();
    }
  }, [isConnected]);

  useEffect(() => {
    if (answer === 'now' && isIdle) {
      void appUpdate.apply();
    }
  }, [answer, isIdle]);

  if (!isAvailable || answer === 'later') {
    return null;
  }
  return (
    <div className="notice">
      <span>{answer === 'now' && !isIdle ? text.waiting : text.available}</span>
      <span className="notice-actions">
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setAnswer('later');
          }}
        >
          {text.later}
        </button>
        <button
          type="button"
          className="small-button small-button-primary"
          disabled={answer === 'now'}
          onClick={() => {
            setAnswer('now');
          }}
        >
          {text.now}
        </button>
      </span>
    </div>
  );
}
