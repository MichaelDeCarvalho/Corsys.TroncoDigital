const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 1024;

function jsonReply(status, payload) {
  return Response.json(payload, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function normalizeUuid(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return UUID_PATTERN.test(trimmed) ? trimmed : null;
}

async function parseAuthorizationId(request) {
  const raw = await request.text();
  if (!raw || raw.length > MAX_BODY_BYTES) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return normalizeUuid(parsed.authorization_id);
  } catch {
    return null;
  }
}

function validateClaimPayload(claimed, expectedAuthorizationId, expectedTargetUserId) {
  if (!claimed || typeof claimed !== 'object' || Array.isArray(claimed)) {
    return { valid: false, reason: 'missing_claim' };
  }

  const claimId = normalizeUuid(claimed.claim_id);
  const claimedAuthId = normalizeUuid(claimed.authorization_id);
  const claimedTargetUserId = normalizeUuid(claimed.target_user_id);

  if (!claimId || claimedAuthId !== expectedAuthorizationId || claimedTargetUserId !== expectedTargetUserId) {
    return { valid: false, reason: 'claim_identity_mismatch', claimId };
  }

  if (!Array.isArray(claimed.expected_old_factor_ids)) {
    return { valid: false, reason: 'missing_expected_factor_scope', claimId };
  }

  const expectedFactorIds = [];
  for (const rawId of claimed.expected_old_factor_ids) {
    const normalized = normalizeUuid(rawId);
    if (!normalized) {
      return { valid: false, reason: 'malformed_expected_factor_scope', claimId };
    }
    expectedFactorIds.push(normalized);
  }

  if (typeof claimed.expires_at === 'string') {
    const expiresMs = Date.parse(claimed.expires_at);
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      return { valid: false, reason: 'authorization_expired', claimId };
    }
  }

  return {
    valid: true,
    claimId,
    targetUserId: claimedTargetUserId,
    expectedFactorSet: new Set(expectedFactorIds),
  };
}

export async function resetRecoveryFactors(
  request,
  { authorize, claim, revalidate, listUserFactors, deleteUserFactor, finish },
) {
  if (request.method !== 'POST') {
    return jsonReply(405, { outcome: 'method_not_allowed' });
  }

  const token = request.headers.get('Authorization');
  if (!token?.startsWith('Bearer ') || token.trim().length <= 7) {
    return jsonReply(401, { outcome: 'authentication_required' });
  }

  const authorizationId = await parseAuthorizationId(request);
  if (!authorizationId) {
    return jsonReply(400, { outcome: 'invalid_authorization_id' });
  }

  if (
    typeof authorize !== 'function'
    || typeof claim !== 'function'
    || typeof revalidate !== 'function'
    || typeof listUserFactors !== 'function'
    || typeof deleteUserFactor !== 'function'
    || typeof finish !== 'function'
  ) {
    return jsonReply(503, { outcome: 'reset_service_unavailable' });
  }

  try {
    const authorized = await authorize(token, authorizationId);
    const actorUserId = normalizeUuid(authorized?.actor_user_id);
    const targetUserId = normalizeUuid(authorized?.target_user_id);
    const authorizedId = authorized?.authorization_id
      ? normalizeUuid(authorized.authorization_id)
      : authorizationId;

    if (!actorUserId || !targetUserId || authorizedId !== authorizationId) {
      return jsonReply(403, { outcome: 'forbidden' });
    }
    if (actorUserId === targetUserId) {
      return jsonReply(403, { outcome: 'self_reset_forbidden' });
    }

    const claimed = await claim(authorizationId, actorUserId);
    if (!claimed) {
      return jsonReply(409, { outcome: 'not_resettable' });
    }

    const validatedClaim = validateClaimPayload(claimed, authorizationId, targetUserId);
    if (!validatedClaim.valid) {
      if (validatedClaim.claimId) {
        try {
          await finish(authorizationId, actorUserId, [], false, validatedClaim.claimId);
        } catch {
          // Best-effort release; operator can still reconcile via audited RPC.
        }
      }
      const status = validatedClaim.reason === 'authorization_expired' ? 409 : 502;
      return jsonReply(status, {
        outcome: validatedClaim.reason === 'authorization_expired'
          ? 'authorization_revoked_or_expired'
          : 'invalid_claim_scope',
        authorization_id: authorizationId,
      });
    }

    const { claimId, expectedFactorSet } = validatedClaim;
    const deletedFactorIds = [];
    let preservedOutOfScopeCount = 0;
    let adminApiOk = false;
    let abortedMidFlight = false;

    try {
      const listedFactors = await listUserFactors(targetUserId);
      if (!Array.isArray(listedFactors)) {
        throw new Error('invalid_factor_list');
      }

      // R1-02: Restrict deletions strictly to immutable expected_old_factor_ids.
      // Any newly enrolled or out-of-scope factor is preserved untouched.
      const inScopeFactorIds = [];
      const seenInScope = new Set();

      for (const factor of listedFactors) {
        const factorId = normalizeUuid(factor?.id);
        if (!factorId) continue;
        if (!expectedFactorSet.has(factorId)) {
          preservedOutOfScopeCount += 1;
          continue;
        }
        if (!seenInScope.has(factorId)) {
          seenInScope.add(factorId);
          inScopeFactorIds.push(factorId);
        }
      }

      let allDeletesSucceeded = true;
      for (const factorId of inScopeFactorIds) {
        // R1-03: Revalidate claim, authorization status, expiration, actor, and
        // dual-approval immediately before each irreversible Auth Admin delete.
        const stillValid = await revalidate(authorizationId, actorUserId, claimId);
        if (!stillValid) {
          abortedMidFlight = true;
          allDeletesSucceeded = false;
          break;
        }

        const ok = await deleteUserFactor(factorId, targetUserId);
        if (ok) {
          deletedFactorIds.push(factorId);
        } else {
          allDeletesSucceeded = false;
        }
      }

      adminApiOk = !abortedMidFlight && allDeletesSucceeded;
    } catch {
      adminApiOk = false;
    }

    if (abortedMidFlight) {
      if (deletedFactorIds.length > 0) {
        try {
          await finish(authorizationId, actorUserId, deletedFactorIds, false, claimId);
        } catch {
          // Expected when revoked/expired; partial progress remains reconcilable server-side.
        }
      }
      return jsonReply(409, {
        outcome: 'authorization_revoked_or_expired',
        authorization_id: authorizationId,
        deleted_factor_count: deletedFactorIds.length,
        preserved_out_of_scope_count: preservedOutOfScopeCount,
      });
    }

    try {
      const finished = await finish(
        authorizationId,
        actorUserId,
        deletedFactorIds,
        adminApiOk,
        claimId,
      );

      if (finished && finished.old_factors_reset_status === 'completed') {
        return jsonReply(200, {
          outcome: 'reset_completed',
          authorization_id: authorizationId,
          old_factors_reset_status: 'completed',
          deleted_factor_count: deletedFactorIds.length,
          preserved_out_of_scope_count: preservedOutOfScopeCount,
          remaining_verified_old_factors: Number(finished.remaining_verified_old_factors ?? 0),
          remaining_active_aal2_sessions: Number(finished.remaining_active_aal2_sessions ?? 0),
          sessions_revocation_verified: Boolean(finished.sessions_revocation_verified),
        });
      }

      return jsonReply(502, {
        outcome: 'reset_incomplete_retryable',
        authorization_id: authorizationId,
        old_factors_reset_status: finished?.old_factors_reset_status ?? 'failed_retryable',
        deleted_factor_count: deletedFactorIds.length,
        preserved_out_of_scope_count: preservedOutOfScopeCount,
        remaining_verified_old_factors: Number(finished?.remaining_verified_old_factors ?? 0),
        remaining_active_aal2_sessions: Number(finished?.remaining_active_aal2_sessions ?? 0),
        sessions_revocation_verified: Boolean(finished?.sessions_revocation_verified),
      });
    } catch {
      return jsonReply(502, {
        outcome: 'reconciliation_required',
        authorization_id: authorizationId,
        deleted_factor_count: deletedFactorIds.length,
        preserved_out_of_scope_count: preservedOutOfScopeCount,
      });
    }
  } catch {
    return jsonReply(503, { outcome: 'reset_service_unavailable' });
  }
}
