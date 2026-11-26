import { useEffect } from 'react'
import { HashRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { AuthProvider, useAuth } from './context/AuthContext'
import { ToastProvider } from './components/Toast'
import { AttendanceProvider } from './context/AttendanceContext'
import AttendancePage from './pages/attendance/AttendancePage'
import AppLayout from './layout/AppLayout'
import Dashboard from './pages/Dashboard'
import ModulePending from './pages/ModulePending'
import AccessDenied from './pages/AccessDenied'
import StaffAccountsPage from './pages/accounts/StaffAccountsPage'
import VisitsPage from './pages/visits/VisitsPage'
import NewVisitPage from './pages/visits/NewVisitPage'
import CustomersPage from './pages/customers/CustomersPage'
import CustomerDetailPage from './pages/customers/CustomerDetailPage'
import ServicesPage from './pages/services/ServicesPage'
import InventoryPage from './pages/inventory/InventoryPage'
import ReceiveStockPage from './pages/inventory/ReceiveStockPage'
import MovementsPage from './pages/inventory/MovementsPage'
import ReceiptsPage from './pages/inventory/ReceiptsPage'
import ProductDetailPage from './pages/inventory/ProductDetailPage'
import StockActionPage from './pages/inventory/StockActionPage'
import SettingsPage from './pages/settings/SettingsPage'
import SalesPage from './pages/sales/SalesPage'
import NewSalePage from './pages/sales/NewSalePage'
import CheckoutPage from './pages/checkout/CheckoutPage'
import ReportsPage from './pages/finance/ReportsPage'
import PaymentsPage from './pages/finance/PaymentsPage'
import OutstandingPage from './pages/finance/OutstandingPage'
import ExpensesPage from './pages/expenses/ExpensesPage'
import ActivityLogPage from './pages/activity/ActivityLogPage'
import BackupsPage from './pages/backup-restore/BackupsPage'
import SetupOwner from './pages/auth/SetupOwner'
import Login from './pages/auth/Login'
import ForcePasswordChange from './pages/auth/ForcePasswordChange'
import RecoveryKeyScreen from './pages/auth/RecoveryKeyScreen'
import { ALL_NAV_ITEMS } from './navigation'
import ScanPopupHost from './components/ScanPopup'
import VisualisePage from './pages/visualise/VisualisePage'
import { dismissSplash } from './lib/splash'

/**
 * Implemented screens. `permission` only controls what the UI shows;
 * the backend independently enforces permissions on every request.
 */
const ROUTES = [
  { path: '/visits', element: <VisitsPage />, permission: 'visits.view' },
  { path: '/visits/new', element: <NewVisitPage />, permission: 'visits.create' },
  { path: '/customers', element: <CustomersPage />, permission: 'customers.view' },
  { path: '/customers/:id', element: <CustomerDetailPage />, permission: 'customers.view' },
  { path: '/services', element: <ServicesPage />, permission: 'services.view' },
  { path: '/staff', element: <StaffAccountsPage />, permission: 'users.manage' },
  { path: '/inventory', element: <InventoryPage />, permission: 'inventory.view' },
  { path: '/inventory/receive', element: <ReceiveStockPage />, permission: 'inventory.receive' },
  { path: '/inventory/movements', element: <MovementsPage />, permission: 'inventory.view' },
  { path: '/inventory/receipts', element: <ReceiptsPage />, permission: 'finance.view' },
  { path: '/inventory/do/:action', element: <StockActionRoute />, permission: 'inventory.view' },
  { path: '/inventory/:id', element: <ProductDetailPage />, permission: 'inventory.view' },
  { path: '/sales', element: <SalesPage />, permission: 'inventory.sell' },
  { path: '/sales/new', element: <NewSalePage />, permission: 'inventory.sell' },
  { path: '/checkout', element: <CheckoutRoute />, permission: 'payments.record' },
  { path: '/finance', element: <ReportsPage />, permission: 'reports.view' },
  { path: '/finance/payments', element: <PaymentsPage />, permission: 'finance.view' },
  { path: '/finance/outstanding', element: <OutstandingPage />, permission: 'finance.view' },
  { path: '/visualise', element: <VisualisePage />, permission: 'analytics.view' },
  { path: '/expenses', element: <ExpensesPage />, permission: 'expenses.manage' },
  { path: '/activity', element: <ActivityLogPage />, permission: 'audit.view' },
  { path: '/backups', element: <BackupsPage />, permission: 'backup.manage' },
  { path: '/settings', element: <SettingsPage />, permission: 'settings.manage' },
  { path: '/attendance', element: <AttendancePage />, permission: 'attendance.today' }
]

/** A fresh action screen for each action (Move to In Use, Mark as Empty, …). */
function StockActionRoute() {
  const { pathname } = useLocation()
  return <StockActionPage key={pathname} />
}

/** Start a fresh checkout whenever it is opened with different details (customer, bill…). */
function CheckoutRoute() {
  const { search, key } = useLocation()
  return <CheckoutPage key={`${search}|${key}`} />
}

export default function App() {
  return (
    <ToastProvider>
      {/* Attendance runs for the whole app — on the sign-in screen and while anyone is signed in. */}
      <AttendanceProvider>
        <AuthProvider>
          <Gate />
          {/* Global barcode scanner: a scan on any screen (sign-in included) opens the product pop-up. */}
          <ScanPopupHost />
        </AuthProvider>
      </AttendanceProvider>
    </ToastProvider>
  )
}

/** Decides which top-level screen to show based on setup and sign-in state. */
function Gate() {
  const { loading, needsSetup, user, pendingRecoveryKey } = useAuth()
  // The start-up splash (index.html) covers the window until the first real screen is known.
  useEffect(() => {
    if (!loading) dismissSplash()
  }, [loading])
  if (loading) return null
  if (needsSetup) return <SetupOwner />
  if (!user) return <Login />
  if (pendingRecoveryKey) return <RecoveryKeyScreen />
  if (user.mustChangePassword) return <ForcePasswordChange />
  return <AppRoutes />
}

/** HashRouter: the packaged app loads from file://, where history routing does not work. */
function AppRoutes() {
  const { can } = useAuth()
  const guard = (permission, element) => (permission && !can(permission) ? <AccessDenied /> : element)
  const implemented = new Set(ROUTES.map((r) => r.path))
  return (
    <HashRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<Dashboard />} />
          {ROUTES.map((r) => (
            <Route key={r.path} path={r.path} element={guard(r.permission, r.element)} />
          ))}
          {ALL_NAV_ITEMS.filter((i) => i.path !== '/' && !implemented.has(i.path)).map((item) => (
            <Route key={item.path} path={item.path} element={guard(item.permission, <ModulePending item={item} />)} />
          ))}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </HashRouter>
  )
}
