import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import {
  apiRequest,
  getSupabaseClient,
  loadRuntimeConfig,
  type RuntimeConfig,
} from '../lib/api';
import {
  PREVIEW_CARRIERS,
  PREVIEW_CONTAINERS,
  PREVIEW_ORGANIZATION,
  PREVIEW_PROFILE,
  PREVIEW_SHIPMENTS,
} from '../lib/previewData';
import type {
  Carrier,
  ContainerRecord,
  MembershipItem,
  Organization,
  OrgMemberRole,
  Shipment,
  UserProfile,
} from '../types/domain';

interface PreviewStore {
  organization: Organization;
  profile: UserProfile;
  shipments: Shipment[];
  containers: ContainerRecord[];
  carriers: Carrier[];
}

interface AuthContextValue {
  runtimeConfig: RuntimeConfig | null;
  loading: boolean;
  session: Session | null;
  user: User | null;
  memberships: MembershipItem[];
  pendingInvitations: Array<{
    memberId: string;
    role: OrgMemberRole;
    status: string;
    created_at: string;
    organization: Organization;
  }>;
  activeOrg: Organization | null;
  activeRole: OrgMemberRole | null;
  orgLoading: boolean;
  isDesignPreview: boolean;
  previewStore: PreviewStore;
  setPreviewStore: React.Dispatch<React.SetStateAction<PreviewStore>>;
  enterDesignPreview: () => void;
  exitDesignPreview: () => void;
  retryRuntimeConfig: () => Promise<void>;
  refreshMemberships: () => Promise<void>;
  selectOrganization: (orgId: string) => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const INITIAL_PREVIEW_STORE: PreviewStore = {
  organization: PREVIEW_ORGANIZATION,
  profile: PREVIEW_PROFILE,
  shipments: PREVIEW_SHIPMENTS,
  containers: PREVIEW_CONTAINERS,
  carriers: PREVIEW_CARRIERS,
};

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [runtimeConfig, setRuntimeConfig] = useState<RuntimeConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [memberships, setMemberships] = useState<MembershipItem[]>([]);
  const [pendingInvitations, setPendingInvitations] = useState<
    Array<{
      memberId: string;
      role: OrgMemberRole;
      status: string;
      created_at: string;
      organization: Organization;
    }>
  >([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [orgLoading, setOrgLoading] = useState(false);

  const [isDesignPreview, setIsDesignPreview] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1' || params.get('preview') === '1') {
      window.sessionStorage.setItem('clearport_design_preview', '1');
      return true;
    }
    return window.sessionStorage.getItem('clearport_design_preview') === '1';
  });
  const [previewStore, setPreviewStore] = useState<PreviewStore>(INITIAL_PREVIEW_STORE);

  const refreshMemberships = useCallback(async (accessToken?: string | null) => {
    setOrgLoading(true);
    try {
      const res = await apiRequest<{
        memberships: MembershipItem[];
        pendingInvitations?: Array<{
          memberId: string;
          role: OrgMemberRole;
          status: string;
          created_at: string;
          organization: Organization;
        }>;
      }>('/api/organizations/mine', {
        accessToken,
      });
      const valid = res.memberships.filter((m) => Boolean(m.organization));
      setMemberships(valid);
      setPendingInvitations((res.pendingInvitations ?? []).filter((inv) => Boolean(inv.organization)));
      setSelectedOrgId((prev) => {
        if (prev && valid.some((m) => m.organization.id === prev)) return prev;
        return valid[0]?.organization.id ?? null;
      });
    } catch {
      setMemberships([]);
      setPendingInvitations([]);
      setSelectedOrgId(null);
    } finally {
      setOrgLoading(false);
    }
  }, []);

  const initFromConfig = useCallback(
    async (forceRefresh = false): Promise<(() => void) | undefined> => {
      const cfg = await loadRuntimeConfig(forceRefresh);
      setRuntimeConfig(cfg);

      if (!cfg.supabaseConfigured) {
        setLoading(false);
        return undefined;
      }

      window.sessionStorage.removeItem('clearport_design_preview');
      setIsDesignPreview(false);
      const client = getSupabaseClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
      if (!client) {
        setLoading(false);
        return undefined;
      }

      const { data } = await client.auth.getSession();
      setSession(data.session);
      setLoading(false);
      if (data.session) {
        void refreshMemberships(data.session.access_token);
      }

      const { data: authListener } = client.auth.onAuthStateChange((_event, nextSession) => {
        setSession(nextSession);
        setLoading(false);
        if (nextSession) {
          void refreshMemberships(nextSession.access_token);
        } else {
          setMemberships([]);
          setPendingInvitations([]);
          setSelectedOrgId(null);
        }
      });

      return () => authListener.subscription.unsubscribe();
    },
    [refreshMemberships]
  );

  useEffect(() => {
    let mounted = true;
    let unsubscribe: (() => void) | undefined;

    void initFromConfig(false).then((unsub) => {
      if (!mounted) {
        unsub?.();
        return;
      }
      unsubscribe = unsub;
    });

    return () => {
      mounted = false;
      unsubscribe?.();
    };
  }, [initFromConfig]);

  const retryRuntimeConfig = useCallback(async () => {
    setLoading(true);
    await initFromConfig(true);
  }, [initFromConfig]);

  const enterDesignPreview = useCallback(() => {
    if (runtimeConfig?.supabaseConfigured) return;
    window.sessionStorage.setItem('clearport_design_preview', '1');
    setIsDesignPreview(true);
  }, [runtimeConfig]);

  const exitDesignPreview = useCallback(() => {
    window.sessionStorage.removeItem('clearport_design_preview');
    setIsDesignPreview(false);
  }, []);

  const signOut = useCallback(async () => {
    window.sessionStorage.removeItem('clearport_design_preview');
    if (isDesignPreview) {
      setIsDesignPreview(false);
      return;
    }
    const client = getSupabaseClient();
    if (client) {
      await client.auth.signOut();
    }
    setSession(null);
    setMemberships([]);
    setPendingInvitations([]);
    setSelectedOrgId(null);
  }, [isDesignPreview]);

  const activeMembership =
    memberships.find((m) => m.organization.id === selectedOrgId) ?? memberships[0] ?? null;

  const activeOrg = isDesignPreview
    ? previewStore.organization
    : activeMembership?.organization ?? null;

  const activeRole: OrgMemberRole | null = isDesignPreview
    ? 'owner'
    : activeMembership?.role ?? null;

  return (
    <AuthContext.Provider
      value={{
        runtimeConfig,
        loading,
        session,
        user: session?.user ?? null,
        memberships,
        pendingInvitations,
        activeOrg,
        activeRole,
        orgLoading,
        isDesignPreview,
        previewStore,
        setPreviewStore,
        enterDesignPreview,
        exitDesignPreview,
        retryRuntimeConfig,
        refreshMemberships: () => refreshMemberships(session?.access_token),
        selectOrganization: setSelectedOrgId,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
