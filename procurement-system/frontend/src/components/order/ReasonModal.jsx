// Small dialog that asks for a reason (or note) and posts it.
// Used for: withdraw request, cancel / decline work order, send bill back, resend bill.
//   <ReasonModal open title="…" label="Reason" required onSubmit={async (text) => …} onClose={…}>
//     optional extra controls (e.g. a choice) rendered above the text box
//   </ReasonModal>
// onSubmit may throw; the error message is shown in the dialog and it stays open.
import { useEffect, useState } from 'react';
import { Modal, Field, Textarea, Button } from '../ui';
import { errMsg } from '../../lib/utils';

export default function ReasonModal({
  open, onClose, onSubmit, title, description, icon, label = 'Reason', placeholder, required = true,
  confirmText = 'Confirm', tone = 'danger', children,
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { if (open) { setText(''); setError(''); } }, [open]);

  const submit = async () => {
    if (required && !text.trim()) { setError(`${label} is required`); return; }
    setBusy(true);
    setError('');
    try {
      await onSubmit(text.trim());
      onClose();
    } catch (e) {
      setError(errMsg(e, 'Something went wrong'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title={title}
      description={description}
      icon={icon}
      tone={tone === 'danger' ? 'danger' : 'default'}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Back</Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} loading={busy} onClick={submit}>{confirmText}</Button>
        </>
      )}
    >
      <div className="space-y-4">
        {children}
        <Field label={label} required={required} error={error}>
          <Textarea rows={3} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} autoFocus />
        </Field>
      </div>
    </Modal>
  );
}
