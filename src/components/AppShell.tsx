import { useEffect, useState } from 'react';
import {
  Anchor,
  BarChart3,
  Bell,
  Box,
  Building2,
  DollarSign,
  FileSearch,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  Scale,
  Settings,
  Upload,
  X,
} from 'lucide-react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

const NAV_ITEMS = [
  { to: '/overview', label: 'Overview', icon: LayoutDashboard },
  { to: '/invoices', label: 'Invoices', icon: FileText },
  { to: '/shipments', label: 'Shipments', icon: Anchor },
  { to: '/containers', label: 'Containers', icon: Box },
  { to: '/audits', label: 'Audits', icon: FileSearch },
  { to: '/disputes', label: 'Disputes', icon: Scale },
  { to: '/recoveries', label: 'Recoveries', icon: DollarSign },
  { to: '/reports', label: 'Reports', icon: BarChart3 },
  { to: '/notifications', label: 'Notifications', icon: Bell },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell() {
  const {
    user,
    activeOrg,
    memberships,
    selectOrganization,
    activeRole,
    isDesignPreview,
    previewStore,
    signOut,
  } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const location = useLocation();

  useEffect(() => {
    if (!activeOrg || isDesignPreview) {
      setUnreadNotifications(0);
      return;
    }
    let cancelled = false;
    apiRequest<{ unreadCount: number }>('/api/notifications?unread=true', {
      organizationId: activeOrg.id,
    })
      .then((res) => {
        if (!cancelled) setUnreadNotifications(res.unreadCount ?? 0);
      })
      .catch(() => {
        if (!cancelled) setUnreadNotifications(0);
      });
    return () => {
      cancelled = true;
    };
  }, [activeOrg, isDesignPreview, location.pathname]);

  const currentNav = NAV_ITEMS.find((item) => location.pathname.startsWith(item.to));
  const userEmail = isDesignPreview ? previewStore.profile.email : user?.email ?? '';

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-slate-950/50 z-40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-[#0B1F3A] text-white flex flex-col border-r border-[#132D52] transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 flex items-center justify-between border-b border-white/10">
          <Link to="/overview" className="flex items-center gap-2.5 text-white whitespace-nowrap">
            <span className="w-7 h-7 rounded bg-[#0D9488] flex items-center justify-center text-xs font-bold tracking-tight">
              CP
            </span>
            <span className="text-lg font-semibold tracking-tight font-display">ClearPort</span>
          </Link>
          <button
            type="button"
            className="lg:hidden p-1.5 text-slate-300 hover:text-white rounded"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation menu"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto" aria-label="Primary navigation">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              onClick={() => setMobileMenuOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#0D9488]/20 text-teal-200'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`
              }
            >
              <Icon size={17} className="shrink-0" />
              <span className="flex-1">{label}</span>
              {to === '/notifications' && unreadNotifications > 0 && (
                <span className="px-1.5 py-0.5 text-[11px] font-semibold rounded bg-[#0D9488] text-white tabular-nums">
                  {unreadNotifications > 99 ? '99+' : unreadNotifications}
                </span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="p-4 border-t border-white/10 text-xs text-slate-300 space-y-2">
          <div className="flex items-center gap-2 text-slate-200 font-medium truncate">
            <Building2 size={14} className="text-teal-400 shrink-0" />
            <span className="truncate">{activeOrg?.name}</span>
          </div>
          <div className="text-slate-400 truncate">
            {userEmail}
            {activeRole ? ` · ${activeRole}` : ''}
          </div>
        </div>
      </aside>

      {/* Main Content Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {isDesignPreview && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong>Design Preview Mode (Sample In-Memory Data):</strong> Supabase credentials are not configured yet, so changes stay in memory only.
            </span>
            <button
              type="button"
              onClick={signOut}
              className="font-medium text-amber-950 underline hover:no-underline whitespace-nowrap"
            >
              Exit Preview to Sign In
            </button>
          </div>
        )}

        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-7 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-md"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={20} />
            </button>

            <div className="flex items-center gap-2 text-sm min-w-0">
              {memberships.length > 1 && !isDesignPreview ? (
                <select
                  aria-label="Active Organization"
                  value={activeOrg?.id ?? ''}
                  onChange={(e) => selectOrganization(e.target.value)}
                  className="border border-slate-300 rounded-md px-2.5 py-1.5 text-sm font-medium text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                >
                  {memberships.map((m) => (
                    <option key={m.organization.id} value={m.organization.id}>
                      {m.organization.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="font-semibold text-[#0B1F3A] truncate">{activeOrg?.name}</span>
              )}
              <span className="hidden sm:inline text-slate-300" aria-hidden="true">/</span>
              <span className="hidden sm:inline text-slate-600 font-medium whitespace-nowrap">
                {currentNav?.label ?? 'Workspace'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <Link
              to="/invoices"
              aria-label="Upload Invoice"
              className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md transition-colors whitespace-nowrap"
            >
              <Upload size={15} />
              <span className="hidden sm:inline">Upload Invoice</span>
            </Link>
            <button
              type="button"
              onClick={signOut}
              aria-label={isDesignPreview ? 'Exit Preview' : 'Logout'}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
            >
              <LogOut size={15} />
              <span className="hidden md:inline">{isDesignPreview ? 'Exit Preview' : 'Logout'}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-7 max-w-[1400px] w-full mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
