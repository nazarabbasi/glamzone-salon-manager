/**
 * Holds the signed-in user for the UI.
 *
 * This is for display only (which screens/menus to show). The main process decides
 * what each request is allowed to do; if the session ends there (logout elsewhere,
 * deactivation, idle timeout), the next check here returns the user to the login screen.
 *
 * Inactivity: real mouse, keyboard and touch activity in this window is reported to the backend
 * (at most every 15 s), which is what keeps the session alive. A background status check every
 * 5 s (which never counts as activity) learns when the session will end; in the last minute the
 * warning banner counts down every second on its own clock (no requests, nothing else re-renders)
 * and asks the backend again the moment it reaches zero. The backend alone decides expiry.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useToast } from '../components/Toast'

const AuthContext = createContext(null)
// The idle warning lives in its own context: its countdown changes every few seconds, and if it
// were part of AuthContext every page would re-render (and some would reload data, which the
// backend rightly counts as activity — so the session would never time out).
const IdleWarningContext = createContext({ idleDeadline: null, checkNow: () => {}, stayActive: () => {} })
const SESSION_CHECK_MS = 5_000
const ACTIVITY_REPORT_MS = 15_000
const WARN_BEFORE_MS = 60_000
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']

export function AuthProvider({ children }) {
  const [state, setState] = useState({ loading: true, needsSetup: false, user: null, permissions: [] })
  const [notice, setNotice] = useState(null) // message shown on the login screen
  const [idleDeadline, setIdleDeadline] = useState(null) // when the session ends (ms), near the end only
  // A just-issued recovery key, held only in memory until the owner confirms they saved it.
  const [pendingRecoveryKey, setPendingRecoveryKey] = useState(null)
  const [recovered, setRecovered] = useState(false)
  const stateUserId = useRef(null)
  const deadlineRef = useRef(null)
  const clearIdleDeadline = useCallback(() => {
    deadlineRef.current = null
    setIdleDeadline(null)
  }, [])
  const toast = useToast()

  const applySession = useCallback((session) => {
    clearIdleDeadline() // a new or ended session never inherits a countdown
    // Every sign-in/sign-out starts at the dashboard, so the next person never lands
    // on whatever page the previous user had open.
    if ((session?.user?.id ?? null) !== (stateUserId.current ?? null)) {
      if (window.location.hash !== '#/') window.location.hash = '#/'
      toast?.clear() // the next person should not see the previous user's messages
    }
    stateUserId.current = session?.user?.id ?? null
    setState({
      loading: false,
      needsSetup: false,
      user: session?.user ?? null,
      permissions: session?.permissions ?? [],
      recoveryKeyMissing: session?.recoveryKeyMissing ?? false,
      // Owner only: 'setup-needed' (create a new recovery key to store CNICs), 'locked', 'ready'.
      cnicKeyState: session?.cnicKeyState ?? null
    })
  }, [clearIdleDeadline])

  const refresh = useCallback(async () => {
    try {
      const { needsSetup } = await window.api.auth.getSetupState()
      if (needsSetup) {
        setState({ loading: false, needsSetup: true, user: null, permissions: [] })
        return
      }
      applySession(await window.api.auth.me())
    } catch {
      setState((s) => ({ ...s, loading: false }))
    }
  }, [applySession])

  useEffect(() => {
    refresh()
  }, [refresh])

  // Report genuine activity (mouse, keyboard, touch) so the backend keeps the session alive.
  const lastReport = useRef(0)
  const warningRef = useRef(false)
  const reportActivity = useCallback((force = false) => {
    const now = Date.now()
    if (!force && now - lastReport.current < ACTIVITY_REPORT_MS) return
    lastReport.current = now
    window.api.auth.activity().catch(() => {})
  }, [])
  useEffect(() => {
    if (!state.user) return undefined
    lastReport.current = Date.now()
    // Windows also sends a pointer "move" when the window under a still cursor changes (a window
    // restored, closed or moved over Glamzone). Only a pointer that really moved counts.
    let lastPointer = null
    const onActivity = (e) => {
      if (e.type === 'pointermove') {
        const at = `${e.screenX},${e.screenY}`
        if (at === lastPointer) return
        lastPointer = at
      }
      if (warningRef.current) {
        warningRef.current = false
        clearIdleDeadline()
        reportActivity(true)
      } else reportActivity()
    }
    for (const e of ACTIVITY_EVENTS) window.addEventListener(e, onActivity, { capture: true, passive: true })
    return () => {
      for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, onActivity, { capture: true })
    }
  }, [state.user, reportActivity])

  // Background check (never counts as activity): warning in the last minute; sign-out when the
  // backend has ended the session (idle timeout, deactivation, password reset).
  const checkSessionRef = useRef(async () => {})
  useEffect(() => {
    if (!state.user) return undefined
    let lastRemaining = null
    let timeoutMinutes = null
    let checking = false
    const check = async () => {
      if (checking) return
      checking = true
      try {
        const st = await window.api.auth.sessionStatus()
        if (st.signedIn) {
          lastRemaining = st.remainingMs
          timeoutMinutes = st.timeoutMinutes
          // Start the countdown slightly before the last minute so it can begin exactly at 60.
          const near = st.remainingMs <= WARN_BEFORE_MS + SESSION_CHECK_MS
          warningRef.current = near
          const next = near ? Date.now() + st.remainingMs : null
          // Keep the existing deadline unless it really moved (activity elsewhere): no jitter.
          if (next === null || deadlineRef.current === null || Math.abs(next - deadlineRef.current) > 1000) {
            deadlineRef.current = next
            setIdleDeadline(next)
          }
          return
        }
        const session = await window.api.auth.me()
        if (!session) {
          warningRef.current = false
          clearIdleDeadline()
          setNotice(
            lastRemaining !== null && lastRemaining <= SESSION_CHECK_MS * 2 && timeoutMinutes
              ? `You were signed out after ${timeoutMinutes} minutes without activity. Please sign in again.`
              : 'Your session ended. Please sign in again.'
          )
          applySession(null)
        }
      } catch {
        /* ignore transient errors */
      } finally {
        checking = false
      }
    }
    checkSessionRef.current = check
    const timer = setInterval(check, SESSION_CHECK_MS)
    return () => {
      clearInterval(timer)
      checkSessionRef.current = async () => {}
    }
  }, [state.user, applySession])

  const refreshCnicKeyState = useCallback(async () => {
    try {
      const session = await window.api.auth.me()
      if (session) setState((s) => ({ ...s, cnicKeyState: session.cnicKeyState ?? null }))
    } catch {
      /* the next session check will catch up */
    }
  }, [])

  const value = useMemo(
    () => ({
      ...state,
      notice,
      clearNotice: () => setNotice(null),
      can: (permission) => state.permissions.includes(permission),
      pendingRecoveryKey,
      recovered,
      acknowledgeRecoveryKey() {
        setPendingRecoveryKey(null)
        setRecovered(false)
        setState((s) => ({ ...s, recoveryKeyMissing: false }))
        refreshCnicKeyState()
      },
      /** Re-read the CNIC key state (after a new recovery key, an unlock or a reset). */
      refreshCnicKeyState,
      async setupOwner(data) {
        const { recoveryKey, ...session } = await window.api.auth.setupOwner(data)
        setPendingRecoveryKey(recoveryKey)
        applySession(session)
      },
      async recoverOwner(data) {
        const { recoveryKey, ...session } = await window.api.auth.recoverOwner(data)
        setPendingRecoveryKey(recoveryKey)
        setRecovered(true)
        setNotice(null)
        applySession(session)
      },
      async login(data) {
        setNotice(null)
        applySession(await window.api.auth.login(data))
      },
      async logout() {
        setPendingRecoveryKey(null)
        try {
          await window.api.auth.logout()
        } finally {
          applySession(null)
        }
      },
      async changePassword(data) {
        applySession(await window.api.auth.changePassword(data))
      },
      /** The backend already ended every session (e.g. a backup was restored): show the sign-in screen with a message. */
      endSession(message) {
        setNotice(message)
        applySession(null)
      },
      /** Call from any catch block: returns to login if the backend says the session is gone. */
      handleAuthError(err) {
        if (err?.code === 'UNAUTHENTICATED') {
          setNotice(err.message)
          applySession(null)
          return true
        }
        if (err?.code === 'PASSWORD_CHANGE_REQUIRED') {
          refresh()
          return true
        }
        return false
      }
    }),
    [state, notice, applySession, refresh, pendingRecoveryKey, recovered, refreshCnicKeyState]
  )

  const idleValue = useMemo(
    () => ({
      idleDeadline,
      /** Ask the backend now (used when the countdown reaches zero). Never counts as activity. */
      checkNow: () => checkSessionRef.current(),
      stayActive: () => {
        warningRef.current = false
        clearIdleDeadline()
        reportActivity(true)
      }
    }),
    [idleDeadline, reportActivity]
  )

  return (
    <AuthContext.Provider value={value}>
      <IdleWarningContext.Provider value={idleValue}>{children}</IdleWarningContext.Provider>
    </AuthContext.Provider>
  )
}

/** When the idle sign-out happens (ms timestamp, null when not near), and a way to stay signed in. */
export function useIdleWarning() {
  return useContext(IdleWarningContext)
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}
