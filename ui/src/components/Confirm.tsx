import { useState } from 'react';

interface Props {
  label: string;
  question: string;
  onConfirm: () => Promise<void> | void;
  disabled?: boolean;
}

/** Two-step destructive button; no browser dialogs. */
export function Confirm({ label, question, onConfirm, disabled }: Props) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!armed) {
    return <button className="small danger" disabled={disabled} onClick={() => setArmed(true)}>{label}</button>;
  }
  return (
    <span className="confirm">
      <span className="muted">{question}</span>
      <button
        className="small danger"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onConfirm();
          } finally {
            setBusy(false);
            setArmed(false);
          }
        }}
      >
        {busy ? 'Working…' : 'Yes'}
      </button>
      <button className="small ghost" disabled={busy} onClick={() => setArmed(false)}>No</button>
    </span>
  );
}
