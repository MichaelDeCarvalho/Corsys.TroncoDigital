import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { MasterOperations } from './MasterOperations'

describe('MasterOperations (view-master-operacao)', () => {
  let mockClient: any

  const mockJobs = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      organization_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      job_type: 'generate_invoice',
      status: 'succeeded',
      attempts: 1,
      max_attempts: 3,
      idempotency_key: 'job-key-2026-09',
      correlation_id: 'corr-1',
      last_error_code: null,
      created_at: '2026-09-01T00:00:00Z',
      locked_at: null,
      completed_at: '2026-09-01T00:02:00Z',
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      organization_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      job_type: 'evaluate_dunning',
      status: 'failed',
      attempts: 3,
      max_attempts: 3,
      idempotency_key: 'dunning-2026-09-05',
      correlation_id: 'corr-2',
      last_error_code: 'EMAIL_PROVIDER_UNAVAILABLE',
      created_at: '2026-09-05T08:00:00Z',
      locked_at: null,
      completed_at: null,
    },
  ]

  beforeEach(() => {
    mockClient = {
      from: vi.fn((table: string) => {
        if (table === 'v_saas_support_ticket_metrics') {
          return {
            select: vi.fn(() => ({
              order: vi.fn(() => ({
                order: vi.fn(() => ({
                  range: vi.fn(() => ({
                    abortSignal: vi.fn().mockResolvedValue({ data: [], error: null }),
                  })),
                })),
              })),
            })),
          }
        }
        if (table === 'saas_jobs') {
          const filters: Record<string,string> = {}
          const query: any = {
            select: vi.fn(() => query),
            eq: vi.fn((field:string,value:string) => { filters[field] = value; return query }),
            or: vi.fn(() => query),
            order: vi.fn(() => query),
            limit: vi.fn(() => query),
            abortSignal: vi.fn(async () => ({
              data: mockJobs.filter(item => Object.entries(filters)
                .every(([field,value]) => String((item as Record<string, unknown>)[field]) === value)),
              error: null,
            })),
          }
          return query
        }
        return {}
      }),
    }
  })

  it('renders operational tabs with tickets as default', async () => {
    render(<MasterOperations client={mockClient} />)

    expect(screen.getByText('Operação e Suporte Master')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Chamados/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Saúde \/ Jobs/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Sessões de Suporte/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Equipe e Segurança/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Auditoria Master/i })).toBeInTheDocument()
  })

  it('navigates to health/jobs tab and renders async jobs from server', async () => {
    render(<MasterOperations client={mockClient} />)

    fireEvent.click(screen.getByRole('tab', { name: /Saúde \/ Jobs/i }))

    await waitFor(() => {
      expect(screen.getByText(/Fila de Tarefas Assíncronas/i)).toBeInTheDocument()
      expect(within(screen.getByRole('table')).getByText('generate_invoice')).toBeInTheDocument()
      expect(within(screen.getByRole('table')).getByText('evaluate_dunning')).toBeInTheDocument()
      expect(screen.getByText('EMAIL_PROVIDER_UNAVAILABLE')).toBeInTheDocument()
      const summaryStrip = screen.getByLabelText('Resumo operacional de jobs')
      expect(within(summaryStrip).getByText('Exibidos na página')).toBeInTheDocument()
      expect(within(summaryStrip).getByText('Falhas na página')).toBeInTheDocument()
    })
  })

  it('applies status, type and organization filters without exposing payloads or mutation controls', async () => {
    render(<MasterOperations client={mockClient} />)
    fireEvent.click(screen.getByRole('tab', { name: /Saúde.*Jobs/i }))
    await waitFor(() => expect(within(screen.getByRole('table')).getByText('generate_invoice')).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText('Filtrar status'), {target:{value:'failed'}})
    fireEvent.change(screen.getByLabelText('Filtrar tipo de job'), {target:{value:'evaluate_dunning'}})
    fireEvent.change(screen.getByLabelText('Filtrar Loja por UUID'), {target:{value:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}})
    fireEvent.click(screen.getByRole('button',{name:'Aplicar filtros'}))
    await waitFor(() => {
      const table = within(screen.getByRole('table'))
      expect(table.getByText('evaluate_dunning')).toBeInTheDocument()
      expect(table.queryByText('generate_invoice')).not.toBeInTheDocument()
    })
    expect(screen.queryByText('job-key-2026-09')).not.toBeInTheDocument()
    expect(screen.queryByRole('button',{name:/reprocessar|retry/i})).not.toBeInTheDocument()
  })

  it('displays security boundary notice on support sessions tab', () => {
    render(<MasterOperations client={mockClient} />)

    fireEvent.click(screen.getByRole('tab', { name: /Sessões de Suporte/i }))

    expect(screen.getByText(/Boundary de Segurança e Imutabilidade Financeira/i)).toBeInTheDocument()
    expect(screen.getByText(/somente leitura \(read_only\)/i)).toBeInTheDocument()
  })

  it('switches to Privacidade e Segurança tab and renders M05 Master governance panel', () => {
    render(<MasterOperations client={mockClient} />)
    fireEvent.click(screen.getByRole('tab', { name: /Privacidade e Segurança/i }))
    expect(screen.getByTestId('master-privacy-ops-panel')).toBeInTheDocument()
    expect(screen.getByText(/Privacidade, Backups, Recuperação e Incidentes/i)).toBeInTheDocument()
  })

  it('provisions operator and manages initial_provisioning MFA authorization in Equipe e Segurança tab (MFA-06)', async () => {
    const NEW_OP_ID = '33333333-3333-4333-8333-333333333333'
    const ENROLLED_OP_ID = '44444444-4444-4444-8444-444444444444'
    const ACTIVE_AUTH_ID = '55555555-5555-4555-8555-555555555555'
    const CALLER_ID = '66666666-6666-4666-8666-666666666666'

    const rpc = vi.fn(async (fn: string) => {
      if (fn === 'list_platform_staff_mfa_governance') {
        return {
          data: [
            {
              user_id: NEW_OP_ID,
              role: 'SUPPORT',
              active: true,
              mfa_enrollment_status: 'pending_initial_enrollment',
              mfa_enrolled_at: null,
              mfa_recovery_request_id: null,
              has_bound_verified_factor: false,
              active_authorization: null,
              created_at: '2026-12-16T12:00:00Z',
            },
            {
              user_id: ENROLLED_OP_ID,
              role: 'MASTER',
              active: true,
              mfa_enrollment_status: 'recovery_pending_reenroll',
              mfa_enrolled_at: null,
              mfa_recovery_request_id: null,
              has_bound_verified_factor: false,
              active_authorization: {
                id: ACTIVE_AUTH_ID,
                flow_kind: 'authorized_recovery',
                expires_at: '2099-01-01T12:00:00Z',
                old_factors_reset_status: 'not_needed',
              },
              created_at: '2026-12-15T12:00:00Z',
            },
          ],
          error: null,
        }
      }
      return { data: { ok: true }, error: null }
    })

    const teamClient = {
      ...mockClient,
      rpc,
      auth: { getUser: vi.fn(async () => ({ data: { user: { id: CALLER_ID } }, error: null })) },
    }

    render(<MasterOperations client={teamClient} />)
    fireEvent.click(screen.getByRole('tab', { name: /Equipe e Segurança/i }))

    expect(await screen.findByText(NEW_OP_ID)).toBeInTheDocument()

    // Provision a new operator
    fireEvent.change(screen.getByLabelText('UUID do usuário (Auth)'), { target: { value: NEW_OP_ID } })
    fireEvent.change(screen.getByLabelText('Justificativa sanitizada'), { target: { value: 'Admissão de operador suporte' } })
    fireEvent.click(screen.getByRole('button', { name: /Provisionar operador/i }))

    await waitFor(() => {
      expect(rpc).toHaveBeenCalledWith(
        'provision_platform_staff_idempotent',
        expect.objectContaining({
          p_target_user_id: NEW_OP_ID,
          p_role: 'SUPPORT',
          p_notes: 'Admissão de operador suporte',
        }),
      )
    })

    // The RPC invocation alone does not mean the mutation and team reload finished.
    // Wait for the success feedback and the refreshed, enabled action before clicking.
    expect(await screen.findByText(/Operador provisionado em estado seguro/)).toBeInTheDocument()
    await waitFor(() => {
      expect(rpc.mock.calls.filter(([fn]) => fn === 'list_platform_staff_mfa_governance')).toHaveLength(2)
      expect(screen.getByRole('button', { name: 'Autorizar cadastramento inicial MFA' })).toBeEnabled()
    })

    // Authorize initial_provisioning MFA
    fireEvent.click(screen.getByRole('button', { name: 'Autorizar cadastramento inicial MFA' }))
    expect(screen.getByTestId('mfa-initial-authorize-form')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Justificativa sanitizada do provisionamento inicial'), {
      target: { value: 'Primeiro acesso operacional autorizado' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar autorização inicial' }))

    await waitFor(() => {
      expect(rpc).toHaveBeenCalledWith(
        'authorize_mfa_enrollment_idempotent',
        expect.objectContaining({
          p_target_user_id: NEW_OP_ID,
          p_flow_kind: 'initial_provisioning',
          p_recovery_request_id: null,
          p_notes: 'Primeiro acesso operacional autorizado',
        }),
      )
    })

    expect(await screen.findByText(/Autorização temporária de cadastramento inicial de MFA emitida/)).toBeInTheDocument()
    await waitFor(() => {
      expect(rpc.mock.calls.filter(([fn]) => fn === 'list_platform_staff_mfa_governance')).toHaveLength(3)
      expect(screen.getByRole('button', { name: 'Revogar autorização MFA' })).toBeEnabled()
    })

    // Revoke active authorization
    fireEvent.click(screen.getByRole('button', { name: 'Revogar autorização MFA' }))
    expect(screen.getByTestId('mfa-revoke-auth-form')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Motivo sanitizado da revogação'), {
      target: { value: 'Cancelamento preventivo da janela MFA' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar revogação' }))

    await waitFor(() => {
      expect(rpc).toHaveBeenCalledWith(
        'revoke_mfa_enrollment_authorization_idempotent',
        expect.objectContaining({
          p_authorization_id: ACTIVE_AUTH_ID,
          p_reason: 'Cancelamento preventivo da janela MFA',
        }),
      )
    })
    expect(await screen.findByText(/Autorização de cadastramento MFA revogada com auditoria/)).toBeInTheDocument()
    await waitFor(() => {
      expect(rpc.mock.calls.filter(([fn]) => fn === 'list_platform_staff_mfa_governance')).toHaveLength(4)
      expect(screen.queryByText('Consultando equipe operacional…')).not.toBeInTheDocument()
      expect(screen.queryByTestId('mfa-revoke-auth-form')).not.toBeInTheDocument()
    })
  })
})
