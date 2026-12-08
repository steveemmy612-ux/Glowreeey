import { useCallback, useEffect, useState } from 'react';
import { Bell, Check, CheckCheck, RefreshCw, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type { NotificationRecord } from '../types/domain';

const CATEGORY_LABELS: Record<string, string> = {
  deadline: 'Deadline',
  audit: 'Audit',
  audit_completed: 'Audit',
  dispute: 'Dispute',
  dispute_status: 'Dispute',
  recovery: 'Recovery',
  recovery_verified: 'Recovery',
  recovery_rejected: 'Recovery',
  team: 'Team',
};

export function NotificationsPage() {
  const { activeOrg, activeRole, isDesignPreview } = useAuth();
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [filterMode, setFilterMode] = useState<'all' | 'unread'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const canSyncReminders = activeRole === 'owner' || activeRole === 'admin' || activeRole === 'analyst';
  const isAdmin = activeRole === 'owner' || activeRole === 'admin';

  const loadNotifications = useCallback(async () => {
    if (isDesignPreview) {
      setLoading(false);
      return;
    }
    if (!activeOrg) return;

    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (filterMode === 'unread') params.set('unread', 'true');
      if (categoryFilter !== 'all') params.set('category', categoryFilter);
      const qs = params.toString();

      const res = await apiRequest<{ notifications: NotificationRecord[]; unreadCount: number }>(
        `/api/notifications${qs ? `?${qs}` : ''}`,
        { organizationId: activeOrg.id }
      );
      setNotifications(res.notifications ?? []);
      setUnreadCount(res.unreadCount ?? 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  }, [activeOrg, categoryFilter, filterMode, isDesignPreview]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  const handleSyncReminders = async () => {
    if (!activeOrg || isDesignPreview) return;
    setError(null);
    setSuccess(null);
    setSyncing(true);
    try {
      const res = await apiRequest<{ createdCount: number }>('/api/notifications/sync-reminders', {
        method: 'POST',
        organizationId: activeOrg.id,
      });
      setSuccess(
        res.createdCount > 0
          ? `Added ${res.createdCount} new operational reminder${res.createdCount === 1 ? '' : 's'}.`
          : 'All container LFD and dispute reminders are already up to date.'
      );
      await loadNotifications();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to check operational deadlines.');
    } finally {
      setSyncing(false);
    }
  };

  const handleMarkRead = async (id: string) => {
    if (!activeOrg || isDesignPreview) return;
    setError(null);
    setBusyId(id);
    try {
      await apiRequest(`/api/notifications/${id}/read`, {
        method: 'PATCH',
        organizationId: activeOrg.id,
      });
      await loadNotifications();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to mark notification as read.');
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAllRead = async () => {
    if (!activeOrg || isDesignPreview) return;
    setError(null);
    setSuccess(null);
    setBusyId('all');
    try {
      await apiRequest('/api/notifications/mark-all-read', {
        method: 'POST',
        organizationId: activeOrg.id,
      });
      setSuccess('Unread notifications marked as read.');
      await loadNotifications();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to mark notifications as read.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (!activeOrg || isDesignPreview) return;
    setError(null);
    setBusyId(id);
    try {
      await apiRequest(`/api/notifications/${id}`, {
        method: 'DELETE',
        organizationId: activeOrg.id,
      });
      await loadNotifications();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete notification.');
    } finally {
      setBusyId(null);
    }
  };

  if (isDesignPreview) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8">
        <h1 className="text-xl font-semibold text-[#0B1F3A]">Notifications & Reminders</h1>
        <p className="text-sm text-slate-600 mt-2">
          Operational notifications require an authenticated organization session.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#0B1F3A] tracking-tight">Notifications</h1>
          <p className="text-sm text-slate-500 mt-1">
            Last Free Day alerts, empty return reminders, audit findings, dispute updates, and recovery verifications
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canSyncReminders && (
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncReminders()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md disabled:opacity-50"
            >
              <RefreshCw size={15} className={syncing ? 'animate-spin' : ''} />
              <span>{syncing ? 'Checking Deadlines...' : 'Check Container Deadlines'}</span>
            </button>
          )}
          <button
            type="button"
            disabled={busyId === 'all' || unreadCount === 0}
            onClick={() => void handleMarkAllRead()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
          >
            <CheckCheck size={15} />
            <span>Mark All Read</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}
      {success && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {success}
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFilterMode('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md border ${
              filterMode === 'all'
                ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            All Alerts
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('unread')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md border ${
              filterMode === 'unread'
                ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            Unread ({unreadCount})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="notif-category" className="text-xs font-medium text-slate-600">
            Category
          </label>
          <select
            id="notif-category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800"
          >
            <option value="all">All Categories</option>
            <option value="deadline">Deadlines</option>
            <option value="audit">Audits</option>
            <option value="dispute">Disputes</option>
            <option value="recovery">Recoveries</option>
            <option value="team">Team</option>
          </select>
        </div>
      </div>

      {/* Notification Feed */}
      <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
        {loading ? (
          <div className="p-6 text-sm text-slate-600">Loading notifications...</div>
        ) : notifications.length === 0 ? (
          <div className="p-8 text-center">
            <Bell size={22} className="mx-auto text-slate-300 mb-2" />
            <p className="text-sm font-medium text-slate-700">No notifications in this view</p>
            <p className="text-xs text-slate-500 mt-1">
              Click Check Container Deadlines or run an invoice audit to generate operational alerts.
            </p>
          </div>
        ) : (
          notifications.map((item) => {
            const isUnread = !item.read_at;
            const canModifyItem = Boolean(item.user_id) || isAdmin;
            return (
              <div
                key={item.id}
                className={`p-4 sm:px-5 flex flex-col sm:flex-row sm:items-start justify-between gap-3 ${
                  isUnread ? 'bg-teal-50/35' : ''
                }`}
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200">
                      {CATEGORY_LABELS[item.category] ?? item.category}
                    </span>
                    {isUnread && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-teal-100 text-teal-900">
                        Unread
                      </span>
                    )}
                    <span className="text-xs text-slate-400">
                      {new Date(item.created_at).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-sm font-semibold text-[#0B1F3A]">{item.title}</p>
                  <p className="text-sm text-slate-600">{item.body}</p>
                </div>

                {canModifyItem && (
                  <div className="flex items-center gap-2 shrink-0">
                    {isUnread && (
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => void handleMarkRead(item.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50"
                      >
                        <Check size={13} />
                        <span>Mark Read</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleDelete(item.id)}
                      aria-label={`Delete notification ${item.title}`}
                      className="p-1.5 text-slate-500 hover:text-rose-700 hover:bg-rose-50 rounded border border-slate-200 disabled:opacity-50"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
