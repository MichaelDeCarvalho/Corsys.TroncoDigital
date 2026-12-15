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
    client = { rpc: rpcMock, auth: { getUser: getUserMock } } as unknown as SupabaseClient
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
    fireEvent.change(screen.getByLabelText(/Referência evidência 1/), { target: { value: 'TICKET-42' } })
    fireEvent.change(screen.getByLabelText('Justificativa sanitizada'), { target: { value: 'Validação inicial + chamado formal' } })
    fireEvent.click(screen.getByRole('button', { name: 'Registrar solicitação de recuperação' }))

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith(
        'register_privileged_recovery_decision_idempotent',
        expect.objectContaining({
          p_target_user_id: USER_ID,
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
        decision: 'approved_awaiting_owner_mfa' as unknown as 'pending_dual_evidence',
        evidencePrimaryType: 'signed_ticket_authority',
        evidencePrimaryRef: 'TICKET-99',
        notes: 'Tentativa unilateral bloqueada',
      }),
    ).rejects.toThrow(/Aprovação unilateral não é permitida/i)
    expect(rpcMock).not.toHaveBeenCalledWith('register_privileged_recovery_decision_idempotent', expect.anything())
  })
})
