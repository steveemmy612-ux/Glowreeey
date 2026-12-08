import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { OrgMemberRole } from '../src/types/domain.ts';
import { getSupabaseAdmin } from './supabase.ts';

export interface AuthContext {
  userId: string;
  email: string;
}

export interface OrgContext extends AuthContext {
  organizationId: string;
  role: OrgMemberRole;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
    org?: OrgContext;
    accessToken?: string;
  }
}

const uuidSchema = z.string().uuid();

export function mapPgError(error: { code?: string; message?: string } | null, fallbackMessage: string): {
  status: number;
  message: string;
} {
  if (!error) return { status: 500, message: fallbackMessage };
  if (error.code === '42501') return { status: 403, message: 'You do not have permission to perform this operation.' };
  if (error.code === '23505') return { status: 409, message: 'A record with this unique identifier already exists.' };
  if (error.code === '23503') return { status: 400, message: 'Referenced record could not be found.' };
  if (error.code === '23514') return { status: 400, message: 'Submitted values failed database validation constraints.' };
  return { status: 500, message: fallbackMessage };
}

export async function requireSupabase(req: Request, res: Response, next: NextFunction): Promise<void> {
  const admin = getSupabaseAdmin();
  if (!admin) {
    res.status(503).json({
      error: 'Supabase database and authentication are not configured on this server.',
      code: 'SUPABASE_NOT_CONFIGURED',
    });
    return;
  }
  next();
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const admin = getSupabaseAdmin();
  if (!admin) {
    res.status(503).json({
      error: 'Supabase authentication is not configured.',
      code: 'SUPABASE_NOT_CONFIGURED',
    });
    return;
  }

  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication token is empty.' });
    return;
  }

  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) {
    res.status(401).json({ error: 'Session is invalid or expired. Please sign in again.' });
    return;
  }

  req.accessToken = token;
  req.auth = {
    userId: data.user.id,
    email: data.user.email ?? '',
  };
  next();
}

/**
 * Verifies organization membership directly in PostgreSQL.
 * Never trusts an x-organization-id header without confirming an active membership row.
 */
export async function requireOrgContext(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!req.auth) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const admin = getSupabaseAdmin();
  if (!admin) {
    res.status(503).json({ error: 'Supabase is not configured.', code: 'SUPABASE_NOT_CONFIGURED' });
    return;
  }

  const rawOrgHeader = req.headers['x-organization-id'];
  let requestedOrgId: string | undefined;

  if (typeof rawOrgHeader === 'string' && rawOrgHeader.trim().length > 0) {
    const parsed = uuidSchema.safeParse(rawOrgHeader.trim());
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid organization identifier format.' });
      return;
    }
    requestedOrgId = parsed.data;
  }

  let query = admin
    .from('organization_members')
    .select('organization_id, role')
    .eq('user_id', req.auth.userId)
    .eq('status', 'active');

  if (requestedOrgId) {
    query = query.eq('organization_id', requestedOrgId);
  } else {
    query = query.order('created_at', { ascending: true }).limit(1);
  }

  const { data: memberships, error } = await query;
  if (error) {
    console.error('Membership verification error:', error);
    res.status(500).json({ error: 'Unable to verify organization access.' });
    return;
  }

  if (!memberships || memberships.length === 0) {
    res.status(403).json({
      error: requestedOrgId
        ? 'Access denied for the requested organization.'
        : 'No active organization membership found for this account.',
      code: 'NO_ORGANIZATION',
    });
    return;
  }

  req.org = {
    ...req.auth,
    organizationId: memberships[0].organization_id as string,
    role: memberships[0].role as OrgMemberRole,
  };
  next();
}

export function requireOrgRole(allowedRoles: OrgMemberRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.org) {
      res.status(403).json({ error: 'Organization context required.' });
      return;
    }
    if (!allowedRoles.includes(req.org.role)) {
      res.status(403).json({ error: 'Your role does not permit this operation.' });
      return;
    }
    next();
  };
}
