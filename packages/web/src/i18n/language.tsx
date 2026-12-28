import { createContext, use, useLayoutEffect, useState, type ReactNode } from 'react';
import { loadLanguage, saveLanguage } from '../lib/storage.ts';
import { ar } from './ar.ts';
import { en, type Messages } from './en.ts';

export type Language = 'en' | 'ar';

interface LanguageState {
  readonly language: Language;
  readonly text: Messages;
  readonly toggle: () => void;
}

const LanguageContext = createContext<LanguageState | null>(null);

function initialLanguage(): Language {
  const saved = loadLanguage();
  if (saved === 'en' || saved === 'ar') {
    return saved;
  }
  return navigator.language.toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

/** Also sets the language and direction of the document, before anything is painted. */
export function LanguageProvider({ children }: { readonly children: ReactNode }) {
  const [language, setLanguage] = useState(initialLanguage);
  const text = language === 'ar' ? ar : en;

  useLayoutEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    document.title = text.title;
  }, [language, text]);

  const toggle = () => {
    const next = language === 'ar' ? 'en' : 'ar';
    saveLanguage(next);
    setLanguage(next);
  };
  return <LanguageContext value={{ language, text, toggle }}>{children}</LanguageContext>;
}

export function useLanguage(): LanguageState {
  const state = use(LanguageContext);
  if (state === null) {
    throw new Error('LanguageProvider is missing');
  }
  return state;
}

export const useText = (): Messages => useLanguage().text;
