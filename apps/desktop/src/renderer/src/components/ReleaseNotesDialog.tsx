import { UiLabel } from './LocalizedText';
import { version as appVersion } from '../../../../package.json';
import releaseNotes from '../../../../release-notes.json';
import { useAppLanguage, type AppLanguage } from '../app-language';
import { Modal } from './common';

const sections = ['highlights', 'features', 'improvements', 'fixes'] as const;
type ReleaseChanges = Partial<Record<(typeof sections)[number], string[]>>;

const changesByVersion: Partial<Record<string, Record<AppLanguage, ReleaseChanges>>> = releaseNotes;
const sectionTitles = { highlights: 'Highlights', features: 'New features', improvements: 'Improvements', fixes: 'Bug fixes' };
const versionOrder = new Intl.Collator('en', { numeric: true });
const releasesUrl = 'https://github.com/alkaline1024/earthql/releases';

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
  const language = useAppLanguage((state) => state.language);
  const changes = changesByVersion[version]?.[language];
  const releaseUrl = `${releasesUrl}/tag/v${encodeURIComponent(version)}`;
  const olderVersions = Object.keys(changesByVersion)
    .filter((release) => versionOrder.compare(release, version) < 0)
    .sort((a, b) => versionOrder.compare(b, a));

  return (
    <Modal narrow className="release-notes-dialog" title={language === 'th' ? `มีอะไรใหม่ใน EarthQL ${version}` : `What’s New in EarthQL ${version}`}
      onClose={onClose} footer={
      <>
        <span className="spacer" />
        <button type="button" className="btn primary" autoFocus onClick={onClose}><UiLabel>Continue</UiLabel></button>
      </>
    }>
      {changes ? (
        <ReleaseChangeList changes={changes} language={language} />
      ) : (
        <p><a href={releaseUrl} target="_blank" rel="noreferrer"><UiLabel>View release notes on GitHub</UiLabel></a></p>
      )}
      <details className="release-notes-history">
        <summary><UiLabel>Older versions</UiLabel></summary>
        {olderVersions.map((release) => {
          const notes = changesByVersion[release]?.[language];
          return <details className="release-notes-version" key={release}>
            <summary>v{release}</summary>
            {notes ? <ReleaseChangeList changes={notes} language={language} /> :
              <a href={`${releasesUrl}/tag/v${encodeURIComponent(release)}`} target="_blank" rel="noreferrer"><UiLabel>View release notes on GitHub</UiLabel></a>}
          </details>;
        })}
        <a className="release-notes-archive-link" href={releasesUrl} target="_blank" rel="noreferrer"><UiLabel>View all releases on GitHub</UiLabel></a>
      </details>
    </Modal>
  );
}

function ReleaseChangeList({ changes, language }: { changes: ReleaseChanges; language: AppLanguage }) {
  return <div className="release-notes-sections">
    {sections.map((section) => {
      const items = changes[section];
      if (!items?.length) return null;
      return <section key={section}>
        <h3><UiLabel>{sectionTitles[section]}</UiLabel></h3>
        <ul className="release-notes-list" lang={language}>
          {items.map((change) => <li key={change}>{change}</li>)}
        </ul>
      </section>;
    })}
  </div>;
}
