import { useState } from 'react';
import { version as appVersion } from '../../../../package.json';
import releaseNotes from '../../../../release-notes.json';
import { Modal } from './common';

const languages = ['th', 'en'] as const;
type Language = (typeof languages)[number];

const sections = ['highlights', 'features', 'improvements', 'fixes'] as const;
type ReleaseChanges = Partial<Record<(typeof sections)[number], string[]>>;

const changesByVersion: Partial<Record<string, Record<Language, ReleaseChanges>>> = releaseNotes;
const sectionTitles = {
  th: { highlights: 'ไฮไลต์', features: 'ฟีเจอร์ใหม่', improvements: 'การปรับปรุง', fixes: 'แก้ไขบั๊ก' },
  en: { highlights: 'Highlights', features: 'New features', improvements: 'Improvements', fixes: 'Bug fixes' },
};
const versionOrder = new Intl.Collator('en', { numeric: true });
const releasesUrl = 'https://github.com/alkaline1024/earthql/releases';
const languageKey = 'earthql.releaseNotesLanguage';
const copy = {
  th: {
    language: 'ไทย',
    title: 'มีอะไรใหม่ใน EarthQL',
    languageLabel: 'ภาษา',
    continue: 'ไปต่อ',
    close: 'ปิด',
    releaseLink: 'ดูรายการเปลี่ยนแปลงบน GitHub',
    olderVersions: 'เวอร์ชันก่อนหน้า',
    allReleases: 'ดูทุกเวอร์ชันบน GitHub',
  },
  en: {
    language: 'English',
    title: 'What’s New in EarthQL',
    languageLabel: 'Language',
    continue: 'Continue',
    close: 'Close',
    releaseLink: 'View release notes on GitHub',
    olderVersions: 'Older versions',
    allReleases: 'View all releases on GitHub',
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
    try { return localStorage.getItem(languageKey) === 'th' ? 'th' : 'en'; }
    catch { return 'en'; }
  });
  const labels = copy[language];
  const changes = changesByVersion[version]?.[language];
  const releaseUrl = `${releasesUrl}/tag/v${encodeURIComponent(version)}`;
  const olderVersions = Object.keys(changesByVersion)
    .filter((release) => versionOrder.compare(release, version) < 0)
    .sort((a, b) => versionOrder.compare(b, a));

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
      {changes ? (
        <ReleaseChangeList changes={changes} language={language} />
      ) : (
        <p><a href={releaseUrl} target="_blank" rel="noreferrer">{labels.releaseLink}</a></p>
      )}
      <details className="release-notes-history">
        <summary>{labels.olderVersions}</summary>
        {olderVersions.map((release) => {
          const notes = changesByVersion[release]?.[language];
          return <details className="release-notes-version" key={release}>
            <summary>v{release}</summary>
            {notes ? <ReleaseChangeList changes={notes} language={language} /> :
              <a href={`${releasesUrl}/tag/v${encodeURIComponent(release)}`} target="_blank" rel="noreferrer">{labels.releaseLink}</a>}
          </details>;
        })}
        <a className="release-notes-archive-link" href={releasesUrl} target="_blank" rel="noreferrer">{labels.allReleases}</a>
      </details>
    </Modal>
  );
}

function ReleaseChangeList({ changes, language }: { changes: ReleaseChanges; language: Language }) {
  return <div className="release-notes-sections">
    {sections.map((section) => {
      const items = changes[section];
      if (!items?.length) return null;
      return <section key={section}>
        <h3>{sectionTitles[language][section]}</h3>
        <ul className="release-notes-list">
          {items.map((change) => <li key={change}>{change}</li>)}
        </ul>
      </section>;
    })}
  </div>;
}
