/**
 * Sidebar navigation definition.
 *
 * `permission` decides whether a menu item is SHOWN. It is a convenience only:
 * the main process independently checks permissions on every request, so typing a
 * URL or calling window.api directly cannot reach restricted data.
 * Permission names mirror src/main/security/permissions.js.
 */
export const NAV_SECTIONS = [
  {
    title: 'Operations',
    items: [
      { path: '/', label: 'Dashboard', icon: 'dashboard', permission: null },
      { path: '/visits', label: 'Customer Visits', icon: 'visit', permission: 'visits.view' },
      { path: '/customers', label: 'Customers', icon: 'users', permission: 'customers.view' },
      { path: '/services', label: 'Services', icon: 'scissors', permission: 'services.view' },
      { path: '/inventory', label: 'Inventory', icon: 'box', permission: 'inventory.view', badge: 'lowStock' },
      { path: '/sales', label: 'Retail Sales', icon: 'bag', permission: 'inventory.sell' },
      { path: '/checkout', label: 'Collect Payment', icon: 'cash', permission: 'payments.record' },
      { path: '/attendance', label: 'Attendance', icon: 'fingerprint', permission: 'attendance.today' }
    ]
  },
  {
    title: 'Management',
    items: [
      { path: '/finance', label: 'Finance & Reports', icon: 'chart', permission: 'reports.view' },
      // Visualise: Super Admin only (analytics.view is never given to Admin; the backend enforces it too).
      { path: '/visualise', label: 'Visualise', icon: 'visualise', permission: 'analytics.view' },
      { path: '/expenses', label: 'Expenses', icon: 'receipt', permission: 'expenses.manage' },
      { path: '/staff', label: 'Staff & Accounts', icon: 'badge', permission: 'users.manage' },
      { path: '/activity', label: 'Activity Log', icon: 'log', permission: 'audit.view' },
      { path: '/backups', label: 'Backup & Restore', icon: 'shield', permission: 'backup.manage' },
      { path: '/settings', label: 'Settings', icon: 'settings', permission: 'settings.manage' }
    ]
  }
]

export const ALL_NAV_ITEMS = NAV_SECTIONS.flatMap((s) => s.items)
