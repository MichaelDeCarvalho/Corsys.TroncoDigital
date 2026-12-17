import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MfaGate } from './MfaGate'
import { errorMonitor } from '../lib/error-monitor'
import type { MyMfaEnrollmentStatus } from '../lib/mfa-enrollment'

const AUTH_ID = '11111111-1111-4111-8111-111111111111'
const REC_ID = '22222222-2222-4222-8222-222222222222'
const NEW_FACTOR_ID = '33333333-3333-4333-8333-333333333333'
const STALE_FACTOR_ID = '44444444-4444-4444-8444-444444444444'
const FUTURE_ISO = '2099-01-01T12:00:00.000Z'
const PAST_ISO = '2020-01-01T12:00:00.000Z'
const SAMPLE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10H0z" fill="#000"/></svg>'
const SAMPLE_SECRET = 'JBSWY3DPEHPK3PXP'

const REGULAR_TENANT_STATUS: MyMfaEnrollmentStatus = {
  is_platform_staff: false,
  mfa_required: false,
  staff_mfa_status: 'not_applicable',
  enrollment_authorized: false,
  authorization_expired: false,
  authorization_id: null,
  authorization_flow: null,
  authorization_expires_at: null,
  recovery_request_id: null,
}

const ENROLLED_MASTER_STATUS: MyMfaEnrollmentStatus = {
  is_platform_staff: true,
  mfa_required: true,
  staff_mfa_status: 'enrolled',
  enrollment_authorized: false,
  authorization_expired: false,
  authorization_id: null,
  authorization_flow: null,
  authorization_expires_at: null,
  recovery_request_id: null,
}

const INITIAL_PROVISIONING_STATUS: MyMfaEnrollmentStatus = {
  is_platform_staff: true,
  mfa_required: true,
  staff_mfa_status: 'pending_initial_enrollment',
  enrollment_authorized: true,
  authorization_expired: false,
  authorization_id: AUTH_ID,
  authorization_flow: 'initial_provisioning',
  authorization_expires_at: FUTURE_ISO,
  recovery_request_id: null,
}

const AUTHORIZED_RECOVERY_STATUS: MyMfaEnrollmentStatus = {
  is_platform_staff: true,
  mfa_required: true,
  staff_mfa_status: 'recovery_pending_reenroll',
  enrollment_authorized: true,
  authorization_expired: false,
  authorization_id: AUTH_ID,
  authorization_flow: 'authorized_recovery',
  authorization_expires_at: FUTURE_ISO,
  recovery_request_id: REC_ID,
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function setup(options: {
  currentLevel?: string
  nextLevel?: string
  status?: MyMfaEnrollmentStatus
  totp?: { id: string; status: string; friendly_name?: string }[]
  all?: { id: string; factor_type?: string; status: string; friendly_name?: string }[]
} = {}) {
  const currentLevel = options.currentLevel ?? 'aal1'
  const nextLevel = options.nextLevel ?? 'aal2'
  const status = options.status ?? ENROLLED_MASTER_STATUS
  const verifiedTotp = options.totp ?? [{ id: 'existing-factor', status: 'verified' }]
  const allFactors = options.all ?? verifiedTotp.map(f => ({ ...f, factor_type: 'totp' }))

  const mfa = {
    getAuthenticatorAssuranceLevel: vi.fn().mockResolvedValue({ data: { currentLevel, nextLevel }, error: null }),
    listFactors: vi.fn().mockResolvedValue({ data: { totp: verifiedTotp, all: allFactors }, error: null }),
    enroll: vi.fn().mockResolvedValue({
      data: {
        id: NEW_FACTOR_ID,
        type: 'totp',
        totp: {
          qr_code: `data:image/svg+xml;utf-8,${SAMPLE_SVG}`,
          secret: SAMPLE_SECRET,
          uri: `otpauth://totp/Corsys?secret=${SAMPLE_SECRET}`,
        },
      },
      error: null,
    }),
    unenroll: vi.fn().mockResolvedValue({ data: { id: NEW_FACTOR_ID }, error: null }),
    challengeAndVerify: vi.fn().mockResolvedValue({ data: {}, error: null }),
  }

  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: null | { message: string } }> => {
    if (fn === 'read_my_mfa_enrollment_status') {
      return { data: status, error: null }
    }
    if (fn === 'complete_my_mfa_enrollment_idempotent') {
      return {
        data: {
          authorization_id: args?.p_authorization_id,
          flow_kind: status.authorization_flow ?? 'initial_provisioning',
          status: 'completed',
          completed_factor_id: args?.p_factor_id,
          completed_auth_aal: 'aal2',
          completed_at: '2026-12-16T12:00:00Z',
          staff_mfa_status: 'enrolled',
        },
        error: null,
      }
    }
    return { data: null, error: null }
  })

  const client = { auth: { mfa }, rpc } as unknown as SupabaseClient
  const onSignOut = vi.fn()
  const view = render(
    <MfaGate client={client} onSignOut={onSignOut}>
      <p>Workspace autorizado</p>
    </MfaGate>,
  )
  return { mfa, rpc, onSignOut, ...view }
}

describe('MfaGate (ADR-0037 challenge preservation + SEC-V35-MFA-ENROLL-001)', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    errorMonitor.clear()
  })

  it('preserves ADR-0037 existing TOTP challenge and confirms AAL2 before opening workspace', async () => {
    const { mfa } = setup({ currentLevel: 'aal1', nextLevel: 'aal2', status: ENROLLED_MASTER_STATUS })
    const input = await screen.findByLabelText('Código do autenticador')
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()
    expect(screen.getByText('Perdeu acesso ao autenticador?')).toBeInTheDocument()

    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null })
    fireEvent.change(input, { target: { value: '123456' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Confirmar MFA' }))
    await screen.findByText('Workspace autorizado')
    expect(mfa.challengeAndVerify).toHaveBeenCalledWith({ factorId: 'existing-factor', code: '123456' })
    expect(mfa.enroll).not.toHaveBeenCalled()
    expect(mfa.unenroll).not.toHaveBeenCalled()
  })

  it('retains the challenge and clears the code after rejection', async () => {
    const { mfa } = setup()
    mfa.challengeAndVerify.mockResolvedValue({ error: { message: 'rejected' } } as never)
    const input = await screen.findByLabelText('Código do autenticador')
    fireEvent.change(input, { target: { value: '123456' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Confirmar MFA' }))
    await screen.findByRole('alert')
    expect(input).toHaveValue('')
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()
  })

  it('does not open the workspace if verification returns success without AAL2', async () => {
    setup()
    fireEvent.change(await screen.findByLabelText('Código do autenticador'), { target: { value: '123456' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Confirmar MFA' }))
    await screen.findByRole('alert')
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()
  })

  it('fails closed when assurance or factor lookup fails', async () => {
    const { mfa } = setup()
    mfa.listFactors.mockRejectedValue(new Error('offline'))
    await screen.findByRole('alert')
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()
  })

  it('preserves zero regression for regular tenant users (aal1/aal1) and already-enrolled MASTER (aal2/aal2)', async () => {
    const tenant = setup({ currentLevel: 'aal1', nextLevel: 'aal1', status: REGULAR_TENANT_STATUS })
    await screen.findByText('Workspace autorizado')
    expect(tenant.mfa.listFactors).not.toHaveBeenCalled()
    expect(tenant.mfa.enroll).not.toHaveBeenCalled()
    tenant.unmount()

    const master = setup({ currentLevel: 'aal2', nextLevel: 'aal2', status: ENROLLED_MASTER_STATUS })
    await screen.findByText('Workspace autorizado')
    expect(master.mfa.listFactors).not.toHaveBeenCalled()
    expect(master.mfa.enroll).not.toHaveBeenCalled()
  })

  it('allows local sign out without changing MFA factors', async () => {
    const { onSignOut, mfa } = setup()
    await screen.findByLabelText('Código do autenticador')
    fireEvent.click(screen.getByRole('button', { name: 'Sair' }))
    expect(onSignOut).toHaveBeenCalledTimes(1)
    expect(mfa.unenroll).not.toHaveBeenCalled()
  })

  it('completes authorized initial provisioning with local SVG QR, manual key, 6-digit TOTP, AAL2 confirmation, and zero secret persistence', async () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { mfa, rpc } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
      status: INITIAL_PROVISIONING_STATUS,
      totp: [],
      all: [],
    })

    expect(await screen.findByRole('heading', { name: 'Cadastrar autenticador' })).toBeInTheDocument()
    expect(screen.getByText(/Provisionamento inicial autorizado/i)).toBeInTheDocument()
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Iniciar configuração do autenticador' }))

    const qrImg = await screen.findByAltText('QR Code privado para configurar o aplicativo autenticador')
    expect(qrImg.getAttribute('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,/)
    expect(screen.getByTestId('mfa-manual-secret')).toHaveTextContent('JBSW Y3DP EHPK 3PXP')

    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null })
    fireEvent.change(screen.getByLabelText('Código de 6 dígitos gerado pelo autenticador'), { target: { value: '654321' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Confirmar cadastro MFA' }))

    await screen.findByText('Workspace autorizado')

    expect(mfa.enroll).toHaveBeenCalledWith({
      factorType: 'totp',
      issuer: 'Corsys Tronco Digital',
      friendlyName: 'Corsys Tronco Digital [auth:11111111]',
    })
    expect(mfa.challengeAndVerify).toHaveBeenCalledWith({ factorId: NEW_FACTOR_ID, code: '654321' })
    expect(rpc).toHaveBeenCalledWith(
      'complete_my_mfa_enrollment_idempotent',
      expect.objectContaining({
        p_authorization_id: AUTH_ID,
        p_factor_id: NEW_FACTOR_ID,
      }),
    )

    // Verify ZERO secret, QR, URI, or OTP persisted or logged anywhere
    expect(JSON.stringify(localStorage)).not.toContain(SAMPLE_SECRET)
    expect(JSON.stringify(sessionStorage)).not.toContain(SAMPLE_SECRET)
    expect(JSON.stringify(errorMonitor.getReports())).not.toContain(SAMPLE_SECRET)
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(SAMPLE_SECRET)
    expect(JSON.stringify(rpc.mock.calls)).not.toContain('654321')
    expect(JSON.stringify(rpc.mock.calls)).not.toContain('otpauth://')
    expect(screen.queryByTestId('mfa-manual-secret')).not.toBeInTheDocument()

    consoleLogSpy.mockRestore()
    consoleErrorSpy.mockRestore()
  })

  it('completes authorized recovery re-enrollment distinctly after dual-approved recovery', async () => {
    const { mfa, rpc } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
      status: AUTHORIZED_RECOVERY_STATUS,
      totp: [],
      all: [],
    })

    expect(await screen.findByRole('heading', { name: 'Recadastrar autenticador' })).toBeInTheDocument()
    expect(screen.getByText(/Recuperação com dupla aprovação verificada/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Iniciar configuração do autenticador' }))
    await screen.findByTestId('mfa-manual-secret')

    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null })
    fireEvent.change(screen.getByLabelText('Código de 6 dígitos gerado pelo autenticador'), { target: { value: '777888' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Confirmar cadastro MFA' }))

    await screen.findByText('Workspace autorizado')
    expect(mfa.enroll).toHaveBeenCalledWith({
      factorType: 'totp',
      issuer: 'Corsys Tronco Digital',
      friendlyName: 'Corsys Tronco Digital (Recuperação) [auth:11111111]',
    })
    expect(rpc).toHaveBeenCalledWith(
      'complete_my_mfa_enrollment_idempotent',
      expect.objectContaining({ p_authorization_id: AUTH_ID, p_factor_id: NEW_FACTOR_ID }),
    )
  })

  it('blocks unauthorized recovery or missing factor on MFA-required account (fail-closed)', async () => {
    const { mfa } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
      status: ENROLLED_MASTER_STATUS, // no active authorization!
      totp: [],
      all: [],
    })

    expect(await screen.findByRole('heading', { name: 'Autenticador obrigatório' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/não há autorização ativa/i)
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()
    expect(mfa.enroll).not.toHaveBeenCalled()
  })

  it('blocks expired authorization and refuses enrollment', async () => {
    const { mfa } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
      status: {
        ...AUTHORIZED_RECOVERY_STATUS,
        authorization_expires_at: PAST_ISO,
      },
      totp: [],
      all: [],
    })

    expect(await screen.findByRole('heading', { name: 'Autenticador obrigatório' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/expirou/i)
    expect(mfa.enroll).not.toHaveBeenCalled()
  })

  it('preserves existing verified factor and routes to challenge instead of enrolling or unenrolling', async () => {
    const { mfa } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
      status: AUTHORIZED_RECOVERY_STATUS,
      totp: [{ id: 'verified-existing', status: 'verified', friendly_name: 'Chave atual' }],
      all: [{ id: 'verified-existing', factor_type: 'totp', status: 'verified', friendly_name: 'Chave atual' }],
    })

    expect(await screen.findByLabelText('Código do autenticador')).toBeInTheDocument()
    expect(mfa.enroll).not.toHaveBeenCalled()
    expect(mfa.unenroll).not.toHaveBeenCalled()
  })

  it('rejects incorrect 6-digit code during enrollment, clears input, and keeps setup screen', async () => {
    const { mfa, rpc } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
      status: INITIAL_PROVISIONING_STATUS,
      totp: [],
      all: [],
    })
    mfa.challengeAndVerify.mockResolvedValue({ data: null, error: { message: 'invalid_code' } } as never)

    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar configuração do autenticador' }))
    const input = await screen.findByLabelText('Código de 6 dígitos gerado pelo autenticador')
    fireEvent.change(input, { target: { value: '000000' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Confirmar cadastro MFA' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/Código incorreto ou expirado/i)
    expect(input).toHaveValue('')
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()
    expect(rpc).not.toHaveBeenCalledWith('complete_my_mfa_enrollment_idempotent', expect.anything())
  })

  it('blocks workspace if challengeAndVerify succeeds during enrollment but assurance check fails or stays AAL1', async () => {
    const { mfa, rpc } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
      status: INITIAL_PROVISIONING_STATUS,
      totp: [],
      all: [],
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar configuração do autenticador' }))
    const input = await screen.findByLabelText('Código de 6 dígitos gerado pelo autenticador')
    // Keep assurance at aal1
    fireEvent.change(input, { target: { value: '123456' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Confirmar cadastro MFA' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/nível de garantia AAL2/i)
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()
    expect(rpc).not.toHaveBeenCalledWith('complete_my_mfa_enrollment_idempotent', expect.anything())

    // Also test assurance lookup rejection
    mfa.getAuthenticatorAssuranceLevel.mockRejectedValueOnce(new Error('network'))
    fireEvent.change(input, { target: { value: '123456' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Confirmar cadastro MFA' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Falha de comunicação/i)
  })

  it('cleans up ONLY authorization-owned unverified TOTP factors, leaves foreign unverified untouched, and cancels safely (MFA-07)', async () => {
    const FOREIGN_UNVERIFIED_ID = '55555555-5555-4555-8555-555555555555'
    const { mfa } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
      status: INITIAL_PROVISIONING_STATUS,
      totp: [],
      all: [
        { id: STALE_FACTOR_ID, factor_type: 'totp', status: 'unverified', friendly_name: 'Corsys Tronco Digital [auth:11111111]' },
        { id: FOREIGN_UNVERIFIED_ID, factor_type: 'totp', status: 'unverified', friendly_name: 'Outro dispositivo [auth:99999999]' },
      ],
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar configuração do autenticador' }))
    await screen.findByTestId('mfa-manual-secret')

    expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: STALE_FACTOR_ID })
    expect(mfa.unenroll).not.toHaveBeenCalledWith({ factorId: FOREIGN_UNVERIFIED_ID })
    expect(mfa.enroll).toHaveBeenCalledTimes(1)

    // Before canceling, listFactors returns the newly created unverified draft
    mfa.listFactors.mockResolvedValueOnce({
      data: {
        totp: [],
        all: [{ id: NEW_FACTOR_ID, factor_type: 'totp', status: 'unverified', friendly_name: 'Corsys Tronco Digital [auth:11111111]' }],
      },
      error: null,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar cadastro' }))
    await screen.findByRole('status')
    expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: NEW_FACTOR_ID })
    expect(screen.queryByTestId('mfa-manual-secret')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Iniciar configuração do autenticador' })).toBeInTheDocument()
  })

  it('aborts unenroll on cancel if factor was verified concurrently on another device (MFA-07)', async () => {
    const { mfa } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
      status: INITIAL_PROVISIONING_STATUS,
      totp: [],
      all: [],
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar configuração do autenticador' }))
    await screen.findByTestId('mfa-manual-secret')

    // Simulate another device verifying NEW_FACTOR_ID right before cancel clicks
    mfa.listFactors.mockResolvedValueOnce({
      data: {
        totp: [{ id: NEW_FACTOR_ID, status: 'verified', friendly_name: 'Corsys Tronco Digital [auth:11111111]' }],
        all: [{ id: NEW_FACTOR_ID, factor_type: 'totp', status: 'verified', friendly_name: 'Corsys Tronco Digital [auth:11111111]' }],
      },
      error: null,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar cadastro' }))

    expect(await screen.findByLabelText('Código do autenticador')).toBeInTheDocument()
    expect(mfa.unenroll).not.toHaveBeenCalled()
  })

  it('blocks enrollment and shows pending administrative removal screen when old verified factor still exists in recovery (MFA-04)', async () => {
    const { mfa } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal2',
      status: {
        ...AUTHORIZED_RECOVERY_STATUS,
        old_factors_reset_required: true,
        old_factors_reset_status: 'pending_admin_reset',
      },
      totp: [{ id: 'lost-verified-factor', status: 'verified', friendly_name: 'Celular perdido' }],
    })

    expect(await screen.findByRole('heading', { name: 'Remoção administrativa pendente' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/não pode ser removido em sessão AAL1/i)
    expect(mfa.unenroll).not.toHaveBeenCalled()
    expect(mfa.enroll).not.toHaveBeenCalled()
  })

  it('fails closed when AAL2 session uses an unauthorized/unbound factor (MFA-02)', async () => {
    setup({
      currentLevel: 'aal2',
      nextLevel: 'aal2',
      status: {
        ...ENROLLED_MASTER_STATUS,
        session_factor_bound: false,
      },
    })

    expect(await screen.findByRole('heading', { name: 'Autenticador obrigatório' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/não corresponde ao fator autorizado/i)
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()
  })

  it('blocks tenant_admin in recovery_pending_reenroll until server completion (MFA-05)', async () => {
    setup({
      currentLevel: 'aal2',
      nextLevel: 'aal2',
      status: {
        ...REGULAR_TENANT_STATUS,
        is_tenant_privileged_mfa: true,
        tenant_mfa_status: 'recovery_pending_reenroll',
        mfa_required: true,
        enrollment_authorized: false,
      },
    })

    expect(await screen.findByRole('heading', { name: 'Autenticador obrigatório' })).toBeInTheDocument()
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()
  })

  it('guards against concurrent submissions during enrollment verification', async () => {
    const pendingVerify = deferred<{ data: Record<string, never>; error: null }>()
    const { mfa } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
      status: INITIAL_PROVISIONING_STATUS,
      totp: [],
      all: [],
    })
    mfa.challengeAndVerify.mockReturnValue(pendingVerify.promise)

    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar configuração do autenticador' }))
    const input = await screen.findByLabelText('Código de 6 dígitos gerado pelo autenticador')
    fireEvent.change(input, { target: { value: '123456' } })

    const form = screen.getByRole('form', { name: 'Confirmar cadastro MFA' })
    fireEvent.submit(form)
    fireEvent.submit(form)

    expect(mfa.challengeAndVerify).toHaveBeenCalledTimes(1)
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null })
    await act(async () => {
      pendingVerify.resolve({ data: {}, error: null })
      await pendingVerify.promise
    })
    await screen.findByText('Workspace autorizado')
  })

  it('recovers cleanly from transient server-completion network failure reusing the same idempotency key', async () => {
    const { mfa, rpc } = setup({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
      status: AUTHORIZED_RECOVERY_STATUS,
      totp: [],
      all: [],
    })

    let completionAttempts = 0
    rpc.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'read_my_mfa_enrollment_status') return { data: AUTHORIZED_RECOVERY_STATUS, error: null }
      if (fn === 'complete_my_mfa_enrollment_idempotent') {
        completionAttempts += 1
        if (completionAttempts === 1) {
          return { data: null, error: { message: 'Failed to fetch' } }
        }
        return {
          data: {
            authorization_id: args?.p_authorization_id,
            flow_kind: 'authorized_recovery',
            status: 'completed',
            completed_factor_id: args?.p_factor_id,
            completed_auth_aal: 'aal2',
            completed_at: '2026-12-16T12:00:00Z',
            staff_mfa_status: 'enrolled',
          },
          error: null,
        }
      }
      return { data: null, error: null }
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar configuração do autenticador' }))
    const input = await screen.findByLabelText('Código de 6 dígitos gerado pelo autenticador')
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null })
    fireEvent.change(input, { target: { value: '246810' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Confirmar cadastro MFA' }))

    const retryBtn = await screen.findByRole('button', { name: 'Confirmar conclusão no servidor' })
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()
    expect(screen.queryByTestId('mfa-manual-secret')).not.toBeInTheDocument()

    fireEvent.click(retryBtn)
    await screen.findByText('Workspace autorizado')

    const completionCalls = rpc.mock.calls.filter(c => c[0] === 'complete_my_mfa_enrollment_idempotent')
    expect(completionCalls).toHaveLength(2)
    expect(completionCalls[0][1]?.p_idempotency_key).toBe(completionCalls[1][1]?.p_idempotency_key)
    expect(mfa.enroll).toHaveBeenCalledTimes(1)
  })

  it('blocks AAL2 session if platform_staff is still pending enrollment without server authorization (anti-bypass)', async () => {
    setup({
      currentLevel: 'aal2',
      nextLevel: 'aal2',
      status: {
        ...ENROLLED_MASTER_STATUS,
        staff_mfa_status: 'recovery_pending_reenroll',
        enrollment_authorized: false,
      },
    })

    expect(await screen.findByRole('heading', { name: 'Autenticador obrigatório' })).toBeInTheDocument()
    expect(screen.queryByText('Workspace autorizado')).not.toBeInTheDocument()
  })

  it('fails closed when server status RPC fails due to network error and supports retry', async () => {
    const rpc = vi.fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ data: REGULAR_TENANT_STATUS, error: null })
    const mfa = {
      getAuthenticatorAssuranceLevel: vi.fn().mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal1' }, error: null }),
    }

    render(
      <MfaGate
        client={{ auth: { mfa }, rpc } as unknown as SupabaseClient}
        onSignOut={vi.fn()}
      >
        <p>Workspace pós-retry</p>
      </MfaGate>,
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(/Não foi possível verificar/i)
    expect(screen.queryByText('Workspace pós-retry')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(screen.getByText('Workspace pós-retry')).toBeInTheDocument())
  })
})
