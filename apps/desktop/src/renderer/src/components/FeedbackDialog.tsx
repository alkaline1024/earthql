import { UiLabel, AppMessage } from './LocalizedText';
import { useEffect, useRef, useState } from 'react';
import type { ErrorInfo } from '@earthql/core';
import { FEEDBACK_MAX_DESCRIPTION, FEEDBACK_MAX_TITLE, type FeedbackKind, type FeedbackSettings } from '../../../shared/feedback';
import { api, errorInfo, uid } from '../api';
import { ErrorView, Modal, Spinner } from './common';
import { FeedbackScreenshot } from './FeedbackScreenshot';
import { TextEditor } from './TextEditor';
import { useAppLanguage } from '../app-language';
import { localizeUiText } from '../../../shared/ui-labels';

export function FeedbackDialog({ screenshot, onClose }: { screenshot: string | null; onClose: () => void }) {
  const language = useAppLanguage((state) => state.language);
  const [id] = useState(uid);
  const [kind, setKind] = useState<FeedbackKind>('bug');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [image, setImage] = useState(screenshot);
  const [attach, setAttach] = useState(!!screenshot);
  const [settings, setSettings] = useState<FeedbackSettings>();
  const [showSettings, setShowSettings] = useState(false);
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [error, setError] = useState<ErrorInfo>();
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState<string>();
  const busy = useRef(false);
  const ready = !!settings?.endpoint && (settings.bundled || settings.hasKey);

  useEffect(() => {
    let active = true;
    api.feedback.settings().then((value) => {
      if (!active) return;
      setSettings(value);
      setUrl(value.endpoint);
      setShowSettings(!value.bundled && !value.hasKey);
    }).catch((e: unknown) => {
      if (active) { setError(errorInfo(e)); setShowSettings(true); }
    });
    return () => { active = false; };
  }, []);

  async function perform(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(undefined);
    try { await action(); }
    catch (e) { setError(errorInfo(e)); }
    finally { busy.current = false; setPending(false); }
  }

  function saveSettings() {
    void perform(async () => {
      const value = await api.feedback.saveSettings(url, key);
      setSettings(value);
      setUrl(value.endpoint);
      setKey('');
      setShowSettings(false);
    });
  }

  function send() {
    if (!ready || !title.trim()) return;
    void perform(async () => {
      const result = await api.feedback.submit({ id, kind, title, description, screenshot: attach ? image ?? undefined : undefined });
      setReceipt(result.id);
      setImage(null);
    });
  }

  return (
    <Modal title="Send Feedback" onClose={() => { if (!busy.current) onClose(); }} footer={
      <>
        {pending && <Spinner />}
        <span className="spacer" />
        <button className="btn" disabled={pending} onClick={onClose}><UiLabel>{receipt ? 'Done' : 'Cancel'}</UiLabel></button>
        {!receipt && <button className="btn primary" disabled={pending || (showSettings ? !url.trim() : !ready || !title.trim())}
          onClick={showSettings ? saveSettings : send}><UiLabel>{showSettings ? 'Save Settings' : 'Send Feedback'}</UiLabel></button>}
      </>
    }>
      {receipt ? (
        <div className="col" role="status">
          <b><UiLabel>Feedback sent</UiLabel></b>
          <span><UiLabel>Reference</UiLabel> <code>{receipt}</code></span>
        </div>
      ) : (
        <div className="col feedback-form">
          <div className="row">
            <b><UiLabel>{showSettings ? 'Feedback Settings' : 'I’d love to hear from you!'}</UiLabel></b>
            <span className="spacer" />
            {!settings?.bundled && (
              <button className="btn small ghost" disabled={pending} onClick={() => { setShowSettings(!showSettings); setError(undefined); setKey(''); }}>
                {showSettings ? 'Back to report' : 'Feedback Settings'}
              </button>
            )}
          </div>
          {!showSettings && <span className="muted"><AppMessage id="feedbackDialog.foundABugOrHaveAnIdeaEven" /></span>}
          {showSettings ? (
            <>
              <label className="col">Apps Script Web App URL
                <input className="input" type="url" value={url} disabled={pending} onChange={(e) => setUrl(e.target.value)} placeholder="https://script.google.com/macros/s/…/exec" />
              </label>
              <label className="col">Submission key
                <input className="input" type="password" autoComplete="off" value={key} disabled={pending} onChange={(e) => setKey(e.target.value)}
                  placeholder={ready && url.trim() === settings?.endpoint ? 'Stored in Keychain' : '64-character key from your Apps Script setup'} />
              </label>
              <span className="small muted"><AppMessage id="feedbackDialog.useTheSameKeyAsTheFeedbackKey" /></span>
            </>
          ) : (
            <>
              <label className="col"><UiLabel>Type</UiLabel>
                <select className="input" value={kind} disabled={pending} onChange={(e) => setKind(e.target.value === 'suggestion' ? 'suggestion' : 'bug')}>
                  <option value="bug"><UiLabel>Bug</UiLabel></option><option value="suggestion"><UiLabel>Suggestion</UiLabel></option>
                </select>
              </label>
              <label className="col"><UiLabel>Title</UiLabel>
                <input className="input" value={title} maxLength={FEEDBACK_MAX_TITLE} disabled={pending} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <label className="col"><UiLabel>Description (optional)</UiLabel>
                <TextEditor className="textarea feedback-description" value={description} rows={4} label={localizeUiText(language, 'Description (optional)')} maxLength={FEEDBACK_MAX_DESCRIPTION} disabled={pending} onChange={setDescription} />
              </label>
              {image ? (
                <>
                  <div className="row">
                    <label className="check">
                      <input type="checkbox" checked={attach} disabled={pending} onChange={(e) => setAttach(e.target.checked)} /> <UiLabel>Attach screenshot</UiLabel>
                    </label>
                    <span className="spacer" />
                    <button className="btn small ghost" disabled={pending} onClick={() => { setImage(null); setAttach(false); }}><UiLabel>Remove screenshot</UiLabel></button>
                  </div>
                  <FeedbackScreenshot image={image} onEdit={setImage} disabled={pending}
                    onReset={image !== screenshot && screenshot ? () => setImage(screenshot) : undefined} />
                </>
              ) : <span className="small muted"><AppMessage id="feedbackDialog.thisReportWillBeSentWithoutAScreenshot" /></span>}
              {!ready && <span className="small muted"><AppMessage id="feedbackDialog.enterTheUrlAndSubmissionKeyInFeedback" /></span>}
            </>
          )}
          {error && <ErrorView error={error} />}
        </div>
      )}
    </Modal>
  );
}
