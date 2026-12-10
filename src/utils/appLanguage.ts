import { useCallback, useEffect, useState } from 'react';
import {
  DECISION_BRIEF_LANG_STORAGE_KEY,
  type DecisionBriefLanguage,
} from './buildStockDecisionBrief';

export type AppLanguage = DecisionBriefLanguage;

export const APP_LANGUAGE_EVENT = 'nse-v8-app-language-changed';

export const APP_LANGUAGE_OPTIONS: Array<{
  id: AppLanguage;
  label: string;
  shortLabel: string;
}> = [
  { id: 'hinglish', label: 'Hinglish', shortLabel: 'Hinglish' },
  { id: 'hi', label: 'हिंदी', shortLabel: 'हिंदी' },
  { id: 'en', label: 'English', shortLabel: 'EN' },
];

export function normalizeAppLanguage(raw: unknown): AppLanguage {
  if (raw === 'hinglish' || raw === 'hi' || raw === 'en') {
    return raw;
  }
  return 'hinglish';
}

export function getSavedAppLanguage(): AppLanguage {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return normalizeAppLanguage(window.localStorage.getItem(DECISION_BRIEF_LANG_STORAGE_KEY));
    }
  } catch {
    // ignore storage errors
  }
  return 'hinglish';
}

export function setGlobalAppLanguage(nextLang: AppLanguage): void {
  const normalized = normalizeAppLanguage(nextLang);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DECISION_BRIEF_LANG_STORAGE_KEY, normalized);
    }
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<AppLanguage>(APP_LANGUAGE_EVENT, { detail: normalized })
    );
  }
}

export function useAppLanguage(): [AppLanguage, (lang: AppLanguage) => void] {
  const [language, setLanguageState] = useState<AppLanguage>(() => getSavedAppLanguage());

  useEffect(() => {
    const onCustom = (e: Event) => {
      const detail = (e as CustomEvent<AppLanguage>).detail;
      if (detail === 'hinglish' || detail === 'hi' || detail === 'en') {
        setLanguageState(detail);
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === DECISION_BRIEF_LANG_STORAGE_KEY) {
        setLanguageState(normalizeAppLanguage(e.newValue));
      }
    };

    window.addEventListener(APP_LANGUAGE_EVENT, onCustom);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(APP_LANGUAGE_EVENT, onCustom);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setLanguage = useCallback((nextLang: AppLanguage) => {
    const normalized = normalizeAppLanguage(nextLang);
    setLanguageState(normalized);
    setGlobalAppLanguage(normalized);
  }, []);

  return [language, setLanguage];
}
