import { useMemo } from 'react';
import { formatAppMessage, type AppMessageId, type MessageArgs } from '../../shared/ui-labels';
import { create } from 'zustand';

export const APP_LANGUAGES = ['en', 'th'] as const;
export type AppLanguage = (typeof APP_LANGUAGES)[number];

const languageKey = 'earthql.appLanguage';

export function readAppLanguage(storage: Pick<Storage, 'getItem'>): AppLanguage {
  const selected = storage.getItem(languageKey);
  if (selected === 'en' || selected === 'th') return selected;
  return storage.getItem('earthql.releaseNotesLanguage') === 'th' ? 'th' : 'en';
}

export const useAppLanguage = create<{
  language: AppLanguage;
  select: (language: AppLanguage) => void;
}>((set) => {
  let language: AppLanguage = 'en';
  try { language = readAppLanguage(localStorage); }
  catch { /* English is the default when preferences are unavailable. */ }
  return { language, select: (selection) => {
    set({ language: selection });
    try { localStorage.setItem(languageKey, selection); }
    catch { /* The selection still applies to this session. */ }
  } };
});

export function useAppMessage() {
  const language = useAppLanguage((state) => state.language);
  return useMemo(() => <Id extends AppMessageId>(id: Id, ...args: MessageArgs<Id>) => formatAppMessage(language, id, ...args), [language]);
}
