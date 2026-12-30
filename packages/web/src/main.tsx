import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import { LanguageProvider } from './i18n/language.tsx';
import { appInstall } from './lib/app-install.ts';
import { appUpdate } from './lib/app-update.ts';
import './styles/fonts.css';
import './styles/base.css';
import './styles/radius.css';
import './styles/layout.css';
import './styles/components.css';

appInstall.start();
if (import.meta.env.PROD) {
  // Afterwards, so that the files of the page itself come first.
  window.addEventListener('load', () => void appUpdate.start());
}

const root = document.getElementById('root');
if (root === null) {
  throw new Error('The page has no root element');
}
createRoot(root).render(
  <StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </StrictMode>,
);
