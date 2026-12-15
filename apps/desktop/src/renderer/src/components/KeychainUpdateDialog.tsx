import { AppMessage, RichAppMessage, UiLabel } from './LocalizedText';
import { useEffect, useState } from "react";
import { api } from "../api";
import { Modal } from "./common";

export function KeychainUpdateDialog({
  deferred,
  manualIds,
  onManualClose,
}: { deferred?: boolean; manualIds?: string[]; onManualClose: () => void }) {
  const [pendingIds, setPendingIds] = useState<string[]>([]);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(0);

  useEffect(() => {
    void api.profiles
      .postUpdateKeychain()
      .then(setPendingIds)
      .catch(() => undefined);
  }, []);

  const manual = manualIds !== undefined;
  if (deferred || (!manual && !pendingIds.length)) return null;
  const ids = manualIds ?? pendingIds;
  const count = ids.length;
  const unavailable = api.platform !== "darwin";
  const canConfirm = !unavailable && count > 0;
  const dismiss = () => {
    if (busy) return;
    setFailed(0);
    if (manual) onManualClose();
    if (pendingIds.length) {
      setPendingIds([]);
      void api.profiles.dismissPostUpdateKeychain().catch(() => undefined);
    }
  };

  async function authorizeAll() {
    setBusy(true);
    let failures = 0;
    for (const [index, id] of ids.entries()) {
      setProgress(index + 1);
      try {
        await api.profiles.authorizeKeychain(id);
      } catch {
        failures++;
      }
    }
    setBusy(false);
    if (failures) setFailed(failures);
    else dismiss();
  }

  return (
    <Modal
      narrow
      title={manual ? "Keychain" : "One quick favor… 🥺👉👈"}
      onClose={dismiss}
      footer={
        <>
          <button className="btn" autoFocus disabled={busy} onClick={dismiss}>
            <UiLabel>{canConfirm ? "When I connect" : "Close"}</UiLabel>
          </button>
          {canConfirm && <button
            className="btn primary"
            disabled={busy || failed > 0}
            onClick={() => void authorizeAll()}
          >
            {busy
              ? <UiLabel>{`Checking ${progress} of ${count}…`}</UiLabel>
              : <UiLabel>{`Confirm all (${count})`}</UiLabel>}
          </button>}
        </>
      }
    >
      {unavailable ? <p><AppMessage id="keychainUpdateDialog.keychainAccessIsAvailableOnMacos" /></p> :
        !count ? <p><AppMessage id="keychainUpdateDialog.thereAreNoSavedConnectionsToCheck" /></p> :
        manual ? <p><AppMessage id="keychainUpdateDialog.checkKeychainAccessForYourSavedConnectionsMacos" /></p> :
        <>
          <p>
            <RichAppMessage id="keychainUpdateDialog.signingHelp" values={{ signing: <b>Ad-Hoc Signing</b>, authorize: <b><AppMessage id="keychainUpdateDialog.authorizeAgain" /></b> }} />
          </p>
          <p><AppMessage id="keychainUpdateDialog.confirmNowOrWhenYouConnect" /></p>
        </>}
      {failed > 0 && (
        <p role="status">
          <UiLabel>{`${failed} still need approval. Try again when connecting.`}</UiLabel>
        </p>
      )}
    </Modal>
  );
}
