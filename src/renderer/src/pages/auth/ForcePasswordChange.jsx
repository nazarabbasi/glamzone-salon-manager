import AuthLayout from './AuthLayout'
import ChangePasswordForm from '../../components/ChangePasswordForm'
import { useAuth } from '../../context/AuthContext'

/** Shown after a new account is created or a password is reset; nothing else is reachable until done. */
export default function ForcePasswordChange() {
  const { user, logout } = useAuth()
  return (
    <AuthLayout
      title="Choose a new password"
      subtitle={`Hi ${user.displayName}. You're using a temporary password set by the salon owner. Please choose your own password to continue.`}
      footer={
        <button className="link-button" onClick={logout}>
          Sign out
        </button>
      }
    >
      <ChangePasswordForm submitLabel="Save and continue" />
    </AuthLayout>
  )
}
