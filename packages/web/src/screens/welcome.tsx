import { useState } from 'react';
import { ApiError, HttpClient } from '@tickforge/client';
import { LogoIcon } from '../components/icons.tsx';
import { LanguageButton } from '../components/shell.tsx';
import { useText } from '../i18n/language.tsx';

export function WelcomeScreen({
  isExpired,
  onStart,
}: {
  readonly isExpired: boolean;
  readonly onStart: (token: string) => void;
}) {
  const { welcome: text, practiceLong } = useText();
  const [isOpening, setIsOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setIsOpening(true);
    setError(null);
    try {
      const { token } = await new HttpClient({ baseUrl: location.origin }).createAccount();
      onStart(token);
    } catch (failure) {
      const isBusy = failure instanceof ApiError && failure.status === 503;
      setError(isBusy ? text.busy : text.failed);
      setIsOpening(false);
    }
  };

  return (
    <div className="welcome">
      <header className="welcome-top">
        <span className="brand">
          <LogoIcon />
          Tickforge
        </span>
        <LanguageButton />
      </header>
      <main id="content" className="welcome-main">
        <p className="badge">{practiceLong}</p>
        <h1>{text.heading}</h1>
        <p className="lead">{text.intro}</p>
        <ul>
          {text.points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
        {isExpired && error === null && (
          <p className="banner" role="status">
            {text.expired}
          </p>
        )}
        {error !== null && (
          <p className="banner banner-error" role="alert">
            {error}
          </p>
        )}
        <button
          type="button"
          className="button button-accent"
          disabled={isOpening}
          onClick={() => void start()}
        >
          {isOpening ? text.starting : text.start}
        </button>
        <p className="note">{text.disclaimer}</p>
      </main>
    </div>
  );
}
