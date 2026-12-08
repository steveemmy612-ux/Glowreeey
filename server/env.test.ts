import test from 'node:test';
import assert from 'node:assert/strict';
import { getServerConfig, normalizeSupabaseUrl } from './env.ts';

test('normalizeSupabaseUrl strips /rest/v1/, /auth/v1/, /storage/v1/, and trailing slashes', () => {
  assert.equal(
    normalizeSupabaseUrl('https://exampleprojectref.supabase.co/rest/v1/'),
    'https://exampleprojectref.supabase.co'
  );
  assert.equal(
    normalizeSupabaseUrl('https://exampleprojectref.supabase.co/auth/v1/callback'),
    'https://exampleprojectref.supabase.co'
  );
  assert.equal(
    normalizeSupabaseUrl('https://exampleprojectref.supabase.co/storage/v1/object'),
    'https://exampleprojectref.supabase.co'
  );
  assert.equal(
    normalizeSupabaseUrl('  https://exampleprojectref.supabase.co/  '),
    'https://exampleprojectref.supabase.co'
  );
  assert.equal(
    normalizeSupabaseUrl('https://db.custom-domain.example/rest/v1/'),
    'https://db.custom-domain.example'
  );
  assert.equal(normalizeSupabaseUrl('MY_SUPABASE_URL'), null);
  assert.equal(normalizeSupabaseUrl('not-a-url'), null);
});

test('getServerConfig normalizes SUPABASE_URL and VITE_SUPABASE_URL without modifying keys', () => {
  const prev = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  };

  try {
    process.env.SUPABASE_URL = 'https://exampleprojectref.supabase.co/rest/v1/';
    process.env.VITE_SUPABASE_URL = 'https://exampleprojectref.supabase.co/auth/v1/';
    process.env.SUPABASE_ANON_KEY = 'sb_publishable_test_key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_test_key';
    process.env.GEMINI_API_KEY = 'test-gemini-key';

    const cfg = getServerConfig();
    assert.equal(cfg.supabaseUrl, 'https://exampleprojectref.supabase.co');
    assert.equal(cfg.supabaseAnonKey, 'sb_publishable_test_key');
    assert.equal(cfg.supabaseServiceRoleKey, 'sb_secret_test_key');
    assert.equal(cfg.geminiApiKey, 'test-gemini-key');
    assert.equal(cfg.supabaseConfigured, true);
    assert.equal(cfg.geminiConfigured, true);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
