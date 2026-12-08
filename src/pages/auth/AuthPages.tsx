import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { getSupabaseClient } from '../../lib/api';

function SupabaseConfigNotice({
  issues,
  retrying,
  onRetry,
  onOpenPreview,
}: {
  issues: string[];
  retrying: boolean;
  onRetry: () => void;
  onOpenPreview: () => void;
}) {
  return (
    <div className="mb-6 rounded-md border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 space-y-2.5">
      <div className="flex items-start gap-2">
        <AlertCircle size={16} className="text-amber-700 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-semibold text-amber-950">Supabase Configuration Required for Live Auth</p>
          <p className="leading-relaxed">
            Set <span className="font-mono">SUPABASE_URL</span>, <span className="font-mono">SUPABASE_ANON_KEY</span>, and{' '}
            <span className="font-mono">SUPABASE_SERVICE_ROLE_KEY</span> in environment secrets and apply{' '}
            <span className="font-mono">supabase/migrations/0001_stage1_foundation.sql</span>.
          </p>
          {issues.length > 0 && (
            <ul className="list-disc pl-4 space-y-0.5 text-amber-950/90">
              {issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-white bg-[#0B1F3A] rounded hover:bg-[#132D52] disabled:opacity-50 transition-colors"
        >
          <span>{retrying ? 'Checking Server Configuration...' : 'Retry Connection Check'}</span>
        </button>
        <button
          type="button"
          onClick={onOpenPreview}
          className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-[#0B1F3A] bg-white border border-amber-300 rounded hover:bg-amber-100/60 transition-colors"
        >
          <span>Open UI Design Preview (Sample In-Memory Data)</span>
          <ArrowRight size={14} />
        </button>
      </div>
    </div>
  );
}

function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  const { runtimeConfig, loading: authLoading, enterDesignPreview, retryRuntimeConfig } = useAuth();
  const navigate = useNavigate();

  const handlePreview = () => {
    enterDesignPreview();
    navigate('/overview');
  };

  return (
    <div className="min-h-screen bg-[#071426] flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-md mb-6 flex items-center justify-between text-white">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded bg-[#0D9488] flex items-center justify-center text-xs font-bold">
            CP
          </span>
          <span className="text-xl font-semibold tracking-tight font-display">ClearPort</span>
        </div>
        <span className="text-xs text-slate-400">US Maritime Financial Operations</span>
      </div>

      <div className="w-full max-w-md bg-white rounded-lg border border-slate-200 p-7 sm:p-8 shadow-lg">
        <div className="mb-6">
          <h1 className="text-xl font-semibold text-[#0B1F3A]">{title}</h1>
          <p className="text-sm text-slate-500 mt-1">{subtitle}</p>
        </div>

        {runtimeConfig && !runtimeConfig.supabaseConfigured && (
          <SupabaseConfigNotice
            issues={runtimeConfig.configurationIssues ?? []}
            retrying={authLoading}
            onRetry={() => void retryRuntimeConfig()}
            onOpenPreview={handlePreview}
          />
        )}

        {children}
      </div>

      <div className="w-full max-w-lg mt-5 flex items-center justify-center gap-2 text-xs text-slate-400 text-center">
        <ShieldCheck size={14} className="text-teal-400 shrink-0" />
        <span>Organization-isolated workspace · Supabase PostgreSQL & Row Level Security</span>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { runtimeConfig } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const client = getSupabaseClient();
    if (!client) {
      setError('Supabase authentication is not configured yet. Configure environment secrets or open the UI Design Preview.');
      return;
    }

    setLoading(true);
    const { error: authError } = await client.auth.signInWithPassword({ email: email.trim(), password });
    setLoading(false);
    if (authError) {
      setError(authError.message);
      return;
    }
    navigate('/overview');
  };

  return (
    <AuthShell
      title="Sign in to ClearPort"
      subtitle="Audit demurrage & detention invoices and track recovery evidence"
    >
      {error && (
        <div role="alert" className="mb-4 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="login-email" className="block text-sm font-medium text-slate-700 mb-1.5">
            Work Email
          </label>
          <input
            id="login-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="finance@importer-company.com"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-[#0D9488]"
          />
        </div>

        <div>
          <label htmlFor="login-password" className="block text-sm font-medium text-slate-700 mb-1.5">
            Password
          </label>
          <input
            id="login-password"
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-[#0D9488]"
          />
        </div>

        <button
          type="submit"
          disabled={loading || !runtimeConfig?.supabaseConfigured}
          className="w-full py-2.5 px-4 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md transition-colors"
        >
          {loading ? 'Signing in...' : 'Sign In'}
        </button>
      </form>

      <div className="mt-6 pt-5 border-t border-slate-200 flex items-center justify-between text-sm">
        <Link to="/reset-password" className="text-[#0F766E] hover:underline font-medium">
          Forgot password?
        </Link>
        <Link to="/register" className="text-[#0B1F3A] hover:underline font-medium">
          Create account
        </Link>
      </div>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { runtimeConfig } = useAuth();
  const navigate = useNavigate();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMessage(null);

    if (fullName.trim().length < 2) {
      setError('Please enter your full name.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    const client = getSupabaseClient();
    if (!client) {
      setError('Supabase authentication is not configured yet.');
      return;
    }

    setLoading(true);
    const { data, error: signUpError } = await client.auth.signUp({
      email: email.trim(),
      password,
      options: {
        data: { full_name: fullName.trim() },
      },
    });
    setLoading(false);

    if (signUpError) {
      setError(signUpError.message);
      return;
    }

    if (data.session) {
      navigate('/onboarding');
    } else {
      setSuccessMessage('Account created. Check your inbox to confirm your email address, then sign in.');
    }
  };

  return (
    <AuthShell title="Create ClearPort Account" subtitle="Step 1 of 2 · Register your user credentials">
      {error && (
        <div role="alert" className="mb-4 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800">
          {error}
        </div>
      )}
      {successMessage && (
        <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900">
          {successMessage}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="reg-name" className="block text-sm font-medium text-slate-700 mb-1.5">
            Full Name
          </label>
          <input
            id="reg-name"
            type="text"
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Elena Vance"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-[#0D9488]"
          />
        </div>

        <div>
          <label htmlFor="reg-email" className="block text-sm font-medium text-slate-700 mb-1.5">
            Business Email
          </label>
          <input
            id="reg-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="finance@importer-company.com"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-[#0D9488]"
          />
        </div>

        <div>
          <label htmlFor="reg-password" className="block text-sm font-medium text-slate-700 mb-1.5">
            Password (minimum 8 characters)
          </label>
          <input
            id="reg-password"
            type="password"
            minLength={8}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-[#0D9488]"
          />
        </div>

        <button
          type="submit"
          disabled={loading || !runtimeConfig?.supabaseConfigured}
          className="w-full py-2.5 px-4 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md transition-colors"
        >
          {loading ? 'Creating account...' : 'Create Account'}
        </button>
      </form>

      <div className="mt-6 pt-5 border-t border-slate-200 text-sm text-slate-600">
        Already have an account?{' '}
        <Link to="/login" className="text-[#0F766E] hover:underline font-medium">
          Sign in
        </Link>
      </div>
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const { runtimeConfig } = useAuth();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const client = getSupabaseClient();
    if (!client) {
      setError('Supabase authentication is not configured yet.');
      return;
    }

    setLoading(true);
    const { error: resetError } = await client.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/update-password`,
    });
    setLoading(false);

    if (resetError) {
      setError(resetError.message);
      return;
    }
    setSent(true);
  };

  return (
    <AuthShell
      title="Reset Password"
      subtitle="Enter your work email to receive a secure password recovery link"
    >
      {error && (
        <div role="alert" className="mb-4 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800">
          {error}
        </div>
      )}
      {sent && (
        <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900">
          If an account exists for that email address, password recovery instructions have been sent.
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="reset-email" className="block text-sm font-medium text-slate-700 mb-1.5">
            Work Email
          </label>
          <input
            id="reset-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-[#0D9488]"
          />
        </div>
        <button
          type="submit"
          disabled={loading || !runtimeConfig?.supabaseConfigured}
          className="w-full py-2.5 px-4 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md transition-colors"
        >
          {loading ? 'Sending recovery email...' : 'Send Reset Link'}
        </button>
      </form>

      <div className="mt-6 pt-5 border-t border-slate-200 text-sm">
        <Link to="/login" className="text-[#0F766E] hover:underline font-medium">
          Back to sign in
        </Link>
      </div>
    </AuthShell>
  );
}

export function UpdatePasswordPage() {
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }

    const client = getSupabaseClient();
    if (!client) {
      setError('Supabase authentication is not configured.');
      return;
    }

    setLoading(true);
    const { error: updateErr } = await client.auth.updateUser({ password });
    setLoading(false);

    if (updateErr) {
      setError(updateErr.message);
      return;
    }
    navigate('/overview');
  };

  return (
    <AuthShell title="Set New Password" subtitle="Choose a strong password for your ClearPort account">
      {error && (
        <div role="alert" className="mb-4 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800">
          {error}
        </div>
      )}
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="new-password" className="block text-sm font-medium text-slate-700 mb-1.5">
            New Password
          </label>
          <input
            id="new-password"
            type="password"
            minLength={8}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30"
          />
        </div>
        <div>
          <label htmlFor="confirm-password" className="block text-sm font-medium text-slate-700 mb-1.5">
            Confirm Password
          </label>
          <input
            id="confirm-password"
            type="password"
            minLength={8}
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30"
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="w-full py-2.5 px-4 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md transition-colors"
        >
          {loading ? 'Updating password...' : 'Update Password'}
        </button>
      </form>
    </AuthShell>
  );
}
