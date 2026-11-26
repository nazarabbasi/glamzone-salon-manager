import { useState } from 'react'
import Modal from './Modal'

/** Confirmation dialog. `onConfirm` may be async; errors are shown by the caller (toast). */
export default function ConfirmModal({ title, message, confirmLabel = 'Confirm', danger = false, onClose, onConfirm }) {
  const [busy, setBusy] = useState(false)
  async function confirm() {
    setBusy(true)
    try {
      await onConfirm()
    } catch {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={title}
      onClose={onClose}
      busy={busy}
      width={440}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className={`btn ${danger ? 'btn-danger-solid' : 'btn-primary'}`} onClick={confirm} disabled={busy}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </>
      }
    >
      <p className="modal-message">{message}</p>
    </Modal>
  )
}
