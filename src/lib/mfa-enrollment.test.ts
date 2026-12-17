import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  authorizeMfaEnrollment,
  buildSafeTotpQrDataUrl,
  buildScopedTotpFriendlyName,
  completeMyMfaEnrollment,
  describeRecoveryIneligibleReason,
  executeMfaRecoveryFactorReset,
  formatManualTotpSecret,
  isUnverifiedFactorOwnedByAuthorization,
  normalizeManualTotpSecret,
  provisionPlatformStaff,
  readMyMfaEnrollmentStatus,
  reconcileMfaRecoveryFactorReset,
  revokeMfaEnrollmentAuthorization,
  validateMyMfaEnrollmentStatus,
} from './mfa-enrollment'

const AUTH_ID = '11111111-1111-4111-8111-111111111111'
const REC_ID = '22222222-2222-4222-8222-222222222222'
const FACTOR_ID = '33333333-3333-4333-8333-333333333333'
const TARGET_USER_ID = '44444444-4444-4444-8444-444444444444'
const FUTURE_ISO = '2099-01-01T12:00:00.000Z'
const PAST_ISO = '2020-01-01T12:00:00.000Z'

describe('mfa-enrollment service (SEC-V35-MFA-ENROLL-001)', () => {
  describe('validateMyMfaEnrollmentStatus (fail-closed)', () => {
    it('accepts regular tenant user status without MFA requirement', () => {
      const status = validateMyMfaEnrollmentStatus({
        is_platform_staff: false,
        mfa_required: false,
        staff_mfa_status: 'not_applicable',
        enrollment_authorized: false,
        authorization_expired: false,
        authorization_id: null,
        authorization_flow: null,
        authorization_expires_at: null,
        recovery_request_id: null,
      })
      expect(status.mfa_required).toBe(false)
      expect(status.enrollment_authorized).toBe(false)
    })

    it('accepts valid initial_provisioning authorization', () => {
      const status = validateMyMfaEnrollmentStatus({
        is_platform_staff: true,
        mfa_required: true,
        staff_mfa_status: 'pending_initial_enrollment',
        enrollment_authorized: true,
        authorization_expired: false,
        authorization_id: AUTH_ID,
        authorization_flow: 'initial_provisioning',
        authorization_expires_at: FUTURE_ISO,
        recovery_request_id: null,
      })
      expect(status.enrollment_authorized).toBe(true)
      expect(status.authorization_flow).toBe('initial_provisioning')
      expect(status.recovery_request_id).toBeNull()
    })

    it('accepts valid authorized_recovery bound to a recovery request UUID', () => {
      const status = validateMyMfaEnrollmentStatus({
        is_platform_staff: true,
        mfa_required: true,
        staff_mfa_status: 'recovery_pending_reenroll',
        enrollment_authorized: true,
        authorization_expired: false,
        authorization_id: AUTH_ID,
        authorization_flow: 'authorized_recovery',
        authorization_expires_at: FUTURE_ISO,
        recovery_request_id: REC_ID,
      })
      expect(status.enrollment_authorized).toBe(true)
      expect(status.authorization_flow).toBe('authorized_recovery')
      expect(status.recovery_request_id).toBe(REC_ID)
    })

    it('treats expired authorization timestamp as unauthorized and expired', () => {
      const status = validateMyMfaEnrollmentStatus({
        is_platform_staff: true,
        mfa_required: true,
        staff_mfa_status: 'recovery_pending_reenroll',
        enrollment_authorized: true,
        authorization_expired: false,
        authorization_id: AUTH_ID,
        authorization_flow: 'authorized_recovery',
        authorization_expires_at: PAST_ISO,
        recovery_request_id: REC_ID,
      })
      expect(status.enrollment_authorized).toBe(false)
      expect(status.authorization_expired).toBe(true)
      expect(status.authorization_id).toBeNull()
    })

    it.each([
      null,
      {},
      { is_platform_staff: true, mfa_required: true, staff_mfa_status: 'unknown_state', enrollment_authorized: false },
      {
        is_platform_staff: true,
        mfa_required: true,
        staff_mfa_status: 'recovery_pending_reenroll',
        enrollment_authorized: true,
        authorization_id: AUTH_ID,
        authorization_flow: 'authorized_recovery',
        authorization_expires_at: FUTURE_ISO,
        recovery_request_id: null,
      },
      {
        is_platform_staff: true,
        mfa_required: true,
        staff_mfa_status: 'pending_initial_enrollment',
        enrollment_authorized: true,
        authorization_id: AUTH_ID,
        authorization_flow: 'initial_provisioning',
        authorization_expires_at: FUTURE_ISO,
        recovery_request_id: REC_ID,
      },
    ])('fails closed on malformed or inconsistent payload (%#)', payload => {
      expect(() => validateMyMfaEnrollmentStatus(payload)).toThrow()
    })
  })

  describe('buildSafeTotpQrDataUrl (private local SVG sanitization)', () => {
    it('encodes GoTrue SVG with standard W3C xmlns safely without external requests', () => {
      const goTrueSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10H0z" fill="#000"/></svg>'
      const fromDataUrl = buildSafeTotpQrDataUrl(`data:image/svg+xml;utf-8,${goTrueSvg}`)
      expect(fromDataUrl.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
      expect(decodeURIComponent(fromDataUrl.split(',')[1])).toBe(goTrueSvg)

      const fromRaw = buildSafeTotpQrDataUrl(goTrueSvg)
      expect(fromRaw).toBe(fromDataUrl)
    })

    const svgo = (body: string, size = 195) =>
      '<?xml version="1.0"?>\n<!-- Generated by SVGo -->\n' +
      '<svg width="' + size + '" height="' + size + '"\n     xmlns="http://www.w3.org/2000/svg"\n' +
      '     xmlns:xlink="http://www.w3.org/1999/xlink">\n' + body + '</svg>\n'
    const rect = (x: number, y: number, color = 'black') =>
      '<rect x="' + x + '" y="' + y + '" width="3" height="3" style="fill:' + color + ';stroke:none" />\n'

    it('rebuilds the actual Supabase SVGo envelope as inert local geometry', () => {
      const source = svgo(rect(12, 12) + rect(15, 12, 'white'))
      const raw = buildSafeTotpQrDataUrl(source)
      expect(buildSafeTotpQrDataUrl('data:image/svg+xml;utf-8,' + source)).toBe(raw)
      expect(buildSafeTotpQrDataUrl('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source))).toBe(raw)
      expect(decodeURIComponent(raw.split(',')[1])).toBe(
        '<svg xmlns="http://www.w3.org/2000/svg" width="195" height="195"><rect x="12" y="12" width="3" height="3" fill="black"/><rect x="15" y="12" width="3" height="3" fill="white"/></svg>',
      )
    })

    it('accepts dense SVGo QR geometry above the legacy 200 KB ceiling', () => {
      const modules = Array.from({ length: 57 * 57 }, (_, i) =>
        rect(12 + (i % 57) * 3, 12 + Math.floor(i / 57) * 3, i % 2 ? 'white' : 'black'))
      const source = svgo(modules.join(''))
      expect(source.length).toBeGreaterThan(200_000)
      const svg = decodeURIComponent(buildSafeTotpQrDataUrl(source).split(',')[1])
      expect(svg.match(/<rect /g)).toHaveLength(57 * 57)
      expect(svg).not.toContain('xmlns:xlink')
    })

    it.each([
      '<script>alert(1)</script>',
      '<rect x="12" y="12" width="3" height="3" style="fill:black;stroke:none" onload="alert(1)"/>',
      '<use xlink:href="https://evil.example/qr.svg#id"/>',
      '<rect x="12" y="12" width="3" height="3" style="fill:url(https://evil.example);stroke:none"/>',
      '<rect x="195" y="12" width="3" height="3" style="fill:black;stroke:none"/>',
      '<!DOCTYPE svg [<!ENTITY evil SYSTEM "https://evil.example">]>',
      '<?xml-stylesheet href="https://evil.example/a.css"?>',
      '',
    ])('fails closed on unexpected SVGo body: %s', body => {
      expect(() => buildSafeTotpQrDataUrl(svgo(body))).toThrow()
    })

    it('rejects altered namespaces, processing instructions and huge inputs', () => {
      const original = svgo(rect(12, 12))
      expect(() => buildSafeTotpQrDataUrl(original.replace('http://www.w3.org/1999/xlink', 'https://evil.example'))).toThrow()
      expect(() => buildSafeTotpQrDataUrl(original.replace('<!-- Generated by SVGo -->', '<!DOCTYPE svg>'))).toThrow()
      expect(() => buildSafeTotpQrDataUrl(original.replace('<svg ', '<svg onload="alert(1)" '))).toThrow()
      expect(() => buildSafeTotpQrDataUrl('<svg><rect x="&#49;"/></svg>')).toThrow()
      expect(() => buildSafeTotpQrDataUrl('a'.repeat(10_500_101))).toThrow()
    })

    it.each([
      '<svg><script>alert(1)</script></svg>',
      '<svg onload="alert(1)"><rect width="1" height="1"/></svg>',
      '<svg><foreignObject><div>xss</div></foreignObject></svg>',
      '<svg><a href="javascript:alert(1)">x</a></svg>',
      '<svg><image xlink:href="https://evil.example/a.png"/></svg>',
      '<svg xmlns="http://evil.example/svg"><rect width="1" height="1"/></svg>',
      '<svg style="background:url(https://evil.example/t.png)"><rect width="1" height="1"/></svg>',
      'https://api.qrserver.com/v1/create-qr-code/?data=secret',
      '<div>not-svg</div>',
    ])('rejects unsafe or external QR payload: %s', unsafe => {
      expect(() => buildSafeTotpQrDataUrl(unsafe)).toThrow()
    })
  })

  describe('manual Base32 secret formatting', () => {
    it('normalizes and groups valid Base32 secret in 4-char blocks', () => {
      expect(normalizeManualTotpSecret('jbsw y3dp-ehpk3pxp=')).toBe('JBSWY3DPEHPK3PXP')
      expect(formatManualTotpSecret('jbswy3dpehpk3pxp')).toBe('JBSW Y3DP EHPK 3PXP')
    })

    it('rejects non-Base32 or too-short secret without echoing input', () => {
      expect(() => formatManualTotpSecret('invalid-secret-0189!')).toThrow(/formato inválido/i)
    })
  })

  describe('RPC wrappers', () => {
    it('reads status via read_my_mfa_enrollment_status and validates fail-closed', async () => {
      const rpc = vi.fn().mockResolvedValue({
        data: {
          is_platform_staff: true,
          mfa_required: true,
          staff_mfa_status: 'pending_initial_enrollment',
          enrollment_authorized: true,
          authorization_expired: false,
          authorization_id: AUTH_ID,
          authorization_flow: 'initial_provisioning',
          authorization_expires_at: FUTURE_ISO,
          recovery_request_id: null,
        },
        error: null,
      })
      const client = { rpc } as unknown as SupabaseClient
      const result = await readMyMfaEnrollmentStatus(client)
      expect(rpc).toHaveBeenCalledWith('read_my_mfa_enrollment_status')
      expect(result.authorization_id).toBe(AUTH_ID)
    })

    it('completes enrollment idempotently and rejects unconfirmed AAL2 responses', async () => {
      const rpc = vi.fn().mockResolvedValueOnce({
        data: {
          authorization_id: AUTH_ID,
          flow_kind: 'authorized_recovery',
          status: 'completed',
          completed_factor_id: FACTOR_ID,
          completed_auth_aal: 'aal2',
          completed_at: '2026-12-16T12:00:00Z',
          staff_mfa_status: 'enrolled',
        },
        error: null,
      })
      const client = { rpc } as unknown as SupabaseClient
      const res = await completeMyMfaEnrollment(client, {
        authorizationId: AUTH_ID,
        factorId: FACTOR_ID,
        idempotencyKey: 'k-done-1',
      })
      expect(res.completed_auth_aal).toBe('aal2')
      expect(rpc).toHaveBeenCalledWith('complete_my_mfa_enrollment_idempotent', {
        p_authorization_id: AUTH_ID,
        p_factor_id: FACTOR_ID,
        p_idempotency_key: 'k-done-1',
      })

      rpc.mockResolvedValueOnce({ data: { status: 'completed', completed_auth_aal: 'aal1' }, error: null })
      await expect(
        completeMyMfaEnrollment(client, { authorizationId: AUTH_ID, factorId: FACTOR_ID }),
      ).rejects.toThrow(/AAL2/)
    })

    it('validates authorizeMfaEnrollment and revokeMfaEnrollmentAuthorization inputs before RPC', async () => {
      const rpc = vi.fn().mockResolvedValue({ data: { authorization_id: AUTH_ID }, error: null })
      const client = { rpc } as unknown as SupabaseClient

      await expect(
        authorizeMfaEnrollment(client, {
          targetUserId: TARGET_USER_ID,
          flowKind: 'authorized_recovery',
          recoveryRequestId: null,
          notes: 'Sem recovery id',
        }),
      ).rejects.toThrow(/dupla aprovação/i)

      await expect(
        authorizeMfaEnrollment(client, {
          targetUserId: TARGET_USER_ID,
          flowKind: 'authorized_recovery',
          recoveryRequestId: REC_ID,
          notes: 'secret=vazado',
        }),
      ).rejects.toThrow(/não pode conter/i)

      await authorizeMfaEnrollment(client, {
        targetUserId: TARGET_USER_ID,
        flowKind: 'authorized_recovery',
        recoveryRequestId: REC_ID,
        expiresHours: 12,
        notes: 'Liberação vinculada à recuperação aprovada em AAL2',
        idempotencyKey: 'k-auth-1',
      })
      expect(rpc).toHaveBeenCalledWith('authorize_mfa_enrollment_idempotent', {
        p_target_user_id: TARGET_USER_ID,
        p_flow_kind: 'authorized_recovery',
        p_recovery_request_id: REC_ID,
        p_expires_hours: 12,
        p_notes: 'Liberação vinculada à recuperação aprovada em AAL2',
        p_idempotency_key: 'k-auth-1',
      })

      await revokeMfaEnrollmentAuthorization(client, {
        authorizationId: AUTH_ID,
        reason: 'Solicitação cancelada pelo operador MASTER',
        idempotencyKey: 'k-rev-1',
      })
      expect(rpc).toHaveBeenCalledWith('revoke_mfa_enrollment_authorization_idempotent', {
        p_authorization_id: AUTH_ID,
        p_reason: 'Solicitação cancelada pelo operador MASTER',
        p_idempotency_key: 'k-rev-1',
      })
    })

    it('provisions platform staff safely and invokes MFA-04 Edge Function reset cleanly', async () => {
      const rpc = vi.fn().mockResolvedValue({ data: { mfa_enrollment_status: 'pending_initial_enrollment' }, error: null })
      const invoke = vi.fn().mockResolvedValue({
        data: {
          outcome: 'reset_completed',
          authorization_id: AUTH_ID,
          old_factors_reset_status: 'completed',
          deleted_factor_count: 1,
          sessions_revocation_verified: true,
        },
        error: null,
      })
      const client = { rpc, functions: { invoke } } as unknown as SupabaseClient

      await provisionPlatformStaff(client, {
        targetUserId: TARGET_USER_ID,
        role: 'SUPPORT',
        notes: 'Novo analista de suporte aprovado',
        idempotencyKey: 'k-prov-1',
      })
      expect(rpc).toHaveBeenCalledWith('provision_platform_staff_idempotent', {
        p_target_user_id: TARGET_USER_ID,
        p_role: 'SUPPORT',
        p_notes: 'Novo analista de suporte aprovado',
        p_idempotency_key: 'k-prov-1',
      })

      const resetRes = await executeMfaRecoveryFactorReset(client, { authorizationId: AUTH_ID })
      expect(invoke).toHaveBeenCalledWith('mfa-recovery-reset', {
        body: { authorization_id: AUTH_ID },
      })
      expect(resetRes.sessions_revocation_verified).toBe(true)

      invoke.mockResolvedValueOnce({
        data: { outcome: 'reset_incomplete_retryable', authorization_id: AUTH_ID, old_factors_reset_status: 'failed_retryable' },
        error: null,
      })
      await expect(executeMfaRecoveryFactorReset(client, { authorizationId: AUTH_ID })).rejects.toThrow(/pendente/)
    })

    it('scopes unverified cleanup strictly to active authorization tag or tracked factor (MFA-07)', () => {
      const name = buildScopedTotpFriendlyName('initial_provisioning', AUTH_ID)
      expect(name).toBe('Corsys Tronco Digital [auth:11111111]')

      expect(isUnverifiedFactorOwnedByAuthorization({ id: FACTOR_ID, status: 'unverified', friendly_name: name }, AUTH_ID)).toBe(true)
      expect(isUnverifiedFactorOwnedByAuthorization({ id: FACTOR_ID, status: 'verified', friendly_name: name }, AUTH_ID)).toBe(false)
      expect(isUnverifiedFactorOwnedByAuthorization({ id: FACTOR_ID, status: 'unverified', friendly_name: 'Outro dispositivo' }, AUTH_ID)).toBe(false)
      expect(isUnverifiedFactorOwnedByAuthorization({ id: FACTOR_ID, status: 'unverified', friendly_name: 'Corsys [auth:99999999]' }, AUTH_ID)).toBe(false)
      expect(isUnverifiedFactorOwnedByAuthorization({ id: FACTOR_ID, status: 'unverified', friendly_name: null }, AUTH_ID, FACTOR_ID)).toBe(true)

      expect(describeRecoveryIneligibleReason('approval_expired')).toMatch(/72h/)
      expect(describeRecoveryIneligibleReason('homologation_fixture')).toMatch(/homologação/i)
      expect(describeRecoveryIneligibleReason('superseded_by_revocation')).toMatch(/revogação/i)
      expect(describeRecoveryIneligibleReason('unclassified_historical_record')).toMatch(/legacy_unclassified/i)
      expect(describeRecoveryIneligibleReason('multi_org_identity_blocked')).toMatch(/múltiplas organizações/i)
    })

    it('reconciles interrupted factor reset cleanly and rejects secrets/short notes (R1-03)', async () => {
      const rpc = vi.fn().mockResolvedValue({
        data: {
          authorization_id: AUTH_ID,
          authorization_status: 'authorized',
          previous_reset_status: 'in_progress',
          old_factors_reset_status: 'failed_retryable',
          outcome: 'reconciled_failed_retryable',
          observed_deleted_factor_count: 1,
          remaining_verified_old_factors: 1,
          remaining_active_aal2_sessions: 0,
          sessions_revocation_verified: true,
          reconciled_by: TARGET_USER_ID,
          reconciled_at: '2026-12-16T18:00:00Z',
        },
        error: null,
      })
      const client = { rpc } as unknown as SupabaseClient

      await expect(
        reconcileMfaRecoveryFactorReset(client, {
          authorizationId: AUTH_ID,
          notes: 'curt',
        }),
      ).rejects.toThrow(/entre 5 e 500/i)

      await expect(
        reconcileMfaRecoveryFactorReset(client, {
          authorizationId: AUTH_ID,
          notes: 'secret=VAZADO na reconciliacao',
        }),
      ).rejects.toThrow(/não pode conter/i)

      const res = await reconcileMfaRecoveryFactorReset(client, {
        authorizationId: AUTH_ID,
        notes: 'Reconciliação de execução interrompida após expiração do lease',
        idempotencyKey: 'k-rec-1',
      })
      expect(rpc).toHaveBeenCalledWith('reconcile_mfa_recovery_factor_reset_idempotent', {
        p_authorization_id: AUTH_ID,
        p_notes: 'Reconciliação de execução interrompida após expiração do lease',
        p_idempotency_key: 'k-rec-1',
      })
      expect(res.outcome).toBe('reconciled_failed_retryable')
      expect(res.old_factors_reset_status).toBe('failed_retryable')
    })
  })
})
