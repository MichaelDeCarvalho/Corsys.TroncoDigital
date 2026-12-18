#!/usr/bin/env node
/**
 * Residual MFA Recovery Trial (ADR-0058 / Issue #101) — Disposable Local Supabase Only.
 *
 * Proves real end-to-end GoTrue + PostgreSQL + Edge Function (`mfa-recovery-reset`)
 * behavior without touching DEV/PROD, without direct writes to `auth.*`, and without
 * fabricating session revocation outcomes.
 *
 * Modes:
 *   node scripts/check_mfa_recovery_residual_ci.mjs --self-test
 *   node scripts/check_mfa_recovery_residual_ci.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const FORBIDDEN_REMOTE_PATTERNS = [
  /supabase\.co/i,
  /supabase\.in/i,
  /szqkdekwhzxsoxorgvaz/i,
  /corsystronco/i,
  /workers\.dev/i,
  /pages\.dev/i,
];

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);
export const AUDIT_TRAIL_SELECT_SQL = `
  select coalesce(json_agg(row_to_json(t) order by t.created_at asc)::text, '[]')
  from (
    select action, resource_type, resource_id, metadata, created_at
    from public.saas_master_audit_logs
  ) t;
`.trim();

function readLocalSupabaseProjectId() {
  const tomlPath = path.join(ROOT_DIR, 'supabase', 'config.toml');
  const raw = fs.readFileSync(tomlPath, 'utf8');
  const match = raw.match(/^\s*project_id\s*=\s*"([^"]+)"/m);
  assert.ok(match && match[1], 'Could not determine project_id from supabase/config.toml');
  return match[1].trim();
}

function loadCreateClient() {
  const localRequire = createRequire(import.meta.url);
  const candidates = [
    path.join(ROOT_DIR, 'dev-gate', 'package.json'),
    path.join(ROOT_DIR, 'package.json'),
  ];
  for (const pkgJson of candidates) {
    try {
      const req = createRequire(pkgJson);
      const mod = req('@supabase/supabase-js');
      if (typeof mod?.createClient === 'function') {
        return mod.createClient;
      }
    } catch {
      // Try next resolution candidate.
    }
  }
  const mod = localRequire('@supabase/supabase-js');
  return mod.createClient;
}

export function trackSecret(secretsTracker, value) {
  if (!secretsTracker || typeof value !== 'string' || value.length < 6) return;
  if (Array.isArray(secretsTracker)) {
    if (!secretsTracker.includes(value)) secretsTracker.push(value);
  } else if (secretsTracker instanceof Set) {
    secretsTracker.add(value);
  }
}

export function sanitizeForLog(input, extraForbidden = []) {
  let text = typeof input === 'string' ? input : JSON.stringify(input ?? '');
  text = text
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/otpauth:\/\/[^\s"']+/gi, '[REDACTED_OTPAUTH]')
    .replace(/(postgres(?:ql)?:\/\/[^:\s/@"']+:)(?!\[REDACTED\])[^@\s"']+(@)/gi, '$1[REDACTED]$2')
    .replace(
      /("(?:[a-z0-9_]*?(?:secret|password|token|apikey|api_key|authorization|otp|recovery_code|service_role_key|anon_key|jwt_secret))"\s*:\s*)(?:"(?:[^"\\]|\\.)*"|\d{4,})/gi,
      '$1"[REDACTED]"',
    )
    .replace(
      /(\b(?:[a-z0-9_]*?(?:secret|password|token|apikey|api_key|authorization|otp|recovery_code|service_role_key|anon_key|jwt_secret))\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s"',}]+)/gi,
      '$1[REDACTED]',
    );
  for (const token of extraForbidden) {
    if (typeof token === 'string' && token.length >= 6) {
      text = text.split(token).join('[REDACTED]');
    }
  }
  return text;
}

export function formatSanitizedError(err, extraForbidden = []) {
  const parts = [err?.stack || err?.message || String(err)];
  if (err && typeof err === 'object') {
    if (err.actual !== undefined) {
      parts.push(`actual=${typeof err.actual === 'string' ? err.actual : JSON.stringify(err.actual)}`);
    }
    if (err.expected !== undefined) {
      parts.push(`expected=${typeof err.expected === 'string' ? err.expected : JSON.stringify(err.expected)}`);
    }
    if (err.cause) {
      parts.push(`cause=${err.cause?.stack || err.cause?.message || String(err.cause)}`);
    }
  }
  return sanitizeForLog(parts.join(' | '), extraForbidden);
}

export function assertNoSecretLeakage(payload, extraForbidden = []) {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload ?? '');
  assert.equal(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/.test(serialized), false, 'JWT leaked in inspected payload');
  assert.equal(/otpauth:\/\//i.test(serialized), false, 'otpauth URI leaked in inspected payload');
  assert.equal(/Bearer\s+(?!\[REDACTED\])[A-Za-z0-9\-._~+/=]{6,}/i.test(serialized), false, 'Bearer token leaked in inspected payload');
  assert.equal(/(postgres(?:ql)?:\/\/[^:\s/@"']+:)(?!\[REDACTED\])[^@\s"']+(@)/i.test(serialized), false, 'Database password leaked in URI');
  assert.equal(
    /"(?:[a-z0-9_]*?(?:secret|password|totp_secret|recovery_code|access_token|refresh_token|apikey|api_key|service_role_key|anon_key|jwt_secret|authorization|otp))"\s*:\s*(?:"(?!\[REDACTED\])(?:[^"\\]|\\.)+"|\d{4,})/i.test(serialized),
    false,
    'Credential/secret JSON property leaked in inspected payload',
  );
  assert.equal(
    /\b(?:[a-z0-9_]*?(?:secret|password|totp_secret|recovery_code|access_token|refresh_token|apikey|api_key|service_role_key|anon_key|jwt_secret|authorization|otp))\s*[:=]\s*(?!["']?\[REDACTED["']?)(?:"[^"]+"|'[^']+'|[^\s"',}]+)/i.test(serialized),
    false,
    'Credential/secret key-value leaked in inspected payload',
  );
  for (const token of extraForbidden) {
    if (typeof token === 'string' && token.length >= 6) {
      assert.equal(serialized.includes(token), false, 'Forbidden ephemeral secret appeared in inspected payload');
    }
  }
}

export function validateLocalIsolation({ supabaseUrl, appOrigin, dbUrl }) {
  assert.ok(typeof supabaseUrl === 'string' && supabaseUrl.trim().length > 0, 'SUPABASE_URL is required');
  assert.ok(typeof appOrigin === 'string' && appOrigin.trim().length > 0, 'MFA_RECOVERY_APP_ORIGIN is required');

  const combined = [supabaseUrl, appOrigin, dbUrl ?? ''].join(' ');
  for (const pattern of FORBIDDEN_REMOTE_PATTERNS) {
    assert.equal(pattern.test(combined), false, `Fail-closed isolation error: forbidden remote reference matched (${pattern})`);
  }

  const parsedSupabase = new URL(supabaseUrl);
  assert.equal(parsedSupabase.protocol, 'http:', `SUPABASE_URL must be local http:, got ${parsedSupabase.protocol}`);
  assert.ok(LOCAL_HOSTS.has(parsedSupabase.hostname), `SUPABASE_URL must target 127.0.0.1 or localhost, got ${parsedSupabase.hostname}`);

  const parsedOrigin = new URL(appOrigin);
  assert.equal(parsedOrigin.protocol, 'https:', `MFA_RECOVERY_APP_ORIGIN must use https:, got ${parsedOrigin.protocol}`);
  assert.equal(parsedOrigin.href, `${parsedOrigin.origin}/`, 'MFA_RECOVERY_APP_ORIGIN must be a bare origin without path/query/hash');
  const isAllowedTestOriginHost =
    LOCAL_HOSTS.has(parsedOrigin.hostname)
    || parsedOrigin.hostname.endsWith('.invalid')
    || parsedOrigin.hostname.endsWith('.local');
  assert.ok(
    isAllowedTestOriginHost,
    `MFA_RECOVERY_APP_ORIGIN host must be local/.invalid/.local in CI, got ${parsedOrigin.hostname}`,
  );

  if (dbUrl && dbUrl.trim().length > 0) {
    const parsedDb = new URL(dbUrl);
    assert.ok(
      parsedDb.protocol === 'postgresql:' || parsedDb.protocol === 'postgres:',
      `SUPABASE_DB_URL must use postgres protocol, got ${parsedDb.protocol}`,
    );
    assert.ok(LOCAL_HOSTS.has(parsedDb.hostname), `SUPABASE_DB_URL must target 127.0.0.1 or localhost, got ${parsedDb.hostname}`);
  }

  return {
    supabaseOrigin: parsedSupabase.origin,
    appOrigin: parsedOrigin.origin,
  };
}

export function decodeBase32(base32Secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = String(base32Secret)
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/=+$/, '');
  assert.ok(/^[A-Z2-7]+$/.test(cleaned) && cleaned.length >= 16, 'Invalid Base32 TOTP secret length/charset');

  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    assert.ok(idx >= 0, 'Invalid Base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotp(base32Secret, { timestampMs = Date.now(), periodSec = 30, digits = 6 } = {}) {
  const key = decodeBase32(base32Secret);
  const counter = BigInt(Math.floor(timestampMs / 1000 / periodSec));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(counter, 0);

  const hmac = createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff);
  const otp = binary % (10 ** digits);
  return String(otp).padStart(digits, '0');
}

export function assertZeroAuthDmlSql(sql) {
  const normalized = sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const forbiddenAuthWrite = /\b(insert\s+into|update|delete\s+from|truncate|alter\s+table|drop\s+table|create\s+table)\s+["']?auth["']?\./i;
  assert.equal(forbiddenAuthWrite.test(normalized), false, 'Forbidden direct DDL/DML on auth.* detected');
}

export function assertReadOnlySelectSql(sql) {
  assertZeroAuthDmlSql(sql);
  const normalized = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim();
  assert.ok(/^(select|with)\b/i.test(normalized), 'Expected read-only SELECT/WITH query');
  assert.equal(/\b(insert|update|delete|alter|drop|create|truncate|grant|revoke)\b/i.test(normalized), false, 'Write keyword detected in read-only SQL');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findLocalDbContainer() {
  const projectId = readLocalSupabaseProjectId();
  const out = execFileSync(
    'docker',
    [
      'ps',
      '--format',
      '{{.Names}}',
      '--filter',
      `label=com.supabase.cli.project=${projectId}`,
      '--filter',
      'name=supabase_db_',
    ],
    { encoding: 'utf8' },
  ).trim();
  if (out) {
    return out.split(/\r?\n/)[0].trim();
  }
  return `supabase_db_${projectId}`;
}

function hasHostPsql() {
  try {
    execFileSync('psql', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function createLocalDbRunner(dbUrl) {
  const useHostPsql = Boolean(dbUrl && hasHostPsql());
  const containerName = useHostPsql ? null : findLocalDbContainer();

  function execRawSql(sql) {
    assertZeroAuthDmlSql(sql);
    if (useHostPsql) {
      return execFileSync(
        'psql',
        [dbUrl, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
        { input: sql, encoding: 'utf8' },
      ).trim();
    }
    return execFileSync(
      'docker',
      [
        'exec',
        '-i',
        containerName,
        'psql',
        '-X',
        '-q',
        '-t',
        '-A',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'postgres',
        '-d',
        'postgres',
      ],
      { input: sql, encoding: 'utf8' },
    ).trim();
  }

  return {
    queryReadOnly(sql) {
      assertReadOnlySelectSql(sql);
      return execRawSql(sql);
    },
    seedInitialPlatformStaffRows(rows) {
      assert.equal(Array.isArray(rows) && rows.length === 3, true);
      const valuesSql = rows
        .map(({ userId, role, factorId }) => {
          assert.match(userId, /^[0-9a-f-]{36}$/i);
          assert.match(factorId, /^[0-9a-f-]{36}$/i);
          assert.ok(role === 'MASTER' || role === 'SUPPORT');
          return `('${userId}'::uuid, '${role}', true, 'enrolled', '${factorId}'::uuid, now(), null)`;
        })
        .join(',\n          ');

      // Initial fixture-only seed strictly on public.platform_staff (NEVER auth.*),
      // mirroring existing reconciled operators prior to executing recovery workflow tests.
      const seedSql = `
        begin;
        alter table public.platform_staff disable trigger platform_staff_mfa_transition_guard;
        insert into public.platform_staff (
          user_id, role, active, mfa_enrollment_status,
          mfa_authorized_factor_id, mfa_enrolled_at, mfa_recovery_request_id
        ) values
          ${valuesSql};
        alter table public.platform_staff enable trigger platform_staff_mfa_transition_guard;
        commit;
        select tgenabled::text
        from pg_trigger
        where tgrelid = 'public.platform_staff'::regclass
          and tgname = 'platform_staff_mfa_transition_guard';
      `;
      const triggerState = execRawSql(seedSql);
      assert.equal(triggerState, 'O', 'platform_staff_mfa_transition_guard must be re-enabled (O) immediately after initial bootstrap');
    },
  };
}

function makeClient(createClient, url, key, accessToken = null) {
  return createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
    ...(accessToken
      ? { global: { headers: { Authorization: `Bearer ${accessToken}` } } }
      : {}),
  });
}

async function createEphemeralUser(serviceClient, label, secretsTracker) {
  const suffix = randomBytes(6).toString('hex');
  const email = `ci-mfa-${label}-${suffix}@disposable-ci.invalid`;
  const password = `CiMfa!${randomBytes(12).toString('base64url')}9aA`;
  secretsTracker.push(password);

  const { data, error } = await serviceClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.equal(error, null, `createUser failed for ${label}: ${error?.message ?? ''}`);
  assert.ok(data?.user?.id, `Missing user id for ${label}`);
  return { id: data.user.id, email, password };
}

async function signInPasswordOnly(createClient, url, anonKey, user, secretsTracker) {
  const client = makeClient(createClient, url, anonKey);
  const { data, error } = await client.auth.signInWithPassword({
    email: user.email,
    password: user.password,
  });
  assert.equal(error, null, `signInWithPassword failed: ${error?.message ?? ''}`);
  assert.ok(data?.session?.access_token, 'Expected session access token');
  if (data.session.refresh_token) secretsTracker.push(data.session.refresh_token);
  secretsTracker.push(data.session.access_token);

  const { data: aalData, error: aalErr } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
  assert.equal(aalErr, null, `getAuthenticatorAssuranceLevel failed: ${aalErr?.message ?? ''}`);
  assert.equal(aalData?.currentLevel, 'aal1', 'Expected fresh password login at AAL1');

  return { client, accessToken: data.session.access_token };
}

async function enrollAndVerifyTotp(client, friendlyName, secretsTracker) {
  // Avoid 30-second window edge flip during verification.
  const msIntoStep = Date.now() % 30_000;
  if (msIntoStep > 27_500) {
    await sleep(30_000 - msIntoStep + 250);
  }

  const { data: enrolled, error: enrollErr } = await client.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName,
  });
  assert.equal(enrollErr, null, `auth.mfa.enroll failed: ${enrollErr?.message ?? ''}`);
  assert.ok(enrolled?.id, 'Missing enrolled factor id');
  assert.ok(enrolled?.totp?.secret, 'Missing in-memory TOTP secret');
  secretsTracker.push(enrolled.totp.secret);

  const code = generateTotp(enrolled.totp.secret);
  secretsTracker.push(code);

  const { data: verified, error: verifyErr } = await client.auth.mfa.challengeAndVerify({
    factorId: enrolled.id,
    code,
  });
  assert.equal(verifyErr, null, `auth.mfa.challengeAndVerify failed: ${verifyErr?.message ?? ''}`);
  assert.ok(verified?.access_token, 'Expected verified AAL2 access token');
  secretsTracker.push(verified.access_token);
  if (verified.refresh_token) secretsTracker.push(verified.refresh_token);

  const { data: aalData, error: aalErr } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
  assert.equal(aalErr, null);
  assert.equal(aalData?.currentLevel, 'aal2', 'Expected AAL2 after TOTP verification');

  return {
    factorId: enrolled.id,
    accessToken: verified.access_token,
  };
}

async function expectRpcError(promise, expectedCode, contextLabel) {
  const { data, error } = await promise;
  assert.equal(data, null, `${contextLabel}: expected RPC rejection, got data`);
  assert.ok(error, `${contextLabel}: expected RPC error`);
  if (expectedCode) {
    assert.equal(
      error.code,
      expectedCode,
      `${contextLabel}: expected SQLSTATE ${expectedCode}, got ${error.code} (${error.message})`,
    );
  }
  return error;
}

async function expectRpcSuccess(promise, contextLabel) {
  const { data, error } = await promise;
  assert.equal(error, null, `${contextLabel}: unexpected RPC error (${error?.code ?? ''} ${error?.message ?? ''})`);
  return data;
}

async function callResetEdgeFunction({ supabaseUrl, anonKey, origin, accessToken, authorizationId }) {
  const endpoint = `${supabaseUrl}/functions/v1/mfa-recovery-reset`;
  const headers = {
    apikey: anonKey,
    'Content-Type': 'application/json',
  };
  if (origin !== undefined) {
    headers.Origin = origin;
  }
  if (accessToken !== undefined) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ authorization_id: authorizationId }),
  });

  let body = null;
  const raw = await response.text();
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = { rawTextLength: raw.length };
  }
  return { status: response.status, headers: response.headers, body };
}

function logStep(step, details, secretsTracker = []) {
  const safeDetails = sanitizeForLog(details, secretsTracker);
  assertNoSecretLeakage(safeDetails, secretsTracker);
  console.log(`[PASS] ${step}: ${safeDetails}`);
}

export async function runSelfTest() {
  // RFC 6238 Appendix B SHA-1 test vector ("12345678901234567890")
  const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(generateTotp(rfcSecret, { timestampMs: 59_000, digits: 8 }), '94287082');
  assert.equal(generateTotp(rfcSecret, { timestampMs: 59_000, digits: 6 }), '287082');
  assert.equal(generateTotp(rfcSecret, { timestampMs: 1_111_111_109_000, digits: 8 }), '07081804');
  assert.equal(generateTotp(rfcSecret, { timestampMs: 1_111_111_109_000, digits: 6 }), '081804');

  // Isolation guards fail-closed against DEV/PROD and insecure origins
  assert.deepEqual(
    validateLocalIsolation({
      supabaseUrl: 'http://127.0.0.1:54321',
      appOrigin: 'https://ci-disposable.invalid',
      dbUrl: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
    }),
    { supabaseOrigin: 'http://127.0.0.1:54321', appOrigin: 'https://ci-disposable.invalid' },
  );
  assert.throws(() => validateLocalIsolation({
    supabaseUrl: 'https://szqkdekwhzxsoxorgvaz.supabase.co',
    appOrigin: 'https://ci-disposable.invalid',
  }));
  assert.throws(() => validateLocalIsolation({
    supabaseUrl: 'http://127.0.0.1:54321',
    appOrigin: 'http://ci-disposable.invalid',
  }));
  assert.throws(() => validateLocalIsolation({
    supabaseUrl: 'http://127.0.0.1:54321',
    appOrigin: 'https://app.corsystronco.com.br',
  }));
  assert.throws(() => validateLocalIsolation({
    supabaseUrl: 'http://127.0.0.1:54321',
    appOrigin: 'https://ci-disposable.invalid',
    dbUrl: 'postgresql://postgres:pass@db.example.com:5432/postgres',
  }));

  // SQL and log sanitization guards
  assertZeroAuthDmlSql('SELECT count(*) FROM auth.sessions');
  assert.throws(() => assertZeroAuthDmlSql('DELETE FROM auth.sessions WHERE id = $1'));
  assert.throws(() => assertZeroAuthDmlSql("update auth.users set raw_user_meta_data = '{}'"));
  assertReadOnlySelectSql('SELECT id, action FROM public.saas_master_audit_logs');
  assert.throws(() => assertReadOnlySelectSql('UPDATE public.mfa_enrollment_authorizations SET status = $1'));

  const scrubbed = sanitizeForLog('Bearer eyJaaaaaaaa.bbbbbbbb.cccccccc secret=TOPSECRET123 otpauth://totp/x', ['TOPSECRET123']);
  assertNoSecretLeakage(scrubbed, ['TOPSECRET123']);
  assert.throws(() => assertNoSecretLeakage('secret=unredacted123'));

  // Serialized JSON credential/secret detection and redaction (P02)
  const rawJsonSecret = JSON.stringify({
    secret: 'RAW_TOTP_SECRET_1234',
    totp_secret: 'JBSWY3DPEHPK3PXP',
    access_token: 'tok_live_abcdef',
    otp: 654321,
    nested: { password: 'EphemPass!99' },
  });
  assert.throws(() => assertNoSecretLeakage(rawJsonSecret));
  const scrubbedJson = sanitizeForLog(rawJsonSecret);
  assertNoSecretLeakage(scrubbedJson);

  // Global exception handler sanitization using shared secretsTracker (P02)
  const tracker = [];
  trackSecret(tracker, 'ephemeral-pass-xyz987');
  const errWithSecret = new Error('Assertion failed for ephemeral-pass-xyz987');
  errWithSecret.actual = { totp_secret: 'JBSWY3DPEHPK3PXP', token: 'tok_abc_999' };
  const safeErr = formatSanitizedError(errWithSecret, tracker);
  assertNoSecretLeakage(safeErr, tracker);

  // Audit SQL includes created_at inside json_agg subquery (P01)
  assertReadOnlySelectSql(AUDIT_TRAIL_SELECT_SQL);
  assert.match(AUDIT_TRAIL_SELECT_SQL, /select\s+action,\s*resource_type,\s*resource_id,\s*metadata,\s*created_at\s+from\s+public\.saas_master_audit_logs/i);

  console.log('SELF_TEST_PASS: RFC6238 TOTP, fail-closed DEV/PROD guards, zero-auth-DML guard, P01 SQL, and JSON/error sanitization verified.');
}

async function runLiveResidualTrial(secretsTracker = []) {
  const createClient = loadCreateClient();

  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const appOrigin = process.env.MFA_RECOVERY_APP_ORIGIN;
  const dbUrl = process.env.SUPABASE_DB_URL;

  trackSecret(secretsTracker, anonKey);
  trackSecret(secretsTracker, serviceKey);
  trackSecret(secretsTracker, dbUrl);

  const { supabaseOrigin, appOrigin: validatedOrigin } = validateLocalIsolation({
    supabaseUrl,
    appOrigin,
    dbUrl,
  });
  assert.ok(anonKey && anonKey.length > 20, 'SUPABASE_ANON_KEY is required');
  assert.ok(serviceKey && serviceKey.length > 20, 'SUPABASE_SERVICE_ROLE_KEY is required');

  const db = createLocalDbRunner(dbUrl);

  // 1. Confirm disposable DB starts cleanly empty (zero pre-existing auth/staff records)
  const initialUserCount = Number(db.queryReadOnly('select count(*)::int from auth.users;'));
  const initialStaffCount = Number(db.queryReadOnly('select count(*)::int from public.platform_staff;'));
  assert.equal(initialUserCount, 0, `Expected empty auth.users before seeding, got ${initialUserCount}`);
  assert.equal(initialStaffCount, 0, `Expected empty public.platform_staff before seeding, got ${initialStaffCount}`);
  logStep('1.isolation', { initialUserCount, initialStaffCount, origin: validatedOrigin }, secretsTracker);

  const serviceClient = makeClient(createClient, supabaseOrigin, serviceKey);

  // 2. Bootstrap 3 ephemeral identities via GoTrue Admin API + real TOTP/AAL2
  const m1User = await createEphemeralUser(serviceClient, 'master1', secretsTracker);
  const m2User = await createEphemeralUser(serviceClient, 'master2', secretsTracker);
  const s1User = await createEphemeralUser(serviceClient, 'support1', secretsTracker);

  const m1Sign = await signInPasswordOnly(createClient, supabaseOrigin, anonKey, m1User, secretsTracker);
  const m1Mfa = await enrollAndVerifyTotp(m1Sign.client, 'CI Master 1 TOTP', secretsTracker);

  const m2Sign = await signInPasswordOnly(createClient, supabaseOrigin, anonKey, m2User, secretsTracker);
  const m2Mfa = await enrollAndVerifyTotp(m2Sign.client, 'CI Master 2 TOTP', secretsTracker);

  const s1SignOld = await signInPasswordOnly(createClient, supabaseOrigin, anonKey, s1User, secretsTracker);
  const s1MfaOld = await enrollAndVerifyTotp(s1SignOld.client, 'CI Support 1 Old TOTP', secretsTracker);

  // Seed ONLY public.platform_staff (zero direct writes to auth.*) bound to real GoTrue factors
  db.seedInitialPlatformStaffRows([
    { userId: m1User.id, role: 'MASTER', factorId: m1Mfa.factorId },
    { userId: m2User.id, role: 'MASTER', factorId: m2Mfa.factorId },
    { userId: s1User.id, role: 'SUPPORT', factorId: s1MfaOld.factorId },
  ]);

  await expectRpcSuccess(m1Sign.client.rpc('read_master_operational_security_overview'), 'm1 baseline MASTER AAL2 check');
  await expectRpcSuccess(m2Sign.client.rpc('read_master_operational_security_overview'), 'm2 baseline MASTER AAL2 check');
  const initialStaffList = await expectRpcSuccess(
    s1SignOld.client.rpc('list_platform_support_staff'),
    's1 baseline SUPPORT AAL2 check',
  );
  assert.ok(Array.isArray(initialStaffList) && initialStaffList.some((row) => row.user_id === s1User.id));

  logStep('2.bootstrap_ephemeral_aal2', {
    m1Id: m1User.id,
    m2Id: m2User.id,
    s1Id: s1User.id,
    oldFactorId: s1MfaOld.factorId,
  }, secretsTracker);

  // 3. Dual approval (ADR-0057) with ephemeral MASTER AAL2 accounts & negatives
  const recPrimary = await expectRpcSuccess(
    m1Sign.client.rpc('register_privileged_recovery_decision_idempotent', {
      p_organization_id: null,
      p_target_user_id: s1User.id,
      p_account_tier: 'platform_support',
      p_recovery_kind: 'mfa_reset_review',
      p_decision: 'pending_dual_evidence',
      p_evidence_primary_type: 'identity_document_check',
      p_evidence_primary_ref: 'DOC-CI-MFA-PRIM-01',
      p_evidence_secondary_type: null,
      p_evidence_secondary_ref: null,
      p_verified_by_secondary: null,
      p_notes: 'Perda de dispositivo autenticador verificada para operador de suporte',
      p_idempotency_key: `ci-req-${randomUUID()}`,
      p_operational_purpose: 'production_recovery',
    }),
    'register primary recovery decision',
  );
  const recoveryId = recPrimary.recovery_id;
  assert.ok(recoveryId, 'Expected recovery_id');
  assert.equal(recPrimary.dual_approval_verified, false);

  // Negative: unilateral approval/authorization blocked
  await expectRpcError(
    m1Sign.client.rpc('authorize_mfa_enrollment_idempotent', {
      p_target_user_id: s1User.id,
      p_flow_kind: 'authorized_recovery',
      p_recovery_request_id: recoveryId,
      p_expires_hours: 1,
      p_notes: 'Tentativa unilateral antes de dupla aprovacao',
      p_idempotency_key: `ci-unilat-${randomUUID()}`,
    }),
    '42501',
    'unilateral authorize_mfa_enrollment before dual approval',
  );
  await expectRpcError(
    m1Sign.client.rpc('review_privileged_recovery_request_idempotent', {
      p_recovery_id: recoveryId,
      p_decision: 'approved_awaiting_owner_mfa',
      p_expected_primary_evidence_type: 'identity_document_check',
      p_expected_primary_evidence_ref: 'DOC-CI-MFA-PRIM-01',
      p_evidence_secondary_type: 'controller_attestation',
      p_evidence_secondary_ref: 'DOC-CI-MFA-SEC-SELF',
      p_notes: 'Mesmo operador nao pode aprovar segunda etapa',
      p_idempotency_key: `ci-self-rev-${randomUUID()}`,
    }),
    '42501',
    'same operator secondary review',
  );

  // Real AAL1 JWT for m2 (password login without MFA verify)
  const m2Aal1 = await signInPasswordOnly(createClient, supabaseOrigin, anonKey, m2User, secretsTracker);
  await expectRpcError(
    m2Aal1.client.rpc('review_privileged_recovery_request_idempotent', {
      p_recovery_id: recoveryId,
      p_decision: 'approved_awaiting_owner_mfa',
      p_expected_primary_evidence_type: 'identity_document_check',
      p_expected_primary_evidence_ref: 'DOC-CI-MFA-PRIM-01',
      p_evidence_secondary_type: 'controller_attestation',
      p_evidence_secondary_ref: 'DOC-CI-MFA-SEC-AAL1',
      p_notes: 'Sessao AAL1 deve ser negada na segunda aprovacao',
      p_idempotency_key: `ci-aal1-rev-${randomUUID()}`,
    }),
    '42501',
    'AAL1 MASTER secondary review',
  );
  await expectRpcError(
    s1SignOld.client.rpc('review_privileged_recovery_request_idempotent', {
      p_recovery_id: recoveryId,
      p_decision: 'approved_awaiting_owner_mfa',
      p_expected_primary_evidence_type: 'identity_document_check',
      p_expected_primary_evidence_ref: 'DOC-CI-MFA-PRIM-01',
      p_evidence_secondary_type: 'controller_attestation',
      p_evidence_secondary_ref: 'DOC-CI-MFA-SEC-SUP',
      p_notes: 'Operador SUPPORT nao pode aprovar recuperacao',
      p_idempotency_key: `ci-sup-rev-${randomUUID()}`,
    }),
    '42501',
    'SUPPORT secondary review',
  );

  const recSecondary = await expectRpcSuccess(
    m2Sign.client.rpc('review_privileged_recovery_request_idempotent', {
      p_recovery_id: recoveryId,
      p_decision: 'approved_awaiting_owner_mfa',
      p_expected_primary_evidence_type: 'identity_document_check',
      p_expected_primary_evidence_ref: 'DOC-CI-MFA-PRIM-01',
      p_evidence_secondary_type: 'controller_attestation',
      p_evidence_secondary_ref: 'DOC-CI-MFA-SEC-01',
      p_notes: 'Segunda aprovacao independente por MASTER em AAL2',
      p_idempotency_key: `ci-rev-${randomUUID()}`,
    }),
    'secondary MASTER AAL2 approval',
  );
  assert.equal(recSecondary.status, 'approved_awaiting_owner_mfa');
  assert.equal(recSecondary.dual_approval_verified, true);
  assert.equal(recSecondary.secondary_auth_aal, 'aal2');
  logStep('3.dual_approval', { recoveryId, dualApproved: true }, secretsTracker);

  // 4. TTL boundary enforcement + recovery authorization + replay checks
  await expectRpcError(
    m1Sign.client.rpc('authorize_mfa_enrollment_idempotent', {
      p_target_user_id: s1User.id,
      p_flow_kind: 'authorized_recovery',
      p_recovery_request_id: recoveryId,
      p_expires_hours: 0,
      p_notes: 'Prazo abaixo do minimo deve falhar',
      p_idempotency_key: `ci-ttl0-${randomUUID()}`,
    }),
    '22023',
    'TTL 0 hours rejection',
  );
  await expectRpcError(
    m1Sign.client.rpc('authorize_mfa_enrollment_idempotent', {
      p_target_user_id: s1User.id,
      p_flow_kind: 'authorized_recovery',
      p_recovery_request_id: recoveryId,
      p_expires_hours: 169,
      p_notes: 'Prazo acima de 168h deve falhar',
      p_idempotency_key: `ci-ttl169-${randomUUID()}`,
    }),
    '22023',
    'TTL 169 hours rejection',
  );
  await expectRpcError(
    s1SignOld.client.rpc('authorize_mfa_enrollment_idempotent', {
      p_target_user_id: s1User.id,
      p_flow_kind: 'authorized_recovery',
      p_recovery_request_id: recoveryId,
      p_expires_hours: 1,
      p_notes: 'Auto-autorizacao deve ser negada',
      p_idempotency_key: `ci-selfauth-${randomUUID()}`,
    }),
    '42501',
    'self-authorization denial',
  );

  const authIdemKey = `ci-auth-${randomUUID()}`;
  const authPayload = {
    p_target_user_id: s1User.id,
    p_flow_kind: 'authorized_recovery',
    p_recovery_request_id: recoveryId,
    p_expires_hours: 1,
    p_notes: 'Autorizacao de recadastramento MFA valida por 1 hora',
    p_idempotency_key: authIdemKey,
  };
  const authRes = await expectRpcSuccess(
    m1Sign.client.rpc('authorize_mfa_enrollment_idempotent', authPayload),
    'authorize_mfa_enrollment_idempotent',
  );
  const authId = authRes.authorization_id;
  assert.ok(authId, 'Expected authorization_id');
  assert.equal(authRes.status, 'authorized');
  assert.equal(authRes.old_factors_reset_status, 'pending_admin_reset');
  assert.equal(authRes.expected_old_factor_count, 1);

  const authTtlMs = Date.parse(authRes.expires_at) - Date.parse(authRes.authorized_at);
  assert.ok(Math.abs(authTtlMs - 3_600_000) <= 2_000, `Expected 1h server TTL (~3600000ms), got ${authTtlMs}`);

  // Replay authorization: same key is idempotent; new key on same recovery_request_id fails PT409
  const authReplay = await expectRpcSuccess(
    m1Sign.client.rpc('authorize_mfa_enrollment_idempotent', authPayload),
    'idempotent replay authorize_mfa_enrollment_idempotent',
  );
  assert.equal(authReplay.authorization_id, authId);
  await expectRpcError(
    m1Sign.client.rpc('authorize_mfa_enrollment_idempotent', {
      ...authPayload,
      p_idempotency_key: `ci-auth-dup-${randomUUID()}`,
    }),
    'PT409',
    'duplicate authorization replay with new idempotency key',
  );
  logStep('4.authorization_and_ttl', { authId, authTtlMs, expectedOldFactorCount: authRes.expected_old_factor_count }, secretsTracker);

  // 5. Old session immediately blocked during recovery_pending_reenroll
  await expectRpcError(
    s1SignOld.client.rpc('list_platform_support_staff'),
    '42501',
    'old s1 AAL2 session blocked during recovery_pending_reenroll',
  );
  const s1PendingStatus = await expectRpcSuccess(
    s1SignOld.client.rpc('read_my_mfa_enrollment_status'),
    's1 read_my_mfa_enrollment_status while pending reset',
  );
  assert.equal(s1PendingStatus.staff_mfa_status, 'recovery_pending_reenroll');
  assert.equal(s1PendingStatus.enrollment_authorized, true);
  assert.equal(s1PendingStatus.old_factors_reset_required, true);
  assert.equal(s1PendingStatus.old_factors_reset_status, 'pending_admin_reset');
  logStep('5.old_session_blocked', { staffMfaStatus: s1PendingStatus.staff_mfa_status }, secretsTracker);

  // 6. Enroll Sentinel factor strictly AFTER authorization so it is provably outside expected_old_factor_ids
  await sleep(1200);
  const { data: sentinelEnrolled, error: sentinelErr } = await s1SignOld.client.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName: 'Sentinel-Post-Authorization-Out-Of-Scope',
  });
  assert.equal(sentinelErr, null, `Sentinel enroll failed: ${sentinelErr?.message ?? ''}`);
  assert.ok(sentinelEnrolled?.id, 'Expected sentinel factor id');
  if (sentinelEnrolled?.totp?.secret) secretsTracker.push(sentinelEnrolled.totp.secret);
  const sentinelFactorId = sentinelEnrolled.id;

  const { data: preResetFactors, error: preListErr } = await serviceClient.auth.admin.mfa.listFactors({
    userId: s1User.id,
  });
  assert.equal(preListErr, null);
  const preFactorIds = (preResetFactors?.factors ?? []).map((f) => f.id);
  assert.ok(preFactorIds.includes(s1MfaOld.factorId), 'Old verified factor must exist pre-reset');
  assert.ok(preFactorIds.includes(sentinelFactorId), 'Sentinel factor must exist pre-reset');

  const expectedSnapshotJson = db.queryReadOnly(
    `select coalesce(to_json(expected_old_factor_ids)::text, '[]') from public.mfa_enrollment_authorizations where id = '${authId}';`,
  );
  const expectedSnapshot = JSON.parse(expectedSnapshotJson);
  assert.deepEqual(expectedSnapshot, [s1MfaOld.factorId]);
  assert.equal(expectedSnapshot.includes(sentinelFactorId), false, 'Sentinel factor MUST be outside expected_old_factor_ids snapshot');
  logStep('6.sentinel_out_of_scope', { sentinelFactorId, preFactorCount: preFactorIds.length }, secretsTracker);

  // 7. Signed HTTP, JWT & CORS negatives against live Edge Function mfa-recovery-reset
  const forbiddenPreflight = await fetch(`${supabaseOrigin}/functions/v1/mfa-recovery-reset`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://forbidden.invalid' },
  });
  assert.equal(forbiddenPreflight.status, 403, `Expected 403 on forbidden CORS OPTIONS, got ${forbiddenPreflight.status}`);
  const forbiddenPreflightBody = await forbiddenPreflight.json();
  assert.equal(forbiddenPreflightBody.outcome, 'forbidden_origin');

  const forbiddenPost = await callResetEdgeFunction({
    supabaseUrl: supabaseOrigin,
    anonKey,
    origin: 'https://forbidden.invalid',
    accessToken: m2Mfa.accessToken,
    authorizationId: authId,
  });
  assert.equal(forbiddenPost.status, 403);
  assert.equal(forbiddenPost.body?.outcome, 'forbidden_origin');

  const unauthPost = await callResetEdgeFunction({
    supabaseUrl: supabaseOrigin,
    anonKey,
    origin: validatedOrigin,
    accessToken: undefined,
    authorizationId: authId,
  });
  assert.equal(unauthPost.status, 401, `Expected 401 on missing Authorization header, got ${unauthPost.status}`);

  const aal1Post = await callResetEdgeFunction({
    supabaseUrl: supabaseOrigin,
    anonKey,
    origin: validatedOrigin,
    accessToken: m2Aal1.accessToken,
    authorizationId: authId,
  });
  assert.equal(aal1Post.status, 403, `Expected 403 on AAL1 JWT, got ${aal1Post.status}`);

  const supportSelfPost = await callResetEdgeFunction({
    supabaseUrl: supabaseOrigin,
    anonKey,
    origin: validatedOrigin,
    accessToken: s1MfaOld.accessToken,
    authorizationId: authId,
  });
  assert.equal(supportSelfPost.status, 403, `Expected 403 on SUPPORT/self JWT, got ${supportSelfPost.status}`);

  // Cleanly end temporary negative-test AAL1 session for m2
  await m2Aal1.client.auth.signOut({ scope: 'local' });
  logStep('7.edge_negative_http_cors_jwt', {
    forbiddenOptionsStatus: forbiddenPreflight.status,
    forbiddenPostStatus: forbiddenPost.status,
    unauthStatus: unauthPost.status,
    aal1Status: aal1Post.status,
    supportSelfStatus: supportSelfPost.status,
  }, secretsTracker);

  // 8. Real Auth Admin reset + Sentinel preservation + Real session observation & reconciliation
  const resetResp = await callResetEdgeFunction({
    supabaseUrl: supabaseOrigin,
    anonKey,
    origin: validatedOrigin,
    accessToken: m2Mfa.accessToken,
    authorizationId: authId,
  });

  const { data: postResetFactors, error: postListErr } = await serviceClient.auth.admin.mfa.listFactors({
    userId: s1User.id,
  });
  assert.equal(postListErr, null);
  const postFactorIds = (postResetFactors?.factors ?? []).map((f) => f.id);
  assert.equal(postFactorIds.includes(s1MfaOld.factorId), false, 'Old verified factor MUST be deleted via Auth Admin API');
  assert.equal(postFactorIds.includes(sentinelFactorId), true, 'Sentinel out-of-scope factor MUST remain preserved');
  assert.equal(resetResp.body?.preserved_out_of_scope_count, 1, 'Expected preserved_out_of_scope_count === 1');
  assert.equal(resetResp.body?.deleted_factor_count, 1, 'Expected deleted_factor_count === 1');
  assert.equal(resetResp.body?.remaining_verified_old_factors, 0, 'Expected remaining_verified_old_factors === 0');

  const activeAal2SessionsAfterDelete = Number(db.queryReadOnly(
    `select count(*)::int from auth.sessions where user_id = '${s1User.id}' and aal::text = 'aal2' and (not_after is null or not_after > now());`,
  ));

  let reconciledAfterSignOut = false;
  let observedSessionsRevokedByDeleteFactor = false;

  if (resetResp.status === 502) {
    observedSessionsRevokedByDeleteFactor = false;
    assert.ok(activeAal2SessionsAfterDelete >= 1, '502 failed_retryable must match observed active AAL2 session in auth.sessions');
    assert.equal(resetResp.body?.outcome, 'reset_incomplete_retryable');
    assert.equal(resetResp.body?.old_factors_reset_status, 'failed_retryable');
    assert.equal(resetResp.body?.sessions_revocation_verified, false);

    // End the old AAL2 session legitimately via GoTrue signOut (zero direct DML on auth.*)
    const { error: signOutErr } = await s1SignOld.client.auth.signOut({ scope: 'global' });
    assert.equal(signOutErr, null, `s1 old signOut failed: ${signOutErr?.message ?? ''}`);

    const sessionsAfterSignOut = Number(db.queryReadOnly(
      `select count(*)::int from auth.sessions where user_id = '${s1User.id}' and aal::text = 'aal2' and (not_after is null or not_after > now());`,
    ));
    assert.equal(sessionsAfterSignOut, 0, `Expected 0 active AAL2 sessions after global signOut, got ${sessionsAfterSignOut}`);

    // Reconcile BEFORE creating new AAL2 session on target user
    const recResult = await expectRpcSuccess(
      m1Sign.client.rpc('reconcile_mfa_recovery_factor_reset_idempotent', {
        p_authorization_id: authId,
        p_notes: 'Reconciliacao apos encerramento real da sessao AAL2 antiga do operador',
        p_idempotency_key: `ci-reconcile-${randomUUID()}`,
      }),
      'reconcile_mfa_recovery_factor_reset_idempotent after GoTrue signOut',
    );
    assert.equal(recResult.old_factors_reset_status, 'completed');
    assert.equal(recResult.outcome, 'reconciled_completed');
    assert.equal(recResult.remaining_verified_old_factors, 0);
    assert.equal(recResult.remaining_active_aal2_sessions, 0);
    assert.equal(recResult.sessions_revocation_verified, true);
    reconciledAfterSignOut = true;
  } else if (resetResp.status === 200) {
    observedSessionsRevokedByDeleteFactor = true;
    assert.equal(activeAal2SessionsAfterDelete, 0, '200 reset_completed must match 0 active AAL2 sessions in auth.sessions');
    assert.equal(resetResp.body?.outcome, 'reset_completed');
    assert.equal(resetResp.body?.old_factors_reset_status, 'completed');
    assert.equal(resetResp.body?.sessions_revocation_verified, true);

    await s1SignOld.client.auth.signOut({ scope: 'global' });
    await expectRpcError(
      m1Sign.client.rpc('reconcile_mfa_recovery_factor_reset_idempotent', {
        p_authorization_id: authId,
        p_notes: 'Reconciliacao desnecessaria apos reset ja concluido',
        p_idempotency_key: `ci-reconcile-noop-${randomUUID()}`,
      }),
      'PT409',
      'reconcile when reset already completed',
    );
  } else {
    assert.fail(`Unexpected mfa-recovery-reset HTTP status ${resetResp.status}: ${sanitizeForLog(resetResp.body, secretsTracker)}`);
  }

  logStep('8.reset_sentinel_and_reconciliation', {
    resetHttpStatus: resetResp.status,
    observedSessionsRevokedByDeleteFactor,
    reconciledAfterSignOut,
    preservedSentinelId: sentinelFactorId,
    deletedOldFactorId: s1MfaOld.factorId,
  }, secretsTracker);

  // 9. New TOTP / AAL2 enrollment, completion, restored access, replay protections, sanitized audit
  const s1SignNew = await signInPasswordOnly(createClient, supabaseOrigin, anonKey, s1User, secretsTracker);
  await expectRpcError(
    s1SignNew.client.rpc('list_platform_support_staff'),
    '42501',
    'new s1 AAL1 session denied prior to new TOTP/AAL2 completion',
  );

  const authTag = authId.slice(0, 8).toLowerCase();
  const s1MfaNew = await enrollAndVerifyTotp(
    s1SignNew.client,
    `Corsys Tronco Digital (Recuperacao) [auth:${authTag}]`,
    secretsTracker,
  );
  assert.notEqual(s1MfaNew.factorId, s1MfaOld.factorId);
  assert.notEqual(s1MfaNew.factorId, sentinelFactorId);

  const completeKey = `ci-done-${randomUUID()}`;
  const completed = await expectRpcSuccess(
    s1SignNew.client.rpc('complete_my_mfa_enrollment_idempotent', {
      p_authorization_id: authId,
      p_factor_id: s1MfaNew.factorId,
      p_idempotency_key: completeKey,
    }),
    'complete_my_mfa_enrollment_idempotent',
  );
  assert.equal(completed.status, 'completed');
  assert.equal(completed.authorization_id, authId);
  assert.equal(completed.completed_factor_id, s1MfaNew.factorId);
  assert.equal(completed.completed_auth_aal, 'aal2');
  assert.equal(completed.staff_mfa_status, 'enrolled');

  // Replay protections post-completion
  const completedReplay = await expectRpcSuccess(
    s1SignNew.client.rpc('complete_my_mfa_enrollment_idempotent', {
      p_authorization_id: authId,
      p_factor_id: s1MfaNew.factorId,
      p_idempotency_key: completeKey,
    }),
    'idempotent replay complete_my_mfa_enrollment_idempotent',
  );
  assert.deepEqual(completedReplay, completed);

  await expectRpcError(
    s1SignNew.client.rpc('complete_my_mfa_enrollment_idempotent', {
      p_authorization_id: authId,
      p_factor_id: s1MfaNew.factorId,
      p_idempotency_key: `ci-done-newkey-${randomUUID()}`,
    }),
    'PT409',
    'completed authorization replay with new idempotency key',
  );

  const postCompleteResetAttempt = await callResetEdgeFunction({
    supabaseUrl: supabaseOrigin,
    anonKey,
    origin: validatedOrigin,
    accessToken: m2Mfa.accessToken,
    authorizationId: authId,
  });
  assert.ok(
    postCompleteResetAttempt.status === 403 || postCompleteResetAttempt.status === 409,
    `Expected 403/409 re-invoking reset after completion, got ${postCompleteResetAttempt.status}`,
  );

  // Restored privileged access ONLY under newly bound AAL2 session
  const finalStatus = await expectRpcSuccess(
    s1SignNew.client.rpc('read_my_mfa_enrollment_status'),
    'final read_my_mfa_enrollment_status',
  );
  assert.equal(finalStatus.staff_mfa_status, 'enrolled');
  assert.equal(finalStatus.session_factor_bound, true);
  assert.equal(finalStatus.enrollment_authorized, false);

  const restoredDirectory = await expectRpcSuccess(
    s1SignNew.client.rpc('list_platform_support_staff'),
    'restored SUPPORT access under new bound AAL2 session',
  );
  assert.ok(Array.isArray(restoredDirectory) && restoredDirectory.some((row) => row.user_id === s1User.id));

  // Verify sanitized audit trail in saas_master_audit_logs (read-only)
  const auditJson = db.queryReadOnly(AUDIT_TRAIL_SELECT_SQL);
  const auditRows = JSON.parse(auditJson);
  assertNoSecretLeakage(auditRows, secretsTracker);

  const actions = new Set(auditRows.map((row) => row.action));
  for (const expectedAction of [
    'access.recovery_decision_recorded',
    'access.recovery_secondary_decision_recorded',
    'access.mfa_enrollment_authorized',
    'access.mfa_recovery_old_factors_reset',
    'access.mfa_enrollment_completed',
  ]) {
    assert.ok(actions.has(expectedAction), `Missing expected audit action: ${expectedAction}`);
  }
  if (reconciledAfterSignOut) {
    assert.ok(actions.has('access.mfa_recovery_reset_reconciled'), 'Missing access.mfa_recovery_reset_reconciled audit log');
  }

  logStep('9.completion_replay_and_sanitized_audit', {
    newFactorId: s1MfaNew.factorId,
    completedSessionId: completed.completed_session_id,
    auditEventCount: auditRows.length,
    ttlBoundaryVerified: '0h/169h->22023, 1h_persisted; natural_1h_wall_clock_expiry_exceeds_15m_ci_budget_and_is_covered_by_T19',
  }, secretsTracker);

  console.log('RESIDUAL_MFA_TRIAL_PASS: GoTrue real AAL2 + Edge mfa-recovery-reset + sentinel preservation + session reconciliation + new TOTP restoration + sanitized audit verified.');
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isEntrypoint) {
  const selfTest = process.argv.includes('--self-test');
  const sharedSecretsTracker = [];
  trackSecret(sharedSecretsTracker, process.env.SUPABASE_ANON_KEY);
  trackSecret(sharedSecretsTracker, process.env.SUPABASE_SERVICE_ROLE_KEY);
  trackSecret(sharedSecretsTracker, process.env.SUPABASE_DB_URL);

  const runner = selfTest ? runSelfTest() : runLiveResidualTrial(sharedSecretsTracker);
  runner.catch((err) => {
    const safeMsg = formatSanitizedError(err, sharedSecretsTracker);
    console.error(`[FAIL] ${safeMsg}`);
    process.exitCode = 1;
  });
}
