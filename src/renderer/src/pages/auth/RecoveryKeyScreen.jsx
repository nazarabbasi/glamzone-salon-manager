import AuthLayout from './AuthLayout'
import RecoveryKeyPanel from '../../components/RecoveryKeyPanel'
import { useAuth } from '../../context/AuthContext'
import { Steps } from './SetupOwner'

/** Shown right after owner setup or a successful recovery, before entering the app. */
export default function RecoveryKeyScreen() {
  const { pendingRecoveryKey, acknowledgeRecoveryKey, recovered } = useAuth()
  return (
    <AuthLayout
      wide
      title={recovered ? 'Password reset — here is your new recovery key' : 'Your owner recovery key'}
      subtitle={
        recovered
          ? 'Your old recovery key has been used and no longer works. Save this new one.'
          : 'Your account is ready. Save this key before you continue: it resets the owner password without email and unlocks protected CNIC records on another computer.'
      }
    >
      {!recovered && <Steps current={3} />}
      <RecoveryKeyPanel recoveryKey={pendingRecoveryKey} onDone={acknowledgeRecoveryKey} doneLabel="Continue to Glamzone" />
    </AuthLayout>
  )
}
