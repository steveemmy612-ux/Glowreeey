import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, LogOut, Shield, Trash2, UserPlus, Users } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiRequest, getSupabaseClient } from '../lib/api';
import type { Organization, OrganizationMemberDetail, OrgMemberRole, UserProfile } from '../types/domain';

export function SettingsPage() {
  const {
    activeOrg,
    activeRole,
    user,
    pendingInvitations,
    refreshMemberships,
    isDesignPreview,
    previewStore,
    setPreviewStore,
    signOut,
  } = useAuth();

  const [orgForm, setOrgForm] = useState<Organization | null>(null);
  const [profileForm, setProfileForm] = useState<UserProfile>({
    id: '',
    email: '',
    full_name: '',
    job_title: '',
    phone: '',
  });
  const [members, setMembers] = useState<OrganizationMemberDetail[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'analyst' | 'viewer'>('analyst');
  const [inviting, setInviting] = useState(false);
  const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null);
  const [transferTargetUserId, setTransferTargetUserId] = useState('');
  const [transferConfirmText, setTransferConfirmText] = useState('');
  const [transferring, setTransferring] = useState(false);

  const [loading, setLoading] = useState(true);
  const [savingOrg, setSavingOrg] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [sendingReset, setSendingReset] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const canEditOrg = activeRole === 'owner' || activeRole === 'admin';
  const isOwner = activeRole === 'owner';

  const loadSettingsData = useCallback(async () => {
    if (isDesignPreview) {
      setOrgForm(previewStore.organization);
      setProfileForm(previewStore.profile);
      setMembers([
        {
          id: 'preview-owner',
          organization_id: previewStore.organization.id,
          user_id: previewStore.profile.id,
          role: 'owner',
          status: 'active',
          created_at: previewStore.organization.created_at,
          profile: previewStore.profile,
        },
      ]);
      setLoading(false);
      return;
    }

    if (!activeOrg) return;
    setLoading(true);
    setError(null);

    try {
      const [orgRes, profRes, membersRes] = await Promise.all([
        apiRequest<{ organization: Organization }>('/api/organizations/current', {
          organizationId: activeOrg.id,
        }),
        apiRequest<{ profile: UserProfile }>('/api/organizations/profile'),
        apiRequest<{ members: OrganizationMemberDetail[] }>('/api/organizations/members', {
          organizationId: activeOrg.id,
        }),
      ]);

      setOrgForm(orgRes.organization);
      setProfileForm({
        id: profRes.profile.id,
        email: profRes.profile.email,
        full_name: profRes.profile.full_name ?? '',
        job_title: profRes.profile.job_title ?? '',
        phone: profRes.profile.phone ?? '',
      });
      setMembers(membersRes.members ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load settings.');
    } finally {
      setLoading(false);
    }
  }, [activeOrg, isDesignPreview, previewStore.organization, previewStore.profile]);

  useEffect(() => {
    void loadSettingsData();
  }, [loadSettingsData]);

  const handleSaveOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgForm) return;
    setError(null);
    setSuccess(null);

    if (isDesignPreview) {
      setPreviewStore((prev) => ({
        ...prev,
        organization: { ...orgForm, updated_at: new Date().toISOString() },
      }));
      setSuccess('Organization details updated in preview.');
      return;
    }

    if (!activeOrg) return;
    setSavingOrg(true);
    try {
      const res = await apiRequest<{ organization: Organization }>('/api/organizations/current', {
        method: 'PATCH',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          name: orgForm.name,
          business_email: orgForm.business_email,
          country: orgForm.country,
          state: orgForm.state,
          business_address: orgForm.business_address,
          website: orgForm.website ?? '',
          primary_contact_name: orgForm.primary_contact_name,
          primary_contact_phone: orgForm.primary_contact_phone ?? '',
        }),
      });
      setOrgForm(res.organization);
      await refreshMemberships();
      setSuccess('Company and organization settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save organization settings.');
    } finally {
      setSavingOrg(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (isDesignPreview) {
      setPreviewStore((prev) => ({ ...prev, profile: profileForm }));
      setSuccess('User profile updated in preview.');
      return;
    }

    setSavingProfile(true);
    try {
      const res = await apiRequest<{ profile: UserProfile }>('/api/organizations/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          full_name: profileForm.full_name,
          job_title: profileForm.job_title,
          phone: profileForm.phone,
        }),
      });
      setProfileForm(res.profile);
      setSuccess('User profile updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePasswordReset = async () => {
    setError(null);
    setSuccess(null);
    if (isDesignPreview) {
      setSuccess('Password reset emails require a live Supabase Auth connection.');
      return;
    }
    const client = getSupabaseClient();
    const targetEmail = user?.email;
    if (!client || !targetEmail) return;

    setSendingReset(true);
    const { error: resetErr } = await client.auth.resetPasswordForEmail(targetEmail, {
      redirectTo: `${window.location.origin}/update-password`,
    });
    setSendingReset(false);
    if (resetErr) {
      setError(resetErr.message);
      return;
    }
    setSuccess(`Password recovery link sent to ${targetEmail}.`);
  };

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || isDesignPreview) return;
    setError(null);
    setSuccess(null);
    setInviting(true);
    try {
      await apiRequest('/api/organizations/members/invite', {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
      });
      setInviteEmail('');
      setSuccess(`Invitation sent to ${inviteEmail}.`);
      await loadSettingsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send member invitation.');
    } finally {
      setInviting(false);
    }
  };

  const handleUpdateMember = async (
    memberId: string,
    updates: { role?: Exclude<OrgMemberRole, 'owner'>; status?: 'active' | 'suspended' }
  ) => {
    if (!activeOrg || isDesignPreview) return;
    setError(null);
    setSuccess(null);
    setUpdatingMemberId(memberId);
    try {
      await apiRequest(`/api/organizations/members/${memberId}`, {
        method: 'PATCH',
        organizationId: activeOrg.id,
        body: JSON.stringify(updates),
      });
      setSuccess('Team member updated.');
      await loadSettingsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update team member.');
    } finally {
      setUpdatingMemberId(null);
    }
  };

  const handleRemoveMember = async (memberId: string, memberEmail: string) => {
    if (!activeOrg || isDesignPreview) return;
    setError(null);
    setSuccess(null);
    setUpdatingMemberId(memberId);
    try {
      await apiRequest(`/api/organizations/members/${memberId}`, {
        method: 'DELETE',
        organizationId: activeOrg.id,
      });
      setSuccess(`Removed ${memberEmail} from organization.`);
      await loadSettingsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove team member.');
    } finally {
      setUpdatingMemberId(null);
    }
  };

  const handleRespondPendingInvite = async (memberId: string, action: 'accept' | 'decline') => {
    setError(null);
    setSuccess(null);
    setUpdatingMemberId(memberId);
    try {
      await apiRequest(`/api/organizations/invitations/${memberId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      await refreshMemberships();
      setSuccess(action === 'accept' ? 'Organization invitation accepted.' : 'Invitation declined.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to respond to invitation.');
    } finally {
      setUpdatingMemberId(null);
    }
  };

  const handleTransferOwnership = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !isOwner || !transferTargetUserId || isDesignPreview) return;
    setError(null);
    setSuccess(null);
    setTransferring(true);
    try {
      await apiRequest('/api/organizations/transfer-ownership', {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({ new_owner_user_id: transferTargetUserId }),
      });
      setTransferTargetUserId('');
      setTransferConfirmText('');
      await Promise.all([refreshMemberships(), loadSettingsData()]);
      setSuccess('Organization ownership transferred. Your role is now Admin.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to transfer ownership.');
    } finally {
      setTransferring(false);
    }
  };

  if (loading) {
    return <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-600">Loading settings...</div>;
  }

  const eligibleTransferCandidates = members.filter(
    (m) => m.status === 'active' && m.user_id !== user?.id && m.role !== 'owner'
  );

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-semibold text-[#0B1F3A] tracking-tight">Settings</h1>
        <p className="text-sm text-slate-500 mt-1">
          Company information, user profile, organization ownership, and account security
        </p>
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

      {/* Company & Organization Details */}
      {orgForm && (
        <section className="bg-white border border-slate-200 rounded-lg p-6">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 mb-5 border-b border-slate-200">
            <div>
              <h2 className="text-base font-semibold text-[#0B1F3A]">Company & Organization Details</h2>
              <p className="text-xs text-slate-500 mt-1">
                Owner: <span className="font-medium text-slate-700">{orgForm.owner?.full_name || orgForm.owner?.email || 'Assigned Owner'}</span>
                {orgForm.owner?.email ? ` (${orgForm.owner.email})` : ''} · Your role: <span className="capitalize font-medium">{activeRole}</span>
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveOrg} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="set-org-name" className="block text-sm font-medium text-slate-700 mb-1.5">
                Company Name
              </label>
              <input
                id="set-org-name"
                required
                disabled={!canEditOrg}
                value={orgForm.name}
                onChange={(e) => setOrgForm({ ...orgForm, name: e.target.value })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              />
            </div>

            <div>
              <label htmlFor="set-org-email" className="block text-sm font-medium text-slate-700 mb-1.5">
                Business Email
              </label>
              <input
                id="set-org-email"
                type="email"
                required
                disabled={!canEditOrg}
                value={orgForm.business_email}
                onChange={(e) => setOrgForm({ ...orgForm, business_email: e.target.value })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              />
            </div>

            <div>
              <label htmlFor="set-org-country" className="block text-sm font-medium text-slate-700 mb-1.5">
                Country
              </label>
              <input
                id="set-org-country"
                required
                disabled={!canEditOrg}
                value={orgForm.country}
                onChange={(e) => setOrgForm({ ...orgForm, country: e.target.value })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              />
            </div>

            <div>
              <label htmlFor="set-org-state" className="block text-sm font-medium text-slate-700 mb-1.5">
                State
              </label>
              <input
                id="set-org-state"
                required
                disabled={!canEditOrg}
                value={orgForm.state}
                onChange={(e) => setOrgForm({ ...orgForm, state: e.target.value })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="set-org-address" className="block text-sm font-medium text-slate-700 mb-1.5">
                Business Address
              </label>
              <input
                id="set-org-address"
                required
                disabled={!canEditOrg}
                value={orgForm.business_address}
                onChange={(e) => setOrgForm({ ...orgForm, business_address: e.target.value })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              />
            </div>

            <div>
              <label htmlFor="set-org-contact" className="block text-sm font-medium text-slate-700 mb-1.5">
                Primary Contact
              </label>
              <input
                id="set-org-contact"
                required
                disabled={!canEditOrg}
                value={orgForm.primary_contact_name}
                onChange={(e) => setOrgForm({ ...orgForm, primary_contact_name: e.target.value })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              />
            </div>

            <div>
              <label htmlFor="set-org-website" className="block text-sm font-medium text-slate-700 mb-1.5">
                Website
              </label>
              <input
                id="set-org-website"
                disabled={!canEditOrg}
                value={orgForm.website ?? ''}
                onChange={(e) => setOrgForm({ ...orgForm, website: e.target.value })}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              />
            </div>

            {canEditOrg && (
              <div className="sm:col-span-2 flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={savingOrg}
                  className="px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
                >
                  {savingOrg ? 'Saving...' : 'Save Organization'}
                </button>
              </div>
            )}
          </form>
        </section>
      )}

      {/* User Profile */}
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <h2 className="text-base font-semibold text-[#0B1F3A] pb-4 mb-5 border-b border-slate-200">
          User Profile
        </h2>
        <form onSubmit={handleSaveProfile} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="prof-name" className="block text-sm font-medium text-slate-700 mb-1.5">
              Full Name
            </label>
            <input
              id="prof-name"
              required
              value={profileForm.full_name}
              onChange={(e) => setProfileForm({ ...profileForm, full_name: e.target.value })}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label htmlFor="prof-email" className="block text-sm font-medium text-slate-700 mb-1.5">
              Account Email
            </label>
            <input
              id="prof-email"
              disabled
              value={profileForm.email}
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500"
            />
          </div>

          <div>
            <label htmlFor="prof-title" className="block text-sm font-medium text-slate-700 mb-1.5">
              Job Title
            </label>
            <input
              id="prof-title"
              value={profileForm.job_title ?? ''}
              onChange={(e) => setProfileForm({ ...profileForm, job_title: e.target.value })}
              placeholder="Import Finance Manager"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label htmlFor="prof-phone" className="block text-sm font-medium text-slate-700 mb-1.5">
              Phone
            </label>
            <input
              id="prof-phone"
              value={profileForm.phone ?? ''}
              onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="sm:col-span-2 flex justify-end pt-2">
            <button
              type="submit"
              disabled={savingProfile}
              className="px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
            >
              {savingProfile ? 'Saving...' : 'Save Profile'}
            </button>
          </div>
        </form>
      </section>

      {/* Team Administration & Roles */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <Users size={17} className="text-[#0D9488]" />
            <div>
              <h2 className="text-base font-semibold text-[#0B1F3A]">Team Members & Access Roles</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {members.length} member{members.length === 1 ? '' : 's'} in this organization
              </p>
            </div>
          </div>
        </div>

        {pendingInvitations.length > 0 && (
          <div className="rounded-md border border-teal-200 bg-teal-50/60 p-4 space-y-2.5">
            <p className="text-xs font-semibold text-[#0B1F3A]">Invitations for Your Account</p>
            {pendingInvitations.map((inv) => (
              <div
                key={inv.memberId}
                className="flex flex-wrap items-center justify-between gap-2 bg-white border border-teal-200 rounded px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-medium text-slate-900">{inv.organization.name}</span>
                  <span className="text-slate-500 ml-2 capitalize">Role: {inv.role}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={updatingMemberId === inv.memberId}
                    onClick={() => handleRespondPendingInvite(inv.memberId, 'accept')}
                    className="px-2.5 py-1 rounded bg-[#0F766E] text-white font-medium hover:bg-teal-800 disabled:opacity-50"
                  >
                    Accept
                  </button>
                  <button
                    type="button"
                    disabled={updatingMemberId === inv.memberId}
                    onClick={() => handleRespondPendingInvite(inv.memberId, 'decline')}
                    className="px-2.5 py-1 rounded border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Decline
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {canEditOrg && !isDesignPreview && (
          <form onSubmit={handleInviteMember} className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end bg-slate-50 border border-slate-200 rounded-md p-4">
            <div className="flex-1">
              <label htmlFor="invite-member-email" className="block text-xs font-medium text-slate-700 mb-1">
                Teammate Email
              </label>
              <input
                id="invite-member-email"
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="teammate@company.com"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
              />
            </div>
            <div className="w-full sm:w-44">
              <label htmlFor="invite-member-role" className="block text-xs font-medium text-slate-700 mb-1">
                Role
              </label>
              <select
                id="invite-member-role"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as 'admin' | 'analyst' | 'viewer')}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
              >
                <option value="analyst">Analyst</option>
                <option value="admin">Admin</option>
                <option value="viewer">Viewer</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={inviting}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md whitespace-nowrap"
            >
              <UserPlus size={15} />
              <span>{inviting ? 'Inviting...' : 'Invite Member'}</span>
            </button>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2.5 pr-4 font-medium">Member</th>
                <th className="py-2.5 pr-4 font-medium">Role</th>
                <th className="py-2.5 pr-4 font-medium">Status</th>
                {canEditOrg && <th className="py-2.5 text-right font-medium">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {members.map((member) => {
                const isSelf = member.user_id === user?.id;
                const isTargetOwner = member.role === 'owner';
                const canModifyTarget =
                  canEditOrg &&
                  !isDesignPreview &&
                  !isSelf &&
                  !isTargetOwner &&
                  (member.role !== 'admin' || isOwner);
                const displayName = member.profile?.full_name || member.profile?.email || 'Team Member';
                const email = member.profile?.email || '';

                return (
                  <tr key={member.id}>
                    <td className="py-3 pr-4">
                      <p className="font-medium text-slate-900">
                        {displayName}
                        {isSelf && <span className="ml-1.5 text-xs text-slate-500">(You)</span>}
                      </p>
                      <p className="text-xs text-slate-500">{email}</p>
                    </td>
                    <td className="py-3 pr-4">
                      {canModifyTarget ? (
                        <select
                          aria-label={`Role for ${email}`}
                          disabled={updatingMemberId === member.id}
                          value={member.role}
                          onChange={(e) =>
                            handleUpdateMember(member.id, {
                              role: e.target.value as Exclude<OrgMemberRole, 'owner'>,
                            })
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800"
                        >
                          <option value="admin">Admin</option>
                          <option value="analyst">Analyst</option>
                          <option value="viewer">Viewer</option>
                        </select>
                      ) : (
                        <span className="capitalize font-medium text-slate-800">{member.role}</span>
                      )}
                    </td>
                    <td className="py-3 pr-4">
                      <StatusBadge status={member.status} />
                    </td>
                    {canEditOrg && (
                      <td className="py-3 text-right">
                        {canModifyTarget ? (
                          <div className="inline-flex items-center gap-2">
                            {member.status !== 'invited' && (
                              <button
                                type="button"
                                disabled={updatingMemberId === member.id}
                                onClick={() =>
                                  handleUpdateMember(member.id, {
                                    status: member.status === 'suspended' ? 'active' : 'suspended',
                                  })
                                }
                                className="px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50"
                              >
                                {member.status === 'suspended' ? 'Activate' : 'Suspend'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={updatingMemberId === member.id}
                              onClick={() => handleRemoveMember(member.id, email)}
                              aria-label={`Remove ${email}`}
                              className="p-1.5 text-rose-700 hover:bg-rose-50 rounded border border-rose-200 disabled:opacity-50"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Owner-only Ownership Transfer */}
      {isOwner && !isDesignPreview && (
        <section className="bg-white border border-slate-200 rounded-lg p-6">
          <div className="flex items-center gap-2 pb-4 mb-4 border-b border-slate-200">
            <ArrowRightLeft size={17} className="text-amber-600" />
            <div>
              <h2 className="text-base font-semibold text-[#0B1F3A]">Transfer Organization Ownership</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Assign ownership to another active team member. Your role will transition to Admin automatically.
              </p>
            </div>
          </div>

          {eligibleTransferCandidates.length === 0 ? (
            <p className="text-sm text-slate-500">
              Invite and activate at least one additional team member before transferring organization ownership.
            </p>
          ) : (
            <form onSubmit={handleTransferOwnership} className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <div>
                <label htmlFor="transfer-new-owner" className="block text-xs font-medium text-slate-700 mb-1.5">
                  New Organization Owner
                </label>
                <select
                  id="transfer-new-owner"
                  required
                  value={transferTargetUserId}
                  onChange={(e) => setTransferTargetUserId(e.target.value)}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">Select active teammate...</option>
                  {eligibleTransferCandidates.map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {m.profile?.full_name ? `${m.profile.full_name} (${m.profile.email})` : m.profile?.email} · {m.role}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="transfer-confirm" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Type TRANSFER to confirm
                </label>
                <div className="flex gap-2">
                  <input
                    id="transfer-confirm"
                    value={transferConfirmText}
                    onChange={(e) => setTransferConfirmText(e.target.value)}
                    placeholder="TRANSFER"
                    className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={transferring || !transferTargetUserId || transferConfirmText !== 'TRANSFER'}
                    className="px-4 py-2 text-sm font-medium text-white bg-amber-700 hover:bg-amber-800 disabled:opacity-50 rounded-md whitespace-nowrap"
                  >
                    {transferring ? 'Transferring...' : 'Transfer'}
                  </button>
                </div>
              </div>
            </form>
          )}
        </section>
      )}

      {/* Account Security & Session */}
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex items-center gap-2 pb-4 mb-4 border-b border-slate-200">
          <Shield size={17} className="text-[#0D9488]" />
          <h2 className="text-base font-semibold text-[#0B1F3A]">Account Security & Session</h2>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-slate-900">Password & Authentication</p>
            <p className="text-xs text-slate-500 mt-0.5">
              Request a password recovery email or sign out of your active session.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={sendingReset}
              onClick={handlePasswordReset}
              className="px-3.5 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
            >
              {sendingReset ? 'Sending...' : 'Send Password Reset'}
            </button>
            <button
              type="button"
              onClick={signOut}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-rose-700 border border-rose-200 rounded-md hover:bg-rose-50"
            >
              <LogOut size={15} />
              <span>{isDesignPreview ? 'Exit Preview' : 'Logout'}</span>
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
