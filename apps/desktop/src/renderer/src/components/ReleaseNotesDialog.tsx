import { useState } from 'react';
import { version as appVersion } from '../../../../package.json';
import releaseNotes from '../../../../release-notes.json';
import { Modal } from './common';

const languages = ['th', 'en'] as const;
type Language = (typeof languages)[number];

const changesByVersion: Partial<Record<string, Record<Language, string[]>>> = releaseNotes;
const languageKey = 'earthql.releaseNotesLanguage';
const copy = {
  th: {
    language: 'ไทย',
    title: 'มีอะไรใหม่ใน EarthQL',
    languageLabel: 'ภาษา',
    continue: 'ไปต่อ',
    close: 'ปิด',
    releaseLink: 'ดูรายการเปลี่ยนแปลงบน GitHub',
  },
  en: {
    language: 'English',
    title: 'What’s New in EarthQL',
    languageLabel: 'Language',
    continue: 'Continue',
    close: 'Close',
    releaseLink: 'View release notes on GitHub',
  },
};

export function ReleaseNotesButton({ onOpen }: { onOpen: (trigger: HTMLButtonElement) => void }) {
  return (
    <button type="button" className="btn small ghost no-drag"
      aria-label={`Release notes for EarthQL ${appVersion}`} aria-haspopup="dialog" title="View release notes"
      onClick={(event) => onOpen(event.currentTarget)}>
      v{appVersion}
    </button>
  );
}

export function ReleaseNotesDialog({ version, onClose }: { version: string; onClose: () => void }) {
  const [language, setLanguage] = useState<Language>(() => {
    try { return localStorage.getItem(languageKey) === 'en' ? 'en' : 'th'; }
    catch { return 'th'; }
  });
  const labels = copy[language];
  const changes = changesByVersion[version]?.[language];
  const releaseUrl = `https://github.com/alkaline1024/earthql/releases/tag/v${encodeURIComponent(version)}`;

  function selectLanguage(next: Language) {
    setLanguage(next);
    try { localStorage.setItem(languageKey, next); }
    catch { /* The selected language still applies to the open dialog. */ }
  }

  return (
    <Modal narrow className="release-notes-dialog" lang={language} title={`${labels.title} ${version}`}
      closeLabel={labels.close} onClose={onClose} footer={
      <>
        <div className="row" role="group" aria-label={labels.languageLabel}>
          {languages.map((option) => (
            <button key={option} type="button" lang={option} aria-pressed={language === option}
              className={`btn small ${language === option ? 'primary' : 'ghost'}`}
              onClick={() => selectLanguage(option)}>
              {copy[option].language}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <button type="button" className="btn primary" autoFocus onClick={onClose}>{labels.continue}</button>
      </>
    }>
      {changes?.length ? (
        <ul className="release-notes-list">
          {changes.map((change) => <li key={change}>{change}</li>)}
        </ul>
      ) : (
        <p><a href={releaseUrl} target="_blank" rel="noreferrer">{labels.releaseLink}</a></p>
      )}
    </Modal>
  );
}
