/** Password field with a show/hide toggle. */
import { useState } from 'react'

export default function PasswordInput({ id, value, onChange, autoComplete = 'current-password', ...rest }) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="input-with-action">
      <input
        id={id}
        className="input"
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        spellCheck={false}
        {...rest}
      />
      <button type="button" className="input-action" onClick={() => setVisible((v) => !v)} tabIndex={-1}>
        {visible ? 'Hide' : 'Show'}
      </button>
    </div>
  )
}

export const PASSWORD_HINT = 'At least 8 characters, with at least one letter and one number.'
