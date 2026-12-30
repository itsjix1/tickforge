import type { ReactNode } from 'react';
import { useLanguage, useText } from '../i18n/language.tsx';
import { appUpdate } from '../lib/app-update.ts';
import { formatMinute } from '../lib/format.ts';
import { useIsCompact, useLasting, type Screen } from '../lib/hooks.ts';
import { useSlice } from '../lib/slice.ts';
import { useConnection, useIsLive } from '../market/connection.ts';
import { useSession } from '../market/context.ts';
import { HelpIcon, LeaderboardIcon, LogoIcon, PortfolioIcon, TradeIcon } from './icons.tsx';
import { InstallOffer } from './install.tsx';
import { SeasonStatus } from './season.tsx';

export function LanguageButton() {
  const { language, text, toggle } = useLanguage();
  return (
    <button
      type="button"
      className="small-button"
      lang={language === 'ar' ? 'en' : 'ar'}
      title={text.switchLanguage}
      onClick={toggle}
    >
      {text.otherLanguage}
    </button>
  );
}

const ITEMS = [
  { screen: 'trade', Icon: TradeIcon },
  { screen: 'portfolio', Icon: PortfolioIcon },
  { screen: 'leaderboard', Icon: LeaderboardIcon },
  { screen: 'help', Icon: HelpIcon },
] as const;

function Navigation({ screen }: { readonly screen: Screen }) {
  const text = useText().nav;
  return (
    <nav className="nav" aria-label={text.label}>
      <span className="nav-logo">
        <LogoIcon />
      </span>
      {ITEMS.map(({ screen: target, Icon }) => (
        <a
          key={target}
          href={`#/${target}`}
          className="nav-link"
          aria-current={target === screen ? 'page' : undefined}
        >
          <Icon />
          <span className="nav-label">{text[target]}</span>
        </a>
      ))}
    </nav>
  );
}

function ConnectionStatus() {
  const text = useText().status;
  const status = useConnection();
  return (
    <span className={`status status-${status === 'connected' ? 'live' : 'waiting'}`} role="status">
      <span className="status-dot" aria-hidden="true" />
      {text[status]}
    </span>
  );
}

/**
 * A page that returns from the background is connected again after a moment. Until then
 * only the marks next to the prices change, so that nothing jumps under the finger.
 */
const SHORT_BREAK_MS = 700;

/** Appears only after a connection was lost, not while the first one is made. */
function ConnectionBanner() {
  const text = useText().status;
  const session = useSession();
  const status = useConnection();
  const hasData = useSlice(session.book) !== null;
  const lastLiveAt = useSlice(session.lastLiveAt);
  const isBreak = status === 'connecting' || status === 'disconnected';
  const isLongBreak = useLasting(isBreak, SHORT_BREAK_MS);
  if (status === 'unsupported') {
    return (
      <div className="banner banner-row" role="alert">
        <span>{text.outdated}</span>
        <button
          type="button"
          className="small-button"
          onClick={() => void appUpdate.apply()}
        >
          {text.reload}
        </button>
      </div>
    );
  }
  if (status === 'offline') {
    return (
      <div className="banner banner-row" role="status">
        <span>
          {hasData && lastLiveAt !== null
            ? text.offlineSince(formatMinute(lastLiveAt))
            : text.offlineEmpty}
        </span>
      </div>
    );
  }
  if (status === 'paused') {
    return (
      <div className="banner banner-row" role="status">
        <span>{text.pausedLong}</span>
      </div>
    );
  }
  if (status === 'waking') {
    return (
      <div className="banner banner-row" role="status">
        <span>{text.wakingLong}</span>
        <span className="spinner" aria-hidden="true" />
      </div>
    );
  }
  if (status === 'connected' || (status === 'connecting' && !hasData) || (isBreak && !isLongBreak)) {
    return null;
  }
  return (
    <div className="banner banner-row">
      <span>{status === 'limited' ? text.limitedLong : text.stale}</span>
      <button type="button" className="small-button" onClick={session.retryNow}>
        {text.retry}
      </button>
    </div>
  );
}

export function Shell({
  screen,
  offersInstall,
  children,
}: {
  readonly screen: Screen;
  readonly offersInstall: boolean;
  readonly children: ReactNode;
}) {
  const text = useText();
  const isCompact = useIsCompact();
  const isLive = useIsLive();
  return (
    <div className="shell" data-stale={isLive ? undefined : ''}>
      <a className="skip-link" href="#content">
        {text.skipToContent}
      </a>
      <Navigation screen={screen} />
      <div className="shell-main">
        <header className="topbar">
          <span className="brand">
            <span className="brand-logo">
              <LogoIcon />
            </span>
            Tickforge
          </span>
          <span className="badge">{text.practiceLong}</span>
          <SeasonStatus />
          <span className="spacer" />
          {offersInstall && !isCompact && <InstallOffer />}
          <ConnectionStatus />
          <LanguageButton />
        </header>
        <p className="practice-line">
          <span>{text.practiceLong}</span>
          <SeasonStatus />
        </p>
        <ConnectionBanner />
        <main id="content" tabIndex={-1}>
          {children}
        </main>
        {/* Below everything, where its appearance moves nothing. */}
        {offersInstall && isCompact && <InstallOffer />}
      </div>
    </div>
  );
}
