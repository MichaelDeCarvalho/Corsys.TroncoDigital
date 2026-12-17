import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { MasterPrivacyOpsPanel } from './MasterPrivacyOpsPanel'
import { registerPrivilegedRecoveryDecision } from '../lib/master-operations-m05'

const ORG_ID = '11111111-1111-4111-8111-111111111111'
const USER_ID = '22222222-2222-4222-8222-222222222222'
const MASTER1_ID = '33333333-3333-4333-8333-333333333333'
const MASTER2_ID = '44444444-4444-4444-8444-444444444444'
const REC_PENDING_ID = '55555555-5555-4555-8555-555555555555'
const REC_LEGACY_ID = '66666666-6666-4666-8666-666666666666'

describe('MasterPrivacyOpsPanel (M05 Entregas D-F)', () => {
  let rpcMock: ReturnType<typeof vi.fn>
  let getUserMock: ReturnType<typeof vi.fn>
  let recoveriesFixture: Record<string, unknown>[]
  let client: SupabaseClient

  beforeEach(() => {
    recoveriesFixture = []
    getUserMock = vi.fn(async () => ({ data: { user: { id: MASTER2_ID } }, error: null }))
    rpcMock = vi.fn(async (fn: string) => {
      if (fn === 'read_master_operational_security_overview') {
        return {
          data: {
            operational_owner: 'Michael',
            probe_interval_target_minutes: 5,
            continuous_monitoring_active: false,
            external_legal_notice_automated: false,
            failed_jobs_24h: 1,
            open_incidents: 1,
            critical_incidents: 0,
            overdue_24h_notifications: 0,
            pending_recovery_reviews: 1,
            revoked_compromised_accounts: 0,
            latest_backup_verification: {
              verification_status: 'target_unproven',
              backup_rotation_days: 35,
              rpo_target_hours: 24,
              rto_target_hours: 8,
            },
            latest_health_probe: {
              status: 'unconfigured',
              continuous_monitoring_active: false,
              probe_interval_target_minutes: 5,
            },
          },
          error: null,
        }
      }
      if (fn === 'list_backup_restore_verifications') return { data: [], error: null }
      if (fn === 'list_access_recovery_requests') return { data: recoveriesFixture, error: null }
      if (fn === 'list_operational_incidents') return { data: [], error: null }
      return { data: { ok: true }, error: null }
    })
    client = {
      rpc: rpcMock,
      auth: { getUser: getUserMock },
      functions: {
        invoke: vi.fn(async () => ({
          data: {
            outcome: 'reset_completed',
            authorization_id: '77777777-7777-4777-8777-777777777777',
            old_factors_reset_status: 'completed',
            deleted_factor_count: 1,
            sessions_revocation_verified: true,
          },
          error: null,
        })),
      },
    } as unknown as SupabaseClient
  })

  it('displays honest readiness disclaimers (target_unproven, monitoring pending, no auto legal notice)', async () => {
    render(<MasterPrivacyOpsPanel client={client} />)

    expect(await screen.findByText(/Responsável: Michael/)).toBeInTheDocument()
    expect(screen.getByText(/Pendente de probe externo/i)).toBeInTheDocument()
    expect(screen.getByText(/target_unproven/)).toBeInTheDocument()
    expect(screen.getByText(/ato exclusivo do controlador/i)).toBeInTheDocument()
  })

  it('blocks secret leakage in incident summary on the client before calling RPC', async () => {
    render(<MasterPrivacyOpsPanel client={client} />)

    await screen.findByText(/Responsável: Michael/)
    fireEvent.change(screen.getByLabelText('Título técnico'), { target: { value: 'Falha gateway' } })
    fireEvent.change(screen.getByLabelText('Resumo sanitizado (sem segredos/CPF)'), {
      target: { value: 'Erro ao validar password=segredo no teste' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Registrar incidente' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/não pode conter senhas/i)
    expect(rpcMock).not.toHaveBeenCalledWith('record_operational_incident_idempotent', expect.anything())
  })

  it('registers Stage-1 privileged recovery without unilateral approval or self-declared 2nd operator UUID and submits disposable backup verification cleanly', async () => {
    render(<MasterPrivacyOpsPanel client={client} />)
    await screen.findByText(/Responsável: Michael/)

    // Unilateral approval and arbitrary 2nd-operator UUID input are no longer present in Stage 1
    expect(screen.queryByLabelText('UUID do 2º operador validador')).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Aprovada/i })).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('UUID do usuário alvo'), { target: { value: USER_ID } })
    expect(screen.getByLabelText('Finalidade da recuperação')).toHaveValue('')
    fireEvent.change(screen.getByLabelText('Finalidade da recuperação'), { target: { value: 'production_recovery' } })
    fireEvent.change(screen.getByLabelText(/Referência evidência 1/), { target: { value: 'TICKET-42' } })
    fireEvent.change(screen.getByLabelText('Justificativa sanitizada'), { target: { value: 'Validação inicial + chamado formal' } })
    fireEvent.click(screen.getByRole('button', { name: 'Registrar solicitação de recuperação' }))

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith(
        'register_privileged_recovery_decision_idempotent',
        expect.objectContaining({
          p_target_user_id: USER_ID,
          p_operational_purpose: 'production_recovery',
          p_decision: 'pending_dual_evidence',
          p_evidence_primary_ref: 'TICKET-42',
          p_evidence_secondary_type: null,
          p_evidence_secondary_ref: null,
          p_verified_by_secondary: null,
        }),
      )
    })

    fireEvent.change(screen.getByLabelText('Resumo sanitizado da evidência'), {
      target: { value: 'Loja B intocada após restore seletivo da Loja A' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Registrar evidência de restore' }))

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith(
        'record_backup_restore_verification_idempotent',
        expect.objectContaining({
          p_trial_scope: 'disposable_selective_tenant_restore',
          p_backup_rotation_days: 35,
        }),
      )
    })

    expect(rpcMock).not.toHaveBeenCalledWith(
      'record_backup_restore_verification_idempotent',
      expect.objectContaining({ p_target_env_label: ORG_ID }),
    )
  })

  it('executes independent Stage-2 MASTER AAL2 review bound to request primary evidence without operator UUID input (T07)', async () => {
    recoveriesFixture = [
      {
        id: REC_PENDING_ID,
        organization_id: ORG_ID,
        target_user_id: USER_ID,
        account_tier: 'tenant_admin',
        recovery_kind: 'privileged_recovery',
        status: 'pending_dual_evidence',
        evidence_primary_type: 'signed_ticket_authority',
        evidence_primary_ref: 'TICKET-42',
        evidence_secondary_type: null,
        evidence_secondary_ref: null,
        verified_by_primary: MASTER1_ID,
        dual_approval_verified: false,
        legacy_unverified_approval: false,
        requires_owner_mfa_reenroll: true,
        notes: 'Solicitação inicial validada',
        created_at: '2026-12-15T12:00:00Z',
      },
    ]

    render(<MasterPrivacyOpsPanel client={client} />)
    await screen.findByText(/Responsável: Michael/)

    fireEvent.click(screen.getByRole('button', { name: 'Revisar como 2º MASTER AAL2' }))
    expect(screen.getByTestId('privileged-recovery-secondary-form')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Referência da 2ª evidência independente'), {
      target: { value: 'VIDEO-CHECK-99' },
    })
    fireEvent.change(screen.getByLabelText('Justificativa sanitizada do 2º operador'), {
      target: { value: 'Identidade confirmada em vídeo pelo 2º operador MASTER' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar 2ª decisão (MASTER AAL2)' }))

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith(
        'review_privileged_recovery_request_idempotent',
        expect.objectContaining({
          p_recovery_id: REC_PENDING_ID,
          p_decision: 'approved_awaiting_owner_mfa',
          p_expected_primary_evidence_type: 'signed_ticket_authority',
          p_expected_primary_evidence_ref: 'TICKET-42',
          p_evidence_secondary_type: 'identity_document_check',
          p_evidence_secondary_ref: 'VIDEO-CHECK-99',
          p_notes: 'Identidade confirmada em vídeo pelo 2º operador MASTER',
        }),
      )
    })
  })

  it('blocks duplicate secondary evidence on the client before calling Stage-2 RPC (T08)', async () => {
    recoveriesFixture = [
      {
        id: REC_PENDING_ID,
        organization_id: ORG_ID,
        target_user_id: USER_ID,
        account_tier: 'tenant_admin',
        recovery_kind: 'privileged_recovery',
        status: 'pending_dual_evidence',
        evidence_primary_type: 'signed_ticket_authority',
        evidence_primary_ref: 'TICKET-42',
        evidence_secondary_type: null,
        evidence_secondary_ref: null,
        verified_by_primary: MASTER1_ID,
        dual_approval_verified: false,
        requires_owner_mfa_reenroll: true,
        notes: 'Solicitação inicial validada',
        created_at: '2026-12-15T12:00:00Z',
      },
    ]

    render(<MasterPrivacyOpsPanel client={client} />)
    await screen.findByText(/Responsável: Michael/)

    fireEvent.click(screen.getByRole('button', { name: 'Revisar como 2º MASTER AAL2' }))
    fireEvent.change(screen.getByLabelText('Referência da 2ª evidência independente'), {
      target: { value: ' ticket-42 ' },
    })
    fireEvent.change(screen.getByLabelText('Justificativa sanitizada do 2º operador'), {
      target: { value: 'Tentativa com evidência duplicada' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar 2ª decisão (MASTER AAL2)' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/2ª evidência deve ser distinta/i)
    expect(rpcMock).not.toHaveBeenCalledWith('review_privileged_recovery_request_idempotent', expect.anything())
  })

  it('flags legacy unverified approvals and warns when current session is the requester (T02 / T13)', async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: MASTER1_ID } }, error: null })
    recoveriesFixture = [
      {
        id: REC_LEGACY_ID,
        organization_id: ORG_ID,
        target_user_id: USER_ID,
        account_tier: 'tenant_admin',
        recovery_kind: 'privileged_recovery',
        status: 'approved_awaiting_owner_mfa',
        evidence_primary_type: 'identity_document_check',
        evidence_primary_ref: 'DOC-LEGACY-1',
        evidence_secondary_type: 'controller_attestation',
        evidence_secondary_ref: 'DOC-LEGACY-2',
        verified_by_primary: MASTER1_ID,
        verified_by_secondary: MASTER2_ID,
        dual_approval_verified: false,
        legacy_unverified_approval: true,
        requires_owner_mfa_reenroll: true,
        notes: 'Registro legado',
        created_at: '2026-11-26T12:00:00Z',
      },
      {
        id: REC_PENDING_ID,
        organization_id: ORG_ID,
        target_user_id: USER_ID,
        account_tier: 'tenant_admin',
        recovery_kind: 'privileged_recovery',
        status: 'pending_dual_evidence',
        evidence_primary_type: 'signed_ticket_authority',
        evidence_primary_ref: 'TICKET-42',
        evidence_secondary_type: null,
        evidence_secondary_ref: null,
        verified_by_primary: MASTER1_ID,
        dual_approval_verified: false,
        legacy_unverified_approval: false,
        requires_owner_mfa_reenroll: true,
        notes: 'Solicitação pendente do próprio MASTER 1',
        created_at: '2026-12-15T12:00:00Z',
      },
    ]

    render(<MasterPrivacyOpsPanel client={client} />)
    expect(await screen.findByText(/Registro legado sem dupla aprovação AAL2 comprovada/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Revisar como 2º MASTER AAL2' }))
    expect(await screen.findByText(/Esta sessão pertence ao 1º operador solicitante/i)).toBeInTheDocument()
  })

  it('fails closed in helper when unilateral approval decision is attempted programmatically (T06)', async () => {
    await expect(
      registerPrivilegedRecoveryDecision(client, {
        targetUserId: USER_ID,
        accountTier: 'tenant_admin',
        recoveryKind: 'privileged_recovery',
        operationalPurpose: 'production_recovery',
        decision: 'approved_awaiting_owner_mfa' as unknown as 'pending_dual_evidence',
        evidencePrimaryType: 'signed_ticket_authority',
        evidencePrimaryRef: 'TICKET-99',
        notes: 'Tentativa unilateral bloqueada',
      }),
    ).rejects.toThrow(/Aprovação unilateral não é permitida/i)
    expect(rpcMock).not.toHaveBeenCalledWith('register_privileged_recovery_decision_idempotent', expect.anything())
  })

  it('offers MFA re-enrollment authorization strictly on dual-approved rows and never on legacy unverified rows', async () => {
    recoveriesFixture = [
      {
        id: REC_LEGACY_ID,
        organization_id: ORG_ID,
        target_user_id: USER_ID,
        account_tier: 'platform_master',
        recovery_kind: 'privileged_recovery',
        status: 'approved_awaiting_owner_mfa',
        evidence_primary_type: 'identity_document_check',
        evidence_primary_ref: 'DOC-LEGACY-1',
        evidence_secondary_type: 'controller_attestation',
        evidence_secondary_ref: 'DOC-LEGACY-2',
        verified_by_primary: MASTER1_ID,
        verified_by_secondary: MASTER2_ID,
        dual_approval_verified: false,
        legacy_unverified_approval: true,
        requires_owner_mfa_reenroll: true,
        notes: 'Registro legado QA fictício',
        created_at: '2026-11-26T12:00:00Z',
      },
      {
        id: REC_PENDING_ID,
        organization_id: ORG_ID,
        target_user_id: USER_ID,
        account_tier: 'platform_master',
        recovery_kind: 'privileged_recovery',
        status: 'approved_awaiting_owner_mfa',
        evidence_primary_type: 'signed_ticket_authority',
        evidence_primary_ref: 'DOC-PRIM-OK',
        evidence_secondary_type: 'identity_document_check',
        evidence_secondary_ref: 'DOC-SEC-OK',
        verified_by_primary: MASTER1_ID,
        verified_by_secondary: MASTER2_ID,
        dual_approval_verified: true,
        legacy_unverified_approval: false,
        mfa_reenroll_eligible: true,
        mfa_reenroll_ineligible_reason: null,
        requires_owner_mfa_reenroll: true,
        notes: 'Recuperação formal com dupla aprovação AAL2',
        created_at: '2026-12-16T12:00:00Z',
      },
    ]

    render(<MasterPrivacyOpsPanel client={client} />)
    const releaseButtons = await screen.findAllByRole('button', { name: 'Liberar recadastramento MFA' })
    expect(releaseButtons).toHaveLength(1)

    fireEvent.click(releaseButtons[0])
    expect(screen.getByTestId('mfa-recovery-authorize-form')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Justificativa sanitizada da liberação MFA'), {
      target: { value: 'Liberação vinculada à dupla aprovação AAL2' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar liberação' }))

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith(
        'authorize_mfa_enrollment_idempotent',
        expect.objectContaining({
          p_target_user_id: USER_ID,
          p_flow_kind: 'authorized_recovery',
          p_recovery_request_id: REC_PENDING_ID,
          p_expires_hours: 24,
          p_notes: 'Liberação vinculada à dupla aprovação AAL2',
        }),
      )
    })
  })

  it('hides release button for expired/homologation rows (MFA-08) and triggers Auth Admin reset for pending_admin_reset (MFA-04)', async () => {
    const AUTH_PENDING_RESET = '77777777-7777-4777-8777-777777777777'
    recoveriesFixture = [
      {
        id: REC_LEGACY_ID,
        organization_id: null,
        target_user_id: USER_ID,
        account_tier: 'platform_master',
        recovery_kind: 'mfa_reset_review',
        status: 'approved_awaiting_owner_mfa',
        evidence_primary_type: 'signed_ticket_authority',
        evidence_primary_ref: 'H01-QA',
        evidence_secondary_type: 'identity_document_check',
        evidence_secondary_ref: 'H02-QA',
        dual_approval_verified: true,
        legacy_unverified_approval: false,
        mfa_reenroll_eligible: false,
        mfa_reenroll_ineligible_reason: 'homologation_fixture',
        requires_owner_mfa_reenroll: true,
        notes: 'Ensaio homologacao H01',
        created_at: '2026-12-10T12:00:00Z',
      },
      {
        id: REC_PENDING_ID,
        organization_id: null,
        target_user_id: USER_ID,
        account_tier: 'platform_master',
        recovery_kind: 'mfa_reset_review',
        status: 'approved_awaiting_owner_mfa',
        evidence_primary_type: 'signed_ticket_authority',
        evidence_primary_ref: 'TICKET-REAL-1',
        evidence_secondary_type: 'identity_document_check',
        evidence_secondary_ref: 'DOC-REAL-2',
        dual_approval_verified: true,
        legacy_unverified_approval: false,
        mfa_reenroll_eligible: false,
        mfa_reenroll_ineligible_reason: 'already_used',
        mfa_authorization_id: AUTH_PENDING_RESET,
        mfa_authorization_status: 'authorized',
        old_factors_reset_status: 'pending_admin_reset',
        requires_owner_mfa_reenroll: true,
        notes: 'Recuperação com fator antigo ainda ativo',
        created_at: '2026-12-16T12:00:00Z',
      },
    ]

    render(<MasterPrivacyOpsPanel client={client} />)
    expect(await screen.findByText(/homologação\/ensaio QA/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Liberar recadastramento MFA' })).not.toBeInTheDocument()

    const resetBtn = screen.getByRole('button', { name: 'Remover fator antigo (Auth Admin)' })
    fireEvent.click(resetBtn)

    await waitFor(() => {
      expect(client.functions.invoke).toHaveBeenCalledWith('mfa-recovery-reset', {
        body: { authorization_id: AUTH_PENDING_RESET },
      })
    })
  })

  it('offers audited reconciliation for interrupted in_progress resets (R1-03) and blocks legacy_unclassified / multi-org rows (R1-04/R1-05)', async () => {
    const AUTH_STUCK = '88888888-8888-4888-8888-888888888888'
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'read_master_operational_security_overview') {
        return {
          data: {
            operational_owner: 'Michael',
            probe_interval_target_minutes: 5,
            continuous_monitoring_active: false,
            external_legal_notice_automated: false,
            failed_jobs_24h: 0,
            open_incidents: 0,
            critical_incidents: 0,
            overdue_24h_notifications: 0,
            pending_recovery_reviews: 0,
            revoked_compromised_accounts: 0,
            latest_backup_verification: {
              verification_status: 'target_unproven',
              backup_rotation_days: 35,
              rpo_target_hours: 24,
              rto_target_hours: 8,
            },
            latest_health_probe: {
              status: 'unconfigured',
              continuous_monitoring_active: false,
              probe_interval_target_minutes: 5,
            },
          },
          error: null,
        }
      }
      if (fn === 'list_backup_restore_verifications') return { data: [], error: null }
      if (fn === 'list_access_recovery_requests') return { data: recoveriesFixture, error: null }
      if (fn === 'list_operational_incidents') return { data: [], error: null }
      if (fn === 'reconcile_mfa_recovery_factor_reset_idempotent') {
        return {
          data: {
            authorization_id: AUTH_STUCK,
            authorization_status: 'authorized',
            previous_reset_status: 'in_progress',
            old_factors_reset_status: 'completed',
            outcome: 'reconciled_completed',
            observed_deleted_factor_count: 1,
            remaining_verified_old_factors: 0,
            remaining_active_aal2_sessions: 0,
            sessions_revocation_verified: true,
            reconciled_by: MASTER2_ID,
            reconciled_at: '2026-12-16T18:10:00Z',
          },
          error: null,
        }
      }
      return { data: { ok: true }, error: null }
    })

    recoveriesFixture = [
      {
        id: REC_LEGACY_ID,
        organization_id: ORG_ID,
        target_user_id: USER_ID,
        account_tier: 'tenant_admin',
        recovery_kind: 'mfa_reset_review',
        status: 'approved_awaiting_owner_mfa',
        operational_purpose: 'legacy_unclassified',
        evidence_primary_type: 'signed_ticket_authority',
        evidence_primary_ref: 'HIST-1',
        evidence_secondary_type: 'identity_document_check',
        evidence_secondary_ref: 'HIST-2',
        dual_approval_verified: true,
        legacy_unverified_approval: false,
        mfa_reenroll_eligible: false,
        mfa_reenroll_ineligible_reason: 'unclassified_historical_record',
        requires_owner_mfa_reenroll: true,
        notes: 'Registro histórico sem classificação',
        created_at: '2026-12-15T12:00:00Z',
      },
      {
        id: '99999999-9999-4999-8999-999999999999',
        organization_id: ORG_ID,
        target_user_id: USER_ID,
        account_tier: 'tenant_admin',
        recovery_kind: 'mfa_reset_review',
        status: 'approved_awaiting_owner_mfa',
        operational_purpose: 'production_recovery',
        evidence_primary_type: 'signed_ticket_authority',
        evidence_primary_ref: 'MULTI-1',
        evidence_secondary_type: 'identity_document_check',
        evidence_secondary_ref: 'MULTI-2',
        dual_approval_verified: true,
        legacy_unverified_approval: false,
        mfa_reenroll_eligible: false,
        mfa_reenroll_ineligible_reason: 'multi_org_identity_blocked',
        requires_owner_mfa_reenroll: true,
        notes: 'Identidade multi-org bloqueada',
        created_at: '2026-12-16T12:00:00Z',
      },
      {
        id: REC_PENDING_ID,
        organization_id: null,
        target_user_id: USER_ID,
        account_tier: 'platform_master',
        recovery_kind: 'mfa_reset_review',
        status: 'approved_awaiting_owner_mfa',
        operational_purpose: 'production_recovery',
        evidence_primary_type: 'signed_ticket_authority',
        evidence_primary_ref: 'STUCK-1',
        evidence_secondary_type: 'identity_document_check',
        evidence_secondary_ref: 'STUCK-2',
        dual_approval_verified: true,
        legacy_unverified_approval: false,
        mfa_reenroll_eligible: false,
        mfa_reenroll_ineligible_reason: 'already_used',
        mfa_authorization_id: AUTH_STUCK,
        mfa_authorization_status: 'authorized',
        old_factors_reset_status: 'in_progress',
        requires_owner_mfa_reenroll: true,
        notes: 'Recuperação interrompida em in_progress',
        created_at: '2026-12-16T12:00:00Z',
      },
    ]

    render(<MasterPrivacyOpsPanel client={client} />)
    expect(await screen.findByText(/legacy_unclassified/i)).toBeInTheDocument()
    expect(screen.getByText(/múltiplas organizações/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Liberar recadastramento MFA' })).not.toBeInTheDocument()

    const reconcileBtn = screen.getByRole('button', { name: 'Reconciliar reset MFA' })
    fireEvent.click(reconcileBtn)

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith(
        'reconcile_mfa_recovery_factor_reset_idempotent',
        expect.objectContaining({
          p_authorization_id: AUTH_STUCK,
        }),
      )
    })
    expect(await screen.findByRole('status')).toHaveTextContent(/Reconciliação concluída/i)
  })
})
