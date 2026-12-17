import test from 'node:test';
import assert from 'node:assert/strict';
import { withMfaRecoveryCors } from './cors.mjs';
import { resetRecoveryFactors } from './handler.mjs';

const AUTH_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';
const TARGET_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_TARGET_ID = '77777777-7777-4777-8777-777777777777';
const CLAIM_ID = '66666666-6666-4666-8666-666666666666';
const FACTOR_OLD_1 = '44444444-4444-4444-8444-444444444444';
const FACTOR_OLD_2 = '55555555-5555-4555-8555-555555555555';
const FACTOR_OUT_OF_SCOPE = '88888888-8888-4888-8888-888888888888';

function makeRequest({
  method = 'POST',
  token = 'Bearer master-aal2-jwt',
  body = JSON.stringify({ authorization_id: AUTH_ID }),
  origin = 'https://dev.corsystronco.com.br',
} = {}) {
  const headers = new Headers();
  if (token) headers.set('Authorization', token);
  if (origin) headers.set('Origin', origin);
  headers.set('Content-Type', 'application/json');
  return new Request('https://example.supabase.co/functions/v1/mfa-recovery-reset', {
    method,
    headers,
    body: method === 'POST' ? body : undefined,
  });
}

function makeClaim(overrides = {}) {
  return {
    claim_id: CLAIM_ID,
    authorization_id: AUTH_ID,
    target_user_id: TARGET_ID,
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    expected_old_factor_ids: [FACTOR_OLD_1, FACTOR_OLD_2],
    ...overrides,
  };
}

test('CORS wrapper enforces exact configured origin and security headers', async () => {
  const wrapped = withMfaRecoveryCors(
    async () => Response.json({ outcome: 'ok' }, { status: 200 }),
    'https://dev.corsystronco.com.br',
  );

  const foreign = await wrapped(makeRequest({ origin: 'https://evil.example.com' }));
  assert.equal(foreign.status, 403);
  assert.deepEqual(await foreign.json(), { outcome: 'forbidden_origin' });
  assert.equal(foreign.headers.get('cache-control'), 'no-store');
  assert.equal(foreign.headers.get('x-content-type-options'), 'nosniff');

  const preflight = await wrapped(makeRequest({ method: 'OPTIONS' }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://dev.corsystronco.com.br');
  assert.equal(preflight.headers.get('vary'), 'Origin');

  const allowed = await wrapped(makeRequest());
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://dev.corsystronco.com.br');
  assert.equal(allowed.headers.get('cache-control'), 'no-store');
});

test('rejects invalid method, missing bearer, malformed body, forbidden caller, and self-reset', async () => {
  const noopDeps = {
    authorize: async () => null,
    claim: async () => null,
    revalidate: async () => true,
    listUserFactors: async () => [],
    deleteUserFactor: async () => true,
    finish: async () => null,
  };

  assert.equal((await resetRecoveryFactors(makeRequest({ method: 'GET' }), noopDeps)).status, 405);
  assert.equal((await resetRecoveryFactors(makeRequest({ token: '' }), noopDeps)).status, 401);
  assert.equal((await resetRecoveryFactors(makeRequest({ body: '{"authorization_id":"not-uuid"}' }), noopDeps)).status, 400);
  assert.equal((await resetRecoveryFactors(makeRequest(), noopDeps)).status, 403);

  const selfReset = await resetRecoveryFactors(makeRequest(), {
    ...noopDeps,
    authorize: async () => ({
      actor_user_id: TARGET_ID,
      target_user_id: TARGET_ID,
    }),
  });
  assert.equal(selfReset.status, 403);
  assert.deepEqual(await selfReset.json(), { outcome: 'self_reset_forbidden' });
});

test('deletes only expected_old_factor_ids via Auth Admin API and completes when DB verifies zero factors and sessions', async () => {
  const deleted = [];
  let finishArgs = null;
  let revalidateCalls = 0;

  const response = await resetRecoveryFactors(makeRequest(), {
    authorize: async (token, authorizationId) => {
      assert.equal(token, 'Bearer master-aal2-jwt');
      assert.equal(authorizationId, AUTH_ID);
      return { authorization_id: AUTH_ID, actor_user_id: ACTOR_ID, target_user_id: TARGET_ID };
    },
    claim: async (authorizationId, actorUserId) => {
      assert.equal(authorizationId, AUTH_ID);
      assert.equal(actorUserId, ACTOR_ID);
      return makeClaim();
    },
    revalidate: async (authorizationId, actorUserId, claimId) => {
      assert.equal(authorizationId, AUTH_ID);
      assert.equal(actorUserId, ACTOR_ID);
      assert.equal(claimId, CLAIM_ID);
      revalidateCalls += 1;
      return true;
    },
    listUserFactors: async (userId) => {
      assert.equal(userId, TARGET_ID);
      return [
        { id: FACTOR_OLD_1, factor_type: 'totp', status: 'verified' },
        { id: FACTOR_OLD_2, factor_type: 'totp', status: 'unverified' },
      ];
    },
    deleteUserFactor: async (factorId, userId) => {
      assert.equal(userId, TARGET_ID);
      deleted.push(factorId);
      return true;
    },
    finish: async (authorizationId, actorUserId, deletedIds, adminApiOk, claimId) => {
      finishArgs = { authorizationId, actorUserId, deletedIds, adminApiOk, claimId };
      return {
        authorization_id: authorizationId,
        old_factors_reset_status: 'completed',
        remaining_verified_old_factors: 0,
        remaining_active_aal2_sessions: 0,
        sessions_revocation_verified: true,
      };
    },
  });

  assert.equal(response.status, 200);
  assert.equal(revalidateCalls, 2);
  assert.deepEqual(deleted, [FACTOR_OLD_1, FACTOR_OLD_2]);
  assert.deepEqual(finishArgs, {
    authorizationId: AUTH_ID,
    actorUserId: ACTOR_ID,
    deletedIds: [FACTOR_OLD_1, FACTOR_OLD_2],
    adminApiOk: true,
    claimId: CLAIM_ID,
  });
  assert.deepEqual(await response.json(), {
    outcome: 'reset_completed',
    authorization_id: AUTH_ID,
    old_factors_reset_status: 'completed',
    deleted_factor_count: 2,
    preserved_out_of_scope_count: 0,
    remaining_verified_old_factors: 0,
    remaining_active_aal2_sessions: 0,
    sessions_revocation_verified: true,
  });
});

test('R1-02 negative regression: deletes ONLY the 1 authorized old factor when 2 factors are listed, preserving the out-of-scope factor', async () => {
  const deleted = [];
  let finishDeletedIds = null;

  const response = await resetRecoveryFactors(makeRequest(), {
    authorize: async () => ({ authorization_id: AUTH_ID, actor_user_id: ACTOR_ID, target_user_id: TARGET_ID }),
    claim: async () => makeClaim({ expected_old_factor_ids: [FACTOR_OLD_1] }),
    revalidate: async () => true,
    listUserFactors: async () => [
      { id: FACTOR_OLD_1, factor_type: 'totp', status: 'verified' },
      { id: FACTOR_OUT_OF_SCOPE, factor_type: 'totp', status: 'verified' },
    ],
    deleteUserFactor: async (factorId) => {
      deleted.push(factorId);
      return true;
    },
    finish: async (_authId, _actorId, deletedIds, adminApiOk, claimId) => {
      finishDeletedIds = deletedIds;
      assert.equal(adminApiOk, true);
      assert.equal(claimId, CLAIM_ID);
      return {
        authorization_id: AUTH_ID,
        old_factors_reset_status: 'completed',
        remaining_verified_old_factors: 0,
        remaining_active_aal2_sessions: 0,
        sessions_revocation_verified: true,
      };
    },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(deleted, [FACTOR_OLD_1]);
  assert.deepEqual(finishDeletedIds, [FACTOR_OLD_1]);
  assert.equal(deleted.includes(FACTOR_OUT_OF_SCOPE), false);
  const body = await response.json();
  assert.equal(body.deleted_factor_count, 1);
  assert.equal(body.preserved_out_of_scope_count, 1);
});

test('R1-02 fail-closed: rejects invalid claim scope or target_user_id mismatch with zero deletions', async () => {
  let deleteCalled = false;
  let finishReleased = false;

  const missingScope = await resetRecoveryFactors(makeRequest(), {
    authorize: async () => ({ authorization_id: AUTH_ID, actor_user_id: ACTOR_ID, target_user_id: TARGET_ID }),
    claim: async () => ({
      claim_id: CLAIM_ID,
      authorization_id: AUTH_ID,
      target_user_id: TARGET_ID,
      // expected_old_factor_ids intentionally omitted
    }),
    revalidate: async () => true,
    listUserFactors: async () => [{ id: FACTOR_OLD_1, status: 'verified' }],
    deleteUserFactor: async () => {
      deleteCalled = true;
      return true;
    },
    finish: async (_authId, _actorId, deletedIds, adminApiOk, claimId) => {
      finishReleased = true;
      assert.deepEqual(deletedIds, []);
      assert.equal(adminApiOk, false);
      assert.equal(claimId, CLAIM_ID);
      return { old_factors_reset_status: 'failed_retryable' };
    },
  });

  assert.equal(missingScope.status, 502);
  assert.equal((await missingScope.json()).outcome, 'invalid_claim_scope');
  assert.equal(deleteCalled, false);
  assert.equal(finishReleased, true);

  const identityMismatch = await resetRecoveryFactors(makeRequest(), {
    authorize: async () => ({ authorization_id: AUTH_ID, actor_user_id: ACTOR_ID, target_user_id: TARGET_ID }),
    claim: async () => makeClaim({ target_user_id: OTHER_TARGET_ID }),
    revalidate: async () => true,
    listUserFactors: async () => [{ id: FACTOR_OLD_1, status: 'verified' }],
    deleteUserFactor: async () => {
      deleteCalled = true;
      return true;
    },
    finish: async () => ({ old_factors_reset_status: 'failed_retryable' }),
  });

  assert.equal(identityMismatch.status, 502);
  assert.equal((await identityMismatch.json()).outcome, 'invalid_claim_scope');
  assert.equal(deleteCalled, false);
});

test('R1-03: aborts remaining irreversible deletions immediately when authorization is revoked or expired mid-flight', async () => {
  const deleted = [];
  let revalCount = 0;

  const response = await resetRecoveryFactors(makeRequest(), {
    authorize: async () => ({ authorization_id: AUTH_ID, actor_user_id: ACTOR_ID, target_user_id: TARGET_ID }),
    claim: async () => makeClaim({ expected_old_factor_ids: [FACTOR_OLD_1, FACTOR_OLD_2] }),
    revalidate: async () => {
      revalCount += 1;
      return revalCount === 1; // Revoked/expired after 1st factor delete, before 2nd
    },
    listUserFactors: async () => [
      { id: FACTOR_OLD_1, status: 'verified' },
      { id: FACTOR_OLD_2, status: 'verified' },
    ],
    deleteUserFactor: async (factorId) => {
      deleted.push(factorId);
      return true;
    },
    finish: async () => {
      throw new Error('PT409: authorization already revoked');
    },
  });

  assert.equal(response.status, 409);
  assert.deepEqual(deleted, [FACTOR_OLD_1]);
  const body = await response.json();
  assert.equal(body.outcome, 'authorization_revoked_or_expired');
  assert.equal(body.deleted_factor_count, 1);
});

test('R1-03: signals reconciliation_required when finish fails after Auth Admin factor deletion', async () => {
  const response = await resetRecoveryFactors(makeRequest(), {
    authorize: async () => ({ authorization_id: AUTH_ID, actor_user_id: ACTOR_ID, target_user_id: TARGET_ID }),
    claim: async () => makeClaim({ expected_old_factor_ids: [FACTOR_OLD_1] }),
    revalidate: async () => true,
    listUserFactors: async () => [{ id: FACTOR_OLD_1, status: 'verified' }],
    deleteUserFactor: async () => true,
    finish: async () => {
      throw new Error('simulated_db_disconnect');
    },
  });

  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    outcome: 'reconciliation_required',
    authorization_id: AUTH_ID,
    deleted_factor_count: 1,
    preserved_out_of_scope_count: 0,
  });
});

test('marks reset as failed_retryable when Auth Admin delete fails or active AAL2 session remains', async () => {
  let receivedOk = null;
  const partialFailure = await resetRecoveryFactors(makeRequest(), {
    authorize: async () => ({ authorization_id: AUTH_ID, actor_user_id: ACTOR_ID, target_user_id: TARGET_ID }),
    claim: async () => makeClaim({ expected_old_factor_ids: [FACTOR_OLD_1, FACTOR_OLD_2] }),
    revalidate: async () => true,
    listUserFactors: async () => [
      { id: FACTOR_OLD_1, status: 'verified' },
      { id: FACTOR_OLD_2, status: 'verified' },
    ],
    deleteUserFactor: async (factorId) => factorId === FACTOR_OLD_1,
    finish: async (_authId, _actorId, deletedIds, adminApiOk, claimId) => {
      receivedOk = { deletedIds, adminApiOk, claimId };
      return {
        old_factors_reset_status: 'failed_retryable',
        remaining_verified_old_factors: 1,
        remaining_active_aal2_sessions: 1,
        sessions_revocation_verified: false,
      };
    },
  });

  assert.equal(partialFailure.status, 502);
  assert.deepEqual(receivedOk, { deletedIds: [FACTOR_OLD_1], adminApiOk: false, claimId: CLAIM_ID });
  assert.equal((await partialFailure.json()).old_factors_reset_status, 'failed_retryable');

  const residualSession = await resetRecoveryFactors(makeRequest(), {
    authorize: async () => ({ authorization_id: AUTH_ID, actor_user_id: ACTOR_ID, target_user_id: TARGET_ID }),
    claim: async () => makeClaim({ expected_old_factor_ids: [FACTOR_OLD_1] }),
    revalidate: async () => true,
    listUserFactors: async () => [{ id: FACTOR_OLD_1, status: 'verified' }],
    deleteUserFactor: async () => true,
    finish: async () => ({
      old_factors_reset_status: 'failed_retryable',
      remaining_verified_old_factors: 0,
      remaining_active_aal2_sessions: 1,
      sessions_revocation_verified: false,
    }),
  });
  assert.equal(residualSession.status, 502);
  const residualBody = await residualSession.json();
  assert.equal(residualBody.sessions_revocation_verified, false);
  assert.equal(residualBody.remaining_active_aal2_sessions, 1);
});

test('concurrent reset attempts allow exactly one claim winner and reject the second with 409', async () => {
  let claimedOnce = false;
  const deps = {
    authorize: async () => ({ authorization_id: AUTH_ID, actor_user_id: ACTOR_ID, target_user_id: TARGET_ID }),
    claim: async () => {
      if (claimedOnce) return null;
      claimedOnce = true;
      return makeClaim({ expected_old_factor_ids: [FACTOR_OLD_1] });
    },
    revalidate: async () => true,
    listUserFactors: async () => [{ id: FACTOR_OLD_1, status: 'verified' }],
    deleteUserFactor: async () => true,
    finish: async () => ({
      old_factors_reset_status: 'completed',
      remaining_verified_old_factors: 0,
      remaining_active_aal2_sessions: 0,
      sessions_revocation_verified: true,
    }),
  };

  const [r1, r2] = await Promise.all([
    resetRecoveryFactors(makeRequest(), deps),
    resetRecoveryFactors(makeRequest(), deps),
  ]);
  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
});
