/** Show active saves in place of the pending-changes dot. */
export function SaveIndicator({ saving }: { saving: boolean }) {
  const label = saving ? 'Saving in progress...' : 'Unsaved changes';
  return <span className={saving ? 'spinner save-indicator' : 'unsaved-dot'} role="img" aria-label={label} title={label} />;
}
