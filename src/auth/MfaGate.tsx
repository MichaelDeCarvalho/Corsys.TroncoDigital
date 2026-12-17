import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  authorizationScopeTag,
  buildSafeTotpQrDataUrl,
  buildScopedTotpFriendlyName,
  completeMyMfaEnrollment,
  formatAuthorizationExpiration,
  formatManualTotpSecret,
  isUnverifiedFactorOwnedByAuthorization,
  normalizeManualTotpSecret,
  readMyMfaEnrollmentStatus,
  type MyMfaEnrollmentStatus,
} from '../lib/mfa-enrollment'
import { generateM05IdempotencyKey } from '../lib/privacy-portability'

type GateState =
  | 'checking'
  | 'ready'
  | 'challenge'
  | 'pending_admin_factor_reset'
  | 'enrollment_offer'
  | 'enrollment_active'
  | 'enrollment_server_confirm'
  | 'unauthorized_recovery'
  | 'error'

interface EnrollmentDraft {
  factorId: string
  qrDataUrl: string
  manualSecretFormatted: string
  manualSecretRaw: string
}

interface PendingServerCompletion {
  authorizationId: string
  factorId: string
  flow: 'initial_provisioning' | 'authorized_recovery'
}

interface FactorRecord {
  id: string
  factor_type?: string
  status?: string
  friendly_name?: string | null
}

function extractTotpFactors(data: unknown): { verified: FactorRecord[]; unverified: FactorRecord[] } {
  const obj = (data ?? {}) as { all?: FactorRecord[]; totp?: FactorRecord[] }
  const seen = new Map<string, FactorRecord>()

  for (const item of obj.all ?? []) {
    if (item && typeof item.id === 'string' && (!item.factor_type || item.factor_type === 'totp')) {
      seen.set(item.id, item)
    }
  }
  for (const item of obj.totp ?? []) {
    if (item && typeof item.id === 'string' && !seen.has(item.id)) {
      seen.set(item.id, { ...item, factor_type: item.factor_type ?? 'totp' })
    }
  }

  const allTotp = Array.from(seen.values())
  return {
    verified: allTotp.filter(f => f.status === 'verified'),
    unverified: allTotp.filter(f => f.status === 'unverified'),
  }
}

function isAuthorizationExpiredNow(status: MyMfaEnrollmentStatus | null): boolean {
  if (!status?.enrollment_authorized || !status.authorization_expires_at) return true
  const expiresMs = Date.parse(status.authorization_expires_at)
  return !Number.isFinite(expiresMs) || expiresMs <= Date.now()
}

function isPendingAdminFactorReset(status: MyMfaEnrollmentStatus | null): boolean {
  return Boolean(
    status?.enrollment_authorized
    && status.authorization_flow === 'authorized_recovery'
    && !isAuthorizationExpiredNow(status)
    && status.old_factors_reset_required,
  )
}

function accountRequiresServerCompletion(status: MyMfaEnrollmentStatus): boolean {
  const staffPending = status.is_platform_staff && status.staff_mfa_status !== 'enrolled'
  const tenantPending = Boolean(status.is_tenant_privileged_mfa && status.tenant_mfa_status !== 'enrolled')
  const standaloneAuthorized = !status.is_platform_staff && !status.is_tenant_privileged_mfa && status.enrollment_authorized
  return staffPending || tenantPending || standaloneAuthorized
}

function pickCompletionFactor(
  verified: FactorRecord[],
  authorizationId: string,
  trackedFactorId: string | null,
): FactorRecord | null {
  if (!verified.length) return null
  if (trackedFactorId) {
    const exact = verified.find(f => f.id === trackedFactorId)
    if (exact) return exact
  }
  const tag = authorizationScopeTag(authorizationId)
  const tagged = verified.find(f => typeof f.friendly_name === 'string' && f.friendly_name.toLowerCase().includes(tag))
  return tagged ?? verified[0]
}

// Presentation boundary: Master RPCs and PostgreSQL policies remain authoritative for AAL2,
// factor-to-session binding, and MFA enrollment governance enforcement.
export function MfaGate({ client, children, onSignOut }: {
  client: SupabaseClient; children: ReactNode; onSignOut: () => void
}) {
  const [state, setState] = useState<GateState>('checking')
  const [factors, setFactors] = useState<{ id: string; label: string }[]>([])
  const [factorId, setFactorId] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [copiedSecret, setCopiedSecret] = useState(false)
  const [pending, setPending] = useState(false)
  const [retry, setRetry] = useState(0)
  const [enrollmentStatus, setEnrollmentStatus] = useState<MyMfaEnrollmentStatus | null>(null)
  const [enrollmentDraft, setEnrollmentDraft] = useState<EnrollmentDraft | null>(null)
  const [pendingCompletion, setPendingCompletion] = useState<PendingServerCompletion | null>(null)

  const locked = useRef(false)
  const mounted = useRef(false)
  const completionKeyRef = useRef<{ binding: string; key: string } | null>(null)
  const inFlightFactorIdRef = useRef<string | null>(null)

  function clearSensitiveEnrollmentState() {
    setEnrollmentDraft(null)
    setCode('')
    setCopiedSecret(false)
  }

  function getOrCreateCompletionIdempotencyKey(authorizationId: string, verifiedFactorId: string): string {
    const binding = `${authorizationId}:${verifiedFactorId}`
    if (completionKeyRef.current && completionKeyRef.current.binding === binding) {
      return completionKeyRef.current.key
    }
    const key = generateM05IdempotencyKey('mfa-enroll-done')
    completionKeyRef.current = { binding, key }
    return key
  }

  function routeToVerifiedChallenge(verified: FactorRecord[], infoMessage?: string) {
    const available = verified.map((f, index) => ({
      id: f.id,
      label: f.friendly_name || `Autenticador ${index + 1}`,
    }))
    setFactors(available)
    setFactorId(available[0].id)
    if (infoMessage) setNotice(infoMessage)
    setState('challenge')
  }

  useEffect(() => {
    mounted.current = true
    let active = true
    setState('checking')
    setError('')
    setNotice('')
    clearSensitiveEnrollmentState()
    setPendingCompletion(null)

    async function check() {
      try {
        const assurance = await client.auth.mfa.getAuthenticatorAssuranceLevel()
        if (assurance.error || !assurance.data) throw Error('Assurance unavailable')
        if (!active) return

        const { currentLevel, nextLevel } = assurance.data

        // Consult authoritative server-side enrollment & binding policy first
        const status = await readMyMfaEnrollmentStatus(client)
        if (!active) return
        setEnrollmentStatus(status)

        // MFA-04: Authorized recovery where lost verified factor still awaits administrative removal
        if (isPendingAdminFactorReset(status)) {
          setState('pending_admin_factor_reset')
          return
        }

        // Existing verified TOTP factor requires ADR-0037 challenge before opening workspace
        if (currentLevel !== 'aal2' && nextLevel === 'aal2') {
          const result = await client.auth.mfa.listFactors()
          if (result.error || !result.data) throw Error('Factor listing unavailable')
          const { verified } = extractTotpFactors(result.data)
          if (!verified.length) throw Error('Verified TOTP unavailable')
          if (active) {
            routeToVerifiedChallenge(verified)
          }
          return
        }

        if (currentLevel === 'aal2') {
          // MFA-02: Session AAL2 authenticated with an unbound/unauthorized factor must fail closed
          if (status.session_factor_bound === false) {
            setState('unauthorized_recovery')
            return
          }

          if (!accountRequiresServerCompletion(status)) {
            setState('ready')
            return
          }

          if (status.enrollment_authorized && status.authorization_id && status.authorization_flow && !isAuthorizationExpiredNow(status)) {
            const listed = await client.auth.mfa.listFactors()
            if (listed.error || !listed.data) throw Error('Factor listing unavailable')
            const { verified } = extractTotpFactors(listed.data)
            const candidate = pickCompletionFactor(verified, status.authorization_id, inFlightFactorIdRef.current)
            if (!candidate) {
              if (active) setState('unauthorized_recovery')
              return
            }
            if (active) {
              setPendingCompletion({
                authorizationId: status.authorization_id,
                factorId: candidate.id,
                flow: status.authorization_flow,
              })
              setState('enrollment_server_confirm')
            }
            return
          }

          // Fail-closed: AAL2 session without server-approved completion cannot bypass pending_initial_enrollment / recovery_pending_reenroll
          if (active) setState('unauthorized_recovery')
          return
        }

        // currentLevel === 'aal1' and nextLevel !== 'aal2'
        if (
          !status.is_platform_staff
          && !status.is_tenant_privileged_mfa
          && !status.mfa_required
          && !status.enrollment_authorized
        ) {
          setState('ready')
          return
        }

        if (status.enrollment_authorized && status.authorization_id && status.authorization_flow && !isAuthorizationExpiredNow(status)) {
          // Defense in depth: verify no verified TOTP factor already exists before offering enrollment
          const listed = await client.auth.mfa.listFactors()
          if (listed.error || !listed.data) throw Error('Factor listing unavailable')
          const { verified } = extractTotpFactors(listed.data)
          if (verified.length > 0) {
            if (active) {
              if (status.authorization_flow === 'authorized_recovery' && status.old_factors_reset_status === 'pending_admin_reset') {
                setState('pending_admin_factor_reset')
              } else {
                routeToVerifiedChallenge(verified)
              }
            }
            return
          }
          if (active) setState('enrollment_offer')
          return
        }

        if (active) setState('unauthorized_recovery')
      } catch {
        if (active) setState('error')
      }
    }

    void check()
    return () => {
      active = false
      mounted.current = false
      completionKeyRef.current = null
    }
  }, [client, retry])

  async function submitChallenge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked.current || !/^\d{6}$/.test(code) || !factors.some(f => f.id === factorId)) return
    locked.current = true
    setPending(true)
    setError('')
    const verificationCode = code
    setCode('')
    try {
      const result = await client.auth.mfa.challengeAndVerify({ factorId, code: verificationCode })
      if (result.error) throw result.error
      const assurance = await client.auth.mfa.getAuthenticatorAssuranceLevel()
      if (assurance.error || assurance.data?.currentLevel !== 'aal2') throw Error('MFA not confirmed')

      const status = await readMyMfaEnrollmentStatus(client)
      if (!mounted.current) return
      setEnrollmentStatus(status)

      if (status.session_factor_bound === false) {
        setState('unauthorized_recovery')
        return
      }

      if (isPendingAdminFactorReset(status)) {
        setState('pending_admin_factor_reset')
        return
      }

      if (accountRequiresServerCompletion(status)) {
        if (status.enrollment_authorized && status.authorization_id && status.authorization_flow && !isAuthorizationExpiredNow(status)) {
          setPendingCompletion({
            authorizationId: status.authorization_id,
            factorId,
            flow: status.authorization_flow,
          })
          setState('enrollment_server_confirm')
        } else {
          setState('unauthorized_recovery')
        }
        return
      }

      setState('ready')
    } catch {
      if (mounted.current) {
        setError('Não foi possível confirmar o código. Use o código atual do seu autenticador e tente novamente.')
      }
    } finally {
      locked.current = false
      if (mounted.current) setPending(false)
    }
  }

  async function startEnrollment() {
    if (locked.current) return
    if (
      !enrollmentStatus
      || !enrollmentStatus.authorization_id
      || !enrollmentStatus.authorization_flow
      || isAuthorizationExpiredNow(enrollmentStatus)
    ) {
      setEnrollmentStatus(prev => (prev ? { ...prev, enrollment_authorized: false, authorization_expired: true } : prev))
      setState('unauthorized_recovery')
      return
    }
    if (isPendingAdminFactorReset(enrollmentStatus)) {
      setState('pending_admin_factor_reset')
      return
    }

    const authorizationId = enrollmentStatus.authorization_id
    const flow = enrollmentStatus.authorization_flow
    let factorCreated = false

    locked.current = true
    setPending(true)
    setError('')
    setNotice('')
    try {
      const listed = await client.auth.mfa.listFactors()
      if (listed.error || !listed.data) throw Error('Factor inspection failed')
      const { verified, unverified } = extractTotpFactors(listed.data)

      // Never replace or unenroll an existing verified factor from an AAL1 session
      if (verified.length > 0) {
        if (mounted.current) {
          routeToVerifiedChallenge(verified)
        }
        return
      }

      // MFA-07: Clean up ONLY abandoned incomplete (unverified) factors belonging to THIS authorization
      const ownedUnverified = unverified.filter(stale =>
        isUnverifiedFactorOwnedByAuthorization(stale, authorizationId, inFlightFactorIdRef.current),
      )

      for (const stale of ownedUnverified) {
        // Re-check immediately before unenroll to protect against concurrent verification on another device
        const recheck = await client.auth.mfa.listFactors()
        if (recheck.error || !recheck.data) throw Error('Factor recheck failed')
        const currentFactors = extractTotpFactors(recheck.data)
        if (currentFactors.verified.length > 0) {
          if (mounted.current) {
            routeToVerifiedChallenge(
              currentFactors.verified,
              'Um autenticador foi concluído recentemente em outro dispositivo. Confirme o código para continuar.',
            )
          }
          return
        }
        const stillUnverified = currentFactors.unverified.find(f => f.id === stale.id)
        if (!stillUnverified) continue

        const removed = await client.auth.mfa.unenroll({ factorId: stale.id })
        if (removed.error) {
          // Uncertain response: inspect real server factor state before deciding
          const afterErr = await client.auth.mfa.listFactors().catch(() => null)
          const inspected = afterErr?.data ? extractTotpFactors(afterErr.data) : null
          if (inspected && inspected.verified.length > 0) {
            if (mounted.current) {
              routeToVerifiedChallenge(
                inspected.verified,
                'Um autenticador já está verificado nesta conta. Informe o código para validar a sessão.',
              )
            }
            return
          }
          if (inspected && !inspected.unverified.some(f => f.id === stale.id)) {
            continue
          }
          throw removed.error
        }
        if (inFlightFactorIdRef.current === stale.id) {
          inFlightFactorIdRef.current = null
        }
      }

      const friendlyName = buildScopedTotpFriendlyName(flow, authorizationId)

      const enrolled = await client.auth.mfa.enroll({
        factorType: 'totp',
        issuer: 'Corsys Tronco Digital',
        friendlyName,
      })
      if (enrolled.error || !enrolled.data?.id) throw Error('Enrollment failed')
      inFlightFactorIdRef.current = enrolled.data.id
      factorCreated = true
      if (!enrolled.data.totp?.qr_code || !enrolled.data.totp?.secret) throw Error('Enrollment payload invalid')

      const qrDataUrl = buildSafeTotpQrDataUrl(enrolled.data.totp.qr_code)
      const manualSecretRaw = normalizeManualTotpSecret(enrolled.data.totp.secret)
      const manualSecretFormatted = formatManualTotpSecret(manualSecretRaw)

      if (mounted.current) {
        setEnrollmentDraft({
          factorId: enrolled.data.id,
          qrDataUrl,
          manualSecretFormatted,
          manualSecretRaw,
        })
        setCode('')
        setCopiedSecret(false)
        setState('enrollment_active')
      }
    } catch {
      if (mounted.current) {
        setError(factorCreated
          ? 'O cadastro foi iniciado, mas não foi possível preparar o QR Code com segurança. Tente iniciar novamente. Se persistir, contate o suporte.'
          : 'Não foi possível iniciar o cadastro do autenticador. Tente novamente. Se persistir, contate o suporte.')
      }
    } finally {
      locked.current = false
      if (mounted.current) setPending(false)
    }
  }

  async function cancelEnrollment() {
    if (locked.current || !enrollmentDraft) return
    locked.current = true
    setPending(true)
    setError('')
    const factorToRemove = enrollmentDraft.factorId
    clearSensitiveEnrollmentState()
    try {
      // MFA-07: Re-inspect before removing so a concurrently verified factor is NEVER unenrolled
      const listed = await client.auth.mfa.listFactors()
      if (listed.error || !listed.data) throw Error('Factor inspection failed')
      const { verified, unverified } = extractTotpFactors(listed.data)

      if (verified.some(f => f.id === factorToRemove) || verified.length > 0) {
        if (mounted.current) {
          routeToVerifiedChallenge(
            verified,
            'Este autenticador já foi verificado e não foi removido. Confirme o código para continuar.',
          )
        }
        return
      }

      if (!unverified.some(f => f.id === factorToRemove)) {
        inFlightFactorIdRef.current = null
        if (mounted.current) {
          setNotice('Cadastro cancelado. Nenhum autenticador pendente permaneceu ativo.')
          setState('enrollment_offer')
        }
        return
      }

      const removed = await client.auth.mfa.unenroll({ factorId: factorToRemove })
      if (removed.error) {
        const recheck = await client.auth.mfa.listFactors().catch(() => null)
        const inspected = recheck?.data ? extractTotpFactors(recheck.data) : null
        if (inspected && inspected.verified.length > 0) {
          if (mounted.current) {
            routeToVerifiedChallenge(
              inspected.verified,
              'O autenticador já foi verificado e permanece ativo. Confirme o código para continuar.',
            )
          }
          return
        }
        if (inspected && !inspected.unverified.some(f => f.id === factorToRemove)) {
          inFlightFactorIdRef.current = null
          if (mounted.current) {
            setNotice('Cadastro cancelado. Nenhum autenticador foi ativado nesta tentativa.')
            setState('enrollment_offer')
          }
          return
        }
        throw removed.error
      }

      if (inFlightFactorIdRef.current === factorToRemove) {
        inFlightFactorIdRef.current = null
      }
      if (mounted.current) {
        setNotice('Cadastro cancelado. Nenhum autenticador foi ativado nesta tentativa.')
        setState('enrollment_offer')
      }
    } catch {
      if (mounted.current) {
        setError('Não foi possível confirmar a remoção do cadastro incompleto agora. Verifique novamente antes de tentar outra configuração.')
        setState('enrollment_offer')
      }
    } finally {
      locked.current = false
      if (mounted.current) setPending(false)
    }
  }

  async function copyManualSecret() {
    if (!enrollmentDraft || !navigator.clipboard?.writeText) {
      setNotice('Selecione e copie a chave manual exibida acima diretamente no seu dispositivo.')
      return
    }
    try {
      await navigator.clipboard.writeText(enrollmentDraft.manualSecretRaw)
      if (mounted.current) {
        setCopiedSecret(true)
        setNotice('Chave manual copiada. Cole no aplicativo autenticador e digite o código de 6 dígitos.')
      }
    } catch {
      if (mounted.current) {
        setNotice('Não foi possível copiar automaticamente. Selecione a chave manual exibida acima.')
      }
    }
  }

  async function submitEnrollmentVerification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked.current || !enrollmentDraft || !enrollmentStatus?.authorization_id || !enrollmentStatus.authorization_flow) {
      return
    }
    if (!/^\d{6}$/.test(code)) return
    if (isAuthorizationExpiredNow(enrollmentStatus)) {
      clearSensitiveEnrollmentState()
      setEnrollmentStatus(prev => (prev ? { ...prev, enrollment_authorized: false, authorization_expired: true } : prev))
      setState('unauthorized_recovery')
      return
    }

    locked.current = true
    setPending(true)
    setError('')
    setNotice('')
    const verificationCode = code
    const activeFactorId = enrollmentDraft.factorId
    const authorizationId = enrollmentStatus.authorization_id
    const flow = enrollmentStatus.authorization_flow
    setCode('')

    try {
      const verified = await client.auth.mfa.challengeAndVerify({
        factorId: activeFactorId,
        code: verificationCode,
      })
      if (verified.error) {
        if (mounted.current) {
          setError('Código incorreto ou expirado. Aguarde o código atual de 6 dígitos no seu aplicativo autenticador e tente novamente.')
        }
        return
      }

      const assurance = await client.auth.mfa.getAuthenticatorAssuranceLevel()
      if (assurance.error || assurance.data?.currentLevel !== 'aal2') {
        if (mounted.current) {
          setError('Não foi possível confirmar o nível de garantia AAL2 da sessão. Tente novamente.')
        }
        return
      }

      // Wipe TOTP QR and manual secret immediately after AAL2 is confirmed
      clearSensitiveEnrollmentState()

      try {
        const idempotencyKey = getOrCreateCompletionIdempotencyKey(authorizationId, activeFactorId)
        await completeMyMfaEnrollment(client, {
          authorizationId,
          factorId: activeFactorId,
          idempotencyKey,
        })
        completionKeyRef.current = null
        inFlightFactorIdRef.current = null
        if (mounted.current) {
          setPendingCompletion(null)
          setState('ready')
        }
      } catch {
        if (mounted.current) {
          setPendingCompletion({
            authorizationId,
            factorId: activeFactorId,
            flow,
          })
          setError('O autenticador foi validado em AAL2, mas houve falha de comunicação ao registrar a conclusão no servidor. Confirme novamente abaixo.')
          setState('enrollment_server_confirm')
        }
      }
    } catch {
      if (mounted.current) {
        setError('Falha de comunicação ao validar o código do autenticador. Verifique sua conexão e tente novamente.')
      }
    } finally {
      locked.current = false
      if (mounted.current) setPending(false)
    }
  }

  async function retryServerCompletion() {
    if (locked.current || !pendingCompletion) return
    locked.current = true
    setPending(true)
    setError('')
    try {
      const assurance = await client.auth.mfa.getAuthenticatorAssuranceLevel()
      if (assurance.error || assurance.data?.currentLevel !== 'aal2') {
        throw Error('AAL2 unavailable')
      }
      const idempotencyKey = getOrCreateCompletionIdempotencyKey(
        pendingCompletion.authorizationId,
        pendingCompletion.factorId,
      )
      await completeMyMfaEnrollment(client, {
        authorizationId: pendingCompletion.authorizationId,
        factorId: pendingCompletion.factorId,
        idempotencyKey,
      })
      completionKeyRef.current = null
      inFlightFactorIdRef.current = null
      if (mounted.current) {
        setPendingCompletion(null)
        setState('ready')
      }
    } catch {
      if (mounted.current) {
        setError('Não foi possível concluir o registro no servidor. Verifique se a autorização ainda está válida e tente novamente.')
      }
    } finally {
      locked.current = false
      if (mounted.current) setPending(false)
    }
  }

  function handleSignOut() {
    clearSensitiveEnrollmentState()
    setPendingCompletion(null)
    completionKeyRef.current = null
    inFlightFactorIdRef.current = null
    onSignOut()
  }

  if (state === 'ready') return children

  const isRecoveryFlow = enrollmentStatus?.authorization_flow === 'authorized_recovery'
    || pendingCompletion?.flow === 'authorized_recovery'

  return (
    <main className="session-screen">
      <section className="panel mfa-panel" aria-label="Verificação em duas etapas">
        <h1>
          {state === 'enrollment_offer' || state === 'enrollment_active' || state === 'enrollment_server_confirm'
            ? (isRecoveryFlow ? 'Recadastrar autenticador' : 'Cadastrar autenticador')
            : state === 'pending_admin_factor_reset'
              ? 'Remoção administrativa pendente'
              : state === 'unauthorized_recovery'
                ? 'Autenticador obrigatório'
                : 'Verificação em duas etapas'}
        </h1>

        {state === 'checking' && (
          <p role="status">Verificando autenticação…</p>
        )}

        {state === 'error' && (
          <>
            <p role="alert" className="message error">
              Não foi possível verificar sua autenticação em duas etapas.
            </p>
            <div className="mfa-actions">
              <button
                type="button"
                className="primary"
                disabled={pending}
                onClick={() => setRetry(value => value + 1)}
              >
                Tentar novamente
              </button>
            </div>
          </>
        )}

        {state === 'pending_admin_factor_reset' && (
          <>
            <p className="eyebrow">Recuperação com dupla aprovação verificada</p>
            <p role="alert" className="message error">
              Ainda existe um autenticador antigo vinculado à sua conta. Por segurança, o fator anterior não pode ser removido em sessão AAL1.
            </p>
            <p className="subtle">
              Solicite a um operador MASTER ativo em sessão AAL2 que conclua a etapa de remoção administrativa do fator anterior
              (via Auth Admin) no painel de Privacidade e Segurança. Assim que a remoção for confirmada, clique abaixo para iniciar o cadastro do novo autenticador.
            </p>
            <div className="mfa-actions">
              <button
                type="button"
                className="primary"
                disabled={pending}
                onClick={() => setRetry(value => value + 1)}
              >
                Verificar remoção do fator antigo
              </button>
            </div>
          </>
        )}

        {state === 'challenge' && (
          <>
            <p>Digite o código de seis números do autenticador já cadastrado na sua conta.</p>
            {notice && <p role="status" className="message">{notice}</p>}
            <form onSubmit={submitChallenge} aria-label="Confirmar MFA">
              {factors.length > 1 && (
                <>
                  <label htmlFor="mfa-factor">Autenticador</label>
                  <select
                    id="mfa-factor"
                    value={factorId}
                    disabled={pending}
                    onChange={e => setFactorId(e.target.value)}
                  >
                    {factors.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
                  </select>
                </>
              )}
              <label htmlFor="mfa-code">Código do autenticador</label>
              <input
                id="mfa-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                value={code}
                onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                disabled={pending}
                required
              />
              {error && <p role="alert" className="message error">{error}</p>}
              <div className="mfa-actions">
                <button type="submit" className="primary" disabled={pending || code.length !== 6}>
                  {pending ? 'Confirmando…' : 'Confirmar código'}
                </button>
              </div>
            </form>
            <details className="mfa-help">
              <summary>Perdeu acesso ao autenticador?</summary>
              <p>
                Por segurança, um autenticador ativo não pode ser removido ou substituído unilateralmente nesta tela.
                Solicite a recuperação formal à governança da plataforma: dois operadores MASTER ativos em sessões AAL2
                distintas devem aprovar a recuperação, remover administrativamente o fator anterior e liberar uma autorização temporária vinculada à sua conta.
              </p>
            </details>
          </>
        )}

        {state === 'enrollment_offer' && enrollmentStatus && (
          <>
            <p className="eyebrow">
              {isRecoveryFlow ? 'Recuperação com dupla aprovação verificada' : 'Provisionamento inicial autorizado'}
            </p>
            <p>
              {isRecoveryFlow
                ? 'Sua recuperação de acesso foi aprovada formalmente. Cadastre um novo aplicativo autenticador (TOTP) para restabelecer o acesso em AAL2.'
                : 'Sua conta operacional exige verificação em duas etapas (TOTP). Configure seu aplicativo autenticador para concluir o primeiro acesso.'}
            </p>
            {enrollmentStatus.authorization_expires_at && (
              <p className="subtle">
                Autorização válida até {formatAuthorizationExpiration(enrollmentStatus.authorization_expires_at)}.
              </p>
            )}
            {notice && <p role="status" className="message">{notice}</p>}
            {error && <p role="alert" className="message error">{error}</p>}
            <div className="mfa-actions">
              <button
                type="button"
                className="primary"
                disabled={pending}
                onClick={() => { void startEnrollment() }}
              >
                {pending ? 'Preparando autenticador…' : 'Iniciar configuração do autenticador'}
              </button>
            </div>
          </>
        )}

        {state === 'enrollment_active' && enrollmentDraft && (
          <>
            <p className="eyebrow">
              {isRecoveryFlow ? 'Recadastramento autorizado de MFA' : 'Cadastro inicial de MFA'}
            </p>
            <p>
              Escaneie o QR Code abaixo no seu aplicativo autenticador (Google Authenticator, Authy, 1Password ou equivalente).
              Se estiver usando o mesmo celular, copie a chave manual.
            </p>

            <div className="mfa-qr-frame">
              <img
                src={enrollmentDraft.qrDataUrl}
                alt="QR Code privado para configurar o aplicativo autenticador"
                width={208}
                height={208}
              />
            </div>

            <div className="mfa-secret-box">
              <span className="subtle">Chave de configuração manual (uso exclusivo e privado)</span>
              <code data-testid="mfa-manual-secret">{enrollmentDraft.manualSecretFormatted}</code>
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => { void copyManualSecret() }}
              >
                {copiedSecret ? 'Chave copiada' : 'Copiar chave manual'}
              </button>
            </div>

            {notice && <p role="status" className="message">{notice}</p>}

            <form onSubmit={submitEnrollmentVerification} aria-label="Confirmar cadastro MFA">
              <label htmlFor="mfa-enroll-code">Código de 6 dígitos gerado pelo autenticador</label>
              <input
                id="mfa-enroll-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                value={code}
                onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                disabled={pending}
                required
              />
              {error && <p role="alert" className="message error">{error}</p>}
              <div className="mfa-actions">
                <button type="submit" className="primary" disabled={pending || code.length !== 6}>
                  {pending ? 'Validando…' : 'Ativar autenticador'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={pending}
                  onClick={() => { void cancelEnrollment() }}
                >
                  Cancelar cadastro
                </button>
              </div>
            </form>
          </>
        )}

        {state === 'enrollment_server_confirm' && (
          <>
            <p>
              Seu autenticador foi confirmado na sessão (AAL2). Falta apenas concluir o registro da autorização no servidor para liberar o acesso.
            </p>
            {error && <p role="alert" className="message error">{error}</p>}
            <div className="mfa-actions">
              <button
                type="button"
                className="primary"
                disabled={pending}
                onClick={() => { void retryServerCompletion() }}
              >
                {pending ? 'Confirmando…' : 'Confirmar conclusão no servidor'}
              </button>
            </div>
          </>
        )}

        {state === 'unauthorized_recovery' && (
          <>
            <p role="alert" className="message error">
              {enrollmentStatus?.session_factor_bound === false
                ? 'O autenticador utilizado nesta sessão não corresponde ao fator autorizado pela governança da plataforma.'
                : enrollmentStatus?.authorization_expired
                  ? 'Sua autorização temporária de cadastramento de autenticador expirou. Solicite uma nova liberação formal.'
                  : 'Sua conta exige autenticador em duas etapas (AAL2), mas não há autorização ativa para cadastrar ou substituir o fator neste momento.'}
            </p>
            <p className="subtle">
              A ausência de autenticador ou o cadastro de fator fora do fluxo governado não libera acesso. Caso tenha perdido seu dispositivo ou esteja no primeiro acesso operacional,
              solicite à governança MASTER a aprovação formal (com dupla aprovação AAL2 em casos de recuperação) e a emissão da autorização vinculada à sua conta.
            </p>
            <div className="mfa-actions">
              <button
                type="button"
                className="primary"
                disabled={pending}
                onClick={() => setRetry(value => value + 1)}
              >
                Verificar autorização novamente
              </button>
            </div>
          </>
        )}

        <div className="mfa-footer">
          <button type="button" className="secondary" disabled={pending} onClick={handleSignOut}>
            Sair
          </button>
        </div>
      </section>
    </main>
  )
}
