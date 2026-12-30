import { useEffect, useId, useRef, useState } from 'react';
import { useText } from '../i18n/language.tsx';
import { appInstall } from '../lib/app-install.ts';
import { useIsCompact } from '../lib/hooks.ts';
import { useSlice } from '../lib/slice.ts';
import { isInstallDismissed, saveInstallDismissed } from '../lib/storage.ts';
import { CloseIcon } from './icons.tsx';

/** What to tap on an iPhone or iPad, where a page cannot ask for the installation. */
function Instructions({ onClose }: { readonly onClose: () => void }) {
  const text = useText().install;
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    // Keeps the focus inside, and closes with Escape and with the back button of Android.
    dialog.current?.showModal();
  }, []);
  return (
    <dialog className="card dialog" ref={dialog} aria-labelledby={heading} onClose={onClose}>
      <h2 id={heading}>{text.heading}</h2>
      <ol>
        {text.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="hint">{text.missing}</p>
      <p className="hint">{text.ownAccount}</p>
      <button
        type="button"
        className="button button-accent"
        onClick={() => {
          dialog.current?.close();
        }}
      >
        {text.close}
      </button>
    </dialog>
  );
}

/** Nothing where the app is installed already or cannot be. */
export function InstallButton() {
  const text = useText().install;
  const way = useSlice(appInstall.way);
  const [showsInstructions, setShowsInstructions] = useState(false);
  if (way === null) {
    return null;
  }
  return (
    <>
      <button
        type="button"
        className="small-button"
        onClick={() => {
          if (way === 'prompt') {
            void appInstall.ask();
          } else {
            setShowsInstructions(true);
          }
        }}
      >
        {text.button}
      </button>
      {showsInstructions && (
        <Instructions
          onClose={() => {
            setShowsInstructions(false);
          }}
        />
      )}
    </>
  );
}

/** A small offer until it is dismissed. The help screen keeps the button. */
export function InstallOffer() {
  const text = useText().install;
  const way = useSlice(appInstall.way);
  const isCompact = useIsCompact();
  const [isDismissed, setIsDismissed] = useState(isInstallDismissed);
  if (way === null || isDismissed) {
    return null;
  }
  return (
    <div className={isCompact ? 'install banner' : 'install'} role="group" aria-label={text.button}>
      <span className="install-text">{text.offer}</span>
      <InstallButton />
      <button
        type="button"
        className="icon-button"
        aria-label={text.dismiss}
        title={text.dismiss}
        onClick={() => {
          saveInstallDismissed();
          setIsDismissed(true);
        }}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
