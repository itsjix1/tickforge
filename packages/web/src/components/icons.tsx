import type { ReactNode } from 'react';

function Icon({ children, size = 20 }: { readonly children: ReactNode; readonly size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const TradeIcon = () => (
  <Icon>
    <path d="M6 3v3M6 13v4M14 3v4M14 14v3" />
    <rect x="4" y="6" width="4" height="7" rx="1" />
    <rect x="12" y="7" width="4" height="7" rx="1" fill="currentColor" />
  </Icon>
);

export const PortfolioIcon = () => (
  <Icon>
    <path d="M10 3a7 7 0 1 0 7 7h-7z" />
    <path d="M13 3.2A7 7 0 0 1 16.8 7H13z" />
  </Icon>
);

export const LeaderboardIcon = () => (
  <Icon>
    <path d="M3 17V11h4.5v6M7.5 17V5h5v12M12.5 17V9H17v8M2 17h16" />
  </Icon>
);

export const HelpIcon = () => (
  <Icon>
    <circle cx="10" cy="10" r="7.2" />
    <path d="M7.9 7.9a2.1 2.1 0 1 1 3.1 1.9c-.7.4-1 .8-1 1.5M10 13.8v.1" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon size={16}>
    <path d="M5 5l10 10M15 5L5 15" />
  </Icon>
);

/** Points up or down and never depends on the reading direction. */
export function DirectionIcon({ isUp, size = 10 }: { readonly isUp: boolean; readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" aria-hidden="true" focusable="false">
      <path d={isUp ? 'M5 1.5 9.2 8.5H.8z' : 'M5 8.5.8 1.5h8.4z'} fill="currentColor" />
    </svg>
  );
}

/** The mark of the application: an order book seen from the side. */
export const LogoIcon = () => (
  <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true" focusable="false">
    <path d="M3 6h9M3 11h6M3 16h3" stroke="#f3f2f7" strokeWidth="2.6" strokeLinecap="round" />
    <path d="M23 20h-9M23 15h-6M23 10h-3" stroke="#b8b5ff" strokeWidth="2.6" strokeLinecap="round" />
  </svg>
);
