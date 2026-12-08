import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

const US_STATES = [
  'Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware',
  'Florida', 'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky',
  'Louisiana', 'Maine', 'Maryland', 'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi',
  'Missouri', 'Montana', 'Nebraska', 'Nevada', 'New Hampshire', 'New Jersey', 'New Mexico',
  'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma', 'Oregon', 'Pennsylvania',
  'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont',
  'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming',
];

export function OnboardingPage() {
  const navigate = useNavigate();
  const { user, pendingInvitations, refreshMemberships, signOut } = useAuth();
  const [form, setForm] = useState({
    name: '',
    business_email: user?.email ?? '',
    country: 'United States',
    state: 'California',
    business_address: '',
    website: '',
    primary_contact_name: (user?.user_metadata?.full_name as string) ?? '',
    primary_contact_phone: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [respondingId, setRespondingId] = useState<string | null>(null);

  const handleRespondInvite = async (memberId: string, action: 'accept' | 'decline') => {
    setError(null);
    setRespondingId(memberId);
    try {
      await apiRequest(`/api/organizations/invitations/${memberId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      await refreshMemberships();
      if (action === 'accept') {
        navigate('/overview');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process invitation.');
    } finally {
      setRespondingId(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await apiRequest('/api/organizations', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      await refreshMemberships();
      navigate('/overview');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create organization.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#071426] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-2xl bg-white rounded-lg border border-slate-200 p-7 sm:p-9 shadow-lg">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-5 mb-6 border-b border-slate-200">
          <div>
            <p className="text-xs font-medium text-[#0F766E] mb-1">Step 2 of 2 · Organization Setup</p>
            <h1 className="text-2xl font-semibold text-[#0B1F3A]">Create Your Importer Organization</h1>
            <p className="text-sm text-slate-500 mt-1">
              You will be assigned as the organization owner for billing, shipments, and audit access controls.
            </p>
          </div>
          <button
            type="button"
            onClick={signOut}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
          >
            Logout
          </button>
        </div>

        {error && (
          <div role="alert" className="mb-5 rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {error}
          </div>
        )}

        {pendingInvitations.length > 0 && (
          <div className="mb-6 rounded-lg border border-teal-200 bg-teal-50/60 p-4 space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-[#0B1F3A]">Pending Organization Invitations</h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Accept an invitation below to join an existing team instead of creating a new organization.
              </p>
            </div>
            <div className="space-y-2">
              {pendingInvitations.map((inv) => (
                <div
                  key={inv.memberId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-teal-200 bg-white px-3.5 py-2.5"
                >
                  <div>
                    <p className="text-sm font-medium text-slate-900">{inv.organization.name}</p>
                    <p className="text-xs text-slate-500 capitalize">Role: {inv.role}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={respondingId === inv.memberId}
                      onClick={() => handleRespondInvite(inv.memberId, 'accept')}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-[#0F766E] hover:bg-teal-800 rounded-md disabled:opacity-50"
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      disabled={respondingId === inv.memberId}
                      onClick={() => handleRespondInvite(inv.memberId, 'decline')}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
                    >
                      Decline
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="org-name" className="block text-sm font-medium text-slate-700 mb-1.5">
              Company Name *
            </label>
            <input
              id="org-name"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Pacific Coast Supply Co."
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            />
          </div>

          <div>
            <label htmlFor="org-email" className="block text-sm font-medium text-slate-700 mb-1.5">
              Business Email *
            </label>
            <input
              id="org-email"
              type="email"
              required
              value={form.business_email}
              onChange={(e) => setForm({ ...form, business_email: e.target.value })}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            />
          </div>

          <div>
            <label htmlFor="org-country" className="block text-sm font-medium text-slate-700 mb-1.5">
              Country *
            </label>
            <input
              id="org-country"
              required
              value={form.country}
              onChange={(e) => setForm({ ...form, country: e.target.value })}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            />
          </div>

          <div>
            <label htmlFor="org-state" className="block text-sm font-medium text-slate-700 mb-1.5">
              State *
            </label>
            <select
              id="org-state"
              required
              value={form.state}
              onChange={(e) => setForm({ ...form, state: e.target.value })}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            >
              {US_STATES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="org-address" className="block text-sm font-medium text-slate-700 mb-1.5">
              Business Address *
            </label>
            <input
              id="org-address"
              required
              value={form.business_address}
              onChange={(e) => setForm({ ...form, business_address: e.target.value })}
              placeholder="450 Oceangate, Suite 800, Long Beach, CA 90802"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            />
          </div>

          <div>
            <label htmlFor="org-contact" className="block text-sm font-medium text-slate-700 mb-1.5">
              Primary Contact *
            </label>
            <input
              id="org-contact"
              required
              value={form.primary_contact_name}
              onChange={(e) => setForm({ ...form, primary_contact_name: e.target.value })}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            />
          </div>

          <div>
            <label htmlFor="org-phone" className="block text-sm font-medium text-slate-700 mb-1.5">
              Primary Contact Phone
            </label>
            <input
              id="org-phone"
              value={form.primary_contact_phone}
              onChange={(e) => setForm({ ...form, primary_contact_phone: e.target.value })}
              placeholder="+1 (562) 555-0194"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            />
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="org-website" className="block text-sm font-medium text-slate-700 mb-1.5">
              Website (optional)
            </label>
            <input
              id="org-website"
              type="url"
              value={form.website}
              onChange={(e) => setForm({ ...form, website: e.target.value })}
              placeholder="https://example.com"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            />
          </div>

          <div className="sm:col-span-2 rounded-md bg-slate-50 border border-slate-200 px-4 py-3 text-xs text-slate-600">
            Organization Owner: <strong className="text-slate-900">{user?.email}</strong>
          </div>

          <div className="sm:col-span-2 flex justify-end pt-2">
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md transition-colors"
            >
              {submitting ? 'Creating Organization...' : 'Complete Organization Setup'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
