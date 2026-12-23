import React, { createContext, useContext, useMemo, useState } from 'react';
import en from './en.json';
import es from './es.json';

const dictionaries = { en, es };
const defaultLanguage = ['en', 'es'].includes(process.env.REACT_APP_INITIAL_LANGUAGE)
  ? process.env.REACT_APP_INITIAL_LANGUAGE
  : 'es';
const defaultI18n = {
  language: defaultLanguage,
  setLanguage: () => {},
  t(key, variables) {
    const template = dictionaries[defaultLanguage]?.[key] ?? dictionaries.en[key] ?? key;
    return Object.entries(variables || {}).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
      template,
    );
  },
};
const I18nContext = createContext(defaultI18n);

export function I18nProvider({ children, initialLanguage: overrideLanguage }) {
  const initialLanguage = ['en', 'es'].includes(overrideLanguage)
    ? overrideLanguage
    : ['en', 'es'].includes(process.env.REACT_APP_INITIAL_LANGUAGE)
      ? process.env.REACT_APP_INITIAL_LANGUAGE
      : 'es';
  const [language, setLanguage] = useState(initialLanguage);

  const value = useMemo(() => ({
    language,
    setLanguage,
    t(key, variables) {
      const template = dictionaries[language]?.[key] ?? dictionaries.en[key] ?? key;
      return Object.entries(variables || {}).reduce(
        (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
        template,
      );
    },
  }), [language]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
