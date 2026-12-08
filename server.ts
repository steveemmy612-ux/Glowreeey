import express from 'express';
import fs from 'fs';
import helmet from 'helmet';
import path from 'path';
import { getServerConfig } from './server/env.ts';
import { requireAuth, requireSupabase } from './server/middleware.ts';
import { auditsRouter } from './server/routes/audits.ts';
import { containersRouter } from './server/routes/containers.ts';
import { dashboardRouter } from './server/routes/dashboard.ts';
import { disputesRouter } from './server/routes/disputes.ts';
import { invoicesRouter } from './server/routes/invoices.ts';
import { notificationsRouter } from './server/routes/notifications.ts';
import { organizationsRouter } from './server/routes/organizations.ts';
import { recoveriesRouter } from './server/routes/recoveries.ts';
import { reportsRouter } from './server/routes/reports.ts';
import { shipmentsRouter } from './server/routes/shipments.ts';
import { getSupabaseAdmin } from './server/supabase.ts';
import { startInternalDbRunnerServer } from './server/internalDbRunner.ts';

async function startServer() {
  const cfg = getServerConfig();
  const app = express();

  app.set('trust proxy', true);
  app.use(
    helmet({
      // Allow AI Studio preview iframe while retaining core security headers
      frameguard: false,
      contentSecurityPolicy: false,
    })
  );

  const allowedOrigins = new Set<string>();
  if (cfg.appUrl) allowedOrigins.add(cfg.appUrl);
  allowedOrigins.add(`http://localhost:${cfg.port}`);

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (allowedOrigins.has(origin) || origin.endsWith('.run.app'))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, x-organization-id, x-file-name');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).send();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    const current = getServerConfig();
    res.json({
      status: 'ok',
      service: 'clearport',
      supabaseConfigured: current.supabaseConfigured,
      geminiConfigured: current.geminiConfigured,
      configurationIssues: current.configurationIssues,
    });
  });

  // Public runtime configuration (only public Supabase URL & anon key — never service_role or GEMINI_API_KEY)
  app.get('/api/config', (_req, res) => {
    const current = getServerConfig();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      supabaseConfigured: current.supabaseConfigured,
      supabaseUrl: current.supabaseConfigured ? current.supabaseUrl : null,
      supabaseAnonKey: current.supabaseConfigured ? current.supabaseAnonKey : null,
      geminiConfigured: current.geminiConfigured,
      configurationIssues: current.configurationIssues,
    });
  });

  app.get('/api/carriers', requireSupabase, requireAuth, async (_req, res) => {
    const admin = getSupabaseAdmin()!;
    const { data, error } = await admin
      .from('carriers')
      .select('id, scac, name, website')
      .eq('is_active', true)
      .order('name', { ascending: true });

    if (error) {
      res.status(500).json({ error: 'Unable to load ocean carriers.' });
      return;
    }
    res.json({ carriers: data ?? [] });
  });

  app.use('/api/organizations', requireSupabase, organizationsRouter);
  app.use('/api/shipments', requireSupabase, shipmentsRouter);
  app.use('/api/containers', requireSupabase, containersRouter);
  app.use('/api/invoices', requireSupabase, invoicesRouter);
  app.use('/api/audits', requireSupabase, auditsRouter);
  app.use('/api/disputes', requireSupabase, disputesRouter);
  app.use('/api/recoveries', requireSupabase, recoveriesRouter);
  app.use('/api/reports', requireSupabase, reportsRouter);
  app.use('/api/notifications', requireSupabase, notificationsRouter);
  app.use('/api/dashboard', requireSupabase, dashboardRouter);

  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled server error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  const internalRunner = await startInternalDbRunnerServer();
  const closeInternalRunner = () => {
    void internalRunner?.close();
  };
  process.once('SIGINT', closeInternalRunner);
  process.once('SIGTERM', closeInternalRunner);

  app.listen(cfg.port, '0.0.0.0', () => {
    console.log(`ClearPort server listening on http://0.0.0.0:${cfg.port} (supabaseConfigured=${cfg.supabaseConfigured})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ClearPort server:', err);
  process.exit(1);
});
