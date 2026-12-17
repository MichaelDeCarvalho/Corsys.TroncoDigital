import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Database, ShieldAlert, KeyRound, Activity, RefreshCw } from 'lucide-react'
import {
  listAccessRecoveryRequests,
  listBackupRestoreVerifications,
  listOperationalIncidents,
  readMasterOperationalSecurityOverview,
  recordBackupRestoreVerification,
  recordOperationalIncident,
  registerPrivilegedRecoveryDecision,
  reviewPrivilegedRecoveryRequest,
  revokeCompromisedTenantAccess,
  updateOperationalIncidentStatus,
  type AccessRecoveryRequestRow,
  type BackupRestoreVerificationRow,
  type OperationalIncidentRow,
  type OperationalSecurityOverview,
} from '../lib/master-operations-m05'
import {
  authorizeMfaEnrollment,
  describeRecoveryIneligibleReason,
  executeMfaRecoveryFactorReset,
  reconcileMfaRecoveryFactorReset,
} from '../lib/mfa-enrollment'

export function MasterPrivacyOpsPanel({ client }: { client: SupabaseClient }) {
  const [loading, setLoading] = useState(false)
  const [busyAction, setBusyAction] = useState('')
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')

  const [overview, setOverview] = useState<OperationalSecurityOverview | null>(null)
  const [backups, setBackups] = useState<BackupRestoreVerificationRow[]>([])
  const [recoveries, setRecoveries] = useState<AccessRecoveryRequestRow[]>([])
  const [incidents, setIncidents] = useState<OperationalIncidentRow[]>([])

  // D04 backup verification form
  const [trialScope, setTrialScope] = useState<BackupRestoreVerificationRow['trial_scope']>('disposable_selective_tenant_restore')
  const [targetEnv, setTargetEnv] = useState('disposable-pg17-trial')
  const [sourceLabel, setSourceLabel] = useState('qa-fictional-fixture-snapshot')
  const [rotationDays, setRotationDays] = useState('35')
  const [isolationPassed, setIsolationPassed] = useState(true)
  const [reintroBlocked, setReintroBlocked] = useState(true)
  const [verStatus, setVerStatus] = useState<BackupRestoreVerificationRow['verification_status']>('target_unproven')
  const [evidenceSummary, setEvidenceSummary] = useState('')

  // D05 privileged recovery Stage 1 (initial request by 1st MASTER AAL2)
  const [currentUserId, setCurrentUserId] = useState<string | null>(null)
  const [recOrgId, setRecOrgId] = useState('')
  const [recTargetUser, setRecTargetUser] = useState('')
  const [recTier, setRecTier] = useState<AccessRecoveryRequestRow['account_tier']>('tenant_admin')
  const [recDecision, setRecDecision] = useState<'pending_dual_evidence' | 'rejected'>('pending_dual_evidence')
  const [recPurpose, setRecPurpose] = useState<'' | 'production_recovery' | 'qa_homologation_fixture'>('')
  const [recEv1Type] = useState('signed_ticket_authority')
  const [recEv1Ref, setRecEv1Ref] = useState('')
  const [recNotes, setRecNotes] = useState('')

  // D05 privileged recovery Stage 2 (independent 2nd MASTER AAL2 review)
  const [selectedRecoveryId, setSelectedRecoveryId] = useState<string | null>(null)
  const [rev2Decision, setRev2Decision] = useState<'approved_awaiting_owner_mfa' | 'rejected'>('approved_awaiting_owner_mfa')
  const [rev2Ev2Type, setRev2Ev2Type] = useState('identity_document_check')
  const [rev2Ev2Ref, setRev2Ev2Ref] = useState('')
  const [rev2Notes, setRev2Notes] = useState('')

  // SEC-V35-MFA-ENROLL-001 authorized recovery MFA enrollment release
  const [mfaAuthRecoveryId, setMfaAuthRecoveryId] = useState<string | null>(null)
  const [mfaAuthHours, setMfaAuthHours] = useState('24')
  const [mfaAuthNotes, setMfaAuthNotes] = useState('')

  // D05 revocation form
  const [revOrgId, setRevOrgId] = useState('')
  const [revUserId, setRevUserId] = useState('')
  const [revReason, setRevReason] = useState('')

  // D06 incident form
  const [incOrgId, setIncOrgId] = useState('')
  const [incSeverity, setIncSeverity] = useState<OperationalIncidentRow['severity']>('high')
  const [incCategory, setIncCategory] = useState<OperationalIncidentRow['category']>('auth_authz')
  const [incEscalation, setIncEscalation] = useState<OperationalIncidentRow['escalation_level']>('L2_engineering')
  const [incTitle, setIncTitle] = useState('')
  const [incSummary, setIncSummary] = useState('')

  const loadAll = useCallback(async () => {
    if (typeof client?.rpc !== 'function') return
    setLoading(true)
    setError('')
    try {
      const [ov, bkp, rec, inc] = await Promise.all([
        readMasterOperationalSecurityOverview(client),
        listBackupRestoreVerifications(client),
        listAccessRecoveryRequests(client),
        listOperationalIncidents(client),
      ])
      setOverview(ov)
      setBackups(bkp)
      setRecoveries(rec)
      setIncidents(inc)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível consultar o painel M05 Master (requer MASTER AAL2).')
    } finally {
      setLoading(false)
    }
  }, [client])

  useEffect(() => {
    void loadAll()
    if (typeof client?.auth?.getUser === 'function') {
      void client.auth.getUser().then(res => {
        setCurrentUserId(res?.data?.user?.id ?? null)
      }).catch(() => {
        setCurrentUserId(null)
      })
    }
  }, [client, loadAll])

  async function handleRecordBackup(event: FormEvent) {
    event.preventDefault()
    if (busyAction) return
    setBusyAction('bkp')
    setError('')
    setFeedback('')
    try {
      await recordBackupRestoreVerification(client, {
        trialScope,
        targetEnvLabel: targetEnv,
        sourceLabel,
        observedRpoHours: verStatus === 'verified_disposable' ? 1 : null,
        observedRtoMinutes: verStatus === 'verified_disposable' ? 12 : null,
        backupRotationDays: Number(rotationDays) || 35,
        selectiveTenantIsolationPassed: isolationPassed,
        deletedDataReintroductionBlocked: reintroBlocked,
        verificationStatus: verStatus,
        evidenceSummary,
      })
      setEvidenceSummary('')
      setFeedback('Evidência de backup/restore descartável registrada na trilha Master.')
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao registrar verificação de backup.')
    } finally {
      setBusyAction('')
    }
  }

  async function handleRecoveryDecision(event: FormEvent) {
    event.preventDefault()
    if (busyAction) return
    setBusyAction('rec')
    setError('')
    setFeedback('')
    try {
      if (!recPurpose) throw new Error('Selecione a finalidade operacional da solicitação.')
      await registerPrivilegedRecoveryDecision(client, {
        operationalPurpose: recPurpose,
        organizationId: recOrgId.trim() || null,
        targetUserId: recTargetUser,
        accountTier: recTier,
        recoveryKind: 'privileged_recovery',
        decision: recDecision,
        evidencePrimaryType: recEv1Type,
        evidencePrimaryRef: recEv1Ref,
        notes: recNotes,
      })
      setRecEv1Ref('')
      setRecNotes('')
      setRecPurpose('')
      setFeedback(
        recDecision === 'pending_dual_evidence'
          ? 'Solicitação registrada. A aprovação requer sessão AAL2 independente de outro operador MASTER ativo.'
          : 'Solicitação registrada como bloqueada na trilha de auditoria Master.',
      )
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao registrar solicitação de recuperação.')
    } finally {
      setBusyAction('')
    }
  }

  const selectedRecovery = selectedRecoveryId
    ? recoveries.find(r => r.id === selectedRecoveryId && r.status === 'pending_dual_evidence') ?? null
    : null

  async function handleSecondaryRecoveryReview(event: FormEvent) {
    event.preventDefault()
    if (busyAction || !selectedRecovery) return
    setBusyAction('rec-2')
    setError('')
    setFeedback('')
    try {
      await reviewPrivilegedRecoveryRequest(client, {
        recoveryId: selectedRecovery.id,
        decision: rev2Decision,
        expectedPrimaryEvidenceType: selectedRecovery.evidence_primary_type,
        expectedPrimaryEvidenceRef: selectedRecovery.evidence_primary_ref,
        evidenceSecondaryType: rev2Ev2Ref.trim() ? rev2Ev2Type : null,
        evidenceSecondaryRef: rev2Ev2Ref.trim() || null,
        notes: rev2Notes,
      })
      setSelectedRecoveryId(null)
      setRev2Ev2Ref('')
      setRev2Notes('')
      setFeedback(
        rev2Decision === 'approved_awaiting_owner_mfa'
          ? '2ª aprovação autenticada (MASTER AAL2) concluída. Novo cadastro de MFA pelo titular continua obrigatório.'
          : 'Solicitação rejeitada pelo 2º operador MASTER em sessão AAL2.',
      )
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao registrar 2ª decisão de recuperação.')
    } finally {
      setBusyAction('')
    }
  }

  async function handleAuthorizeRecoveryMfa(event: FormEvent) {
    event.preventDefault()
    if (busyAction || !mfaAuthRecoveryId) return
    const target = recoveries.find(item => item.id === mfaAuthRecoveryId)
    if (
      !target
      || target.status !== 'approved_awaiting_owner_mfa'
      || !target.dual_approval_verified
      || target.mfa_reenroll_eligible !== true
    ) {
      setError('A liberação de recadastramento MFA exige recuperação elegível com dupla aprovação AAL2 válida no servidor.')
      return
    }
    setBusyAction('mfa-auth')
    setError('')
    setFeedback('')
    try {
      await authorizeMfaEnrollment(client, {
        targetUserId: target.target_user_id,
        flowKind: 'authorized_recovery',
        recoveryRequestId: target.id,
        expiresHours: Number(mfaAuthHours) || 24,
        notes: mfaAuthNotes,
      })
      setMfaAuthRecoveryId(null)
      setMfaAuthNotes('')
      setFeedback('Autorização temporária de recadastramento MFA emitida e vinculada à identidade recuperada.')
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao autorizar recadastramento MFA.')
    } finally {
      setBusyAction('')
    }
  }

  async function handleExecuteFactorReset(authorizationId: string) {
    if (busyAction) return
    setBusyAction(`mfa-reset-${authorizationId}`)
    setError('')
    setFeedback('')
    try {
      const result = await executeMfaRecoveryFactorReset(client, { authorizationId })
      setFeedback(
        `Remoção administrativa concluída (${result.deleted_factor_count} fator(es) removido(s); sessões AAL2 revogadas verificadas). O titular já pode cadastrar o novo autenticador.`,
      )
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao remover fatores antigos via Auth Admin.')
    } finally {
      setBusyAction('')
    }
  }

  async function handleReconcileFactorReset(authorizationId: string) {
    if (busyAction) return
    setBusyAction(`mfa-reconcile-${authorizationId}`)
    setError('')
    setFeedback('')
    try {
      const result = await reconcileMfaRecoveryFactorReset(client, {
        authorizationId,
        notes: 'Reconciliação operacional de estado de reset MFA via painel MASTER AAL2',
      })
      if (result.outcome === 'reconciled_completed') {
        setFeedback(
          'Reconciliação concluída: fatores antigos ausentes e zero sessões AAL2 ativas verificadas. O titular já pode cadastrar o novo autenticador.',
        )
      } else if (result.outcome === 'reconciled_awaiting_session_expiry') {
        setFeedback(
          `Reconciliação registrada: fatores antigos removidos, mas ainda restam ${result.remaining_active_aal2_sessions} sessão(ões) AAL2 ativa(s). Aguarde expiração ou encerramento da sessão antes de nova reconciliação.`,
        )
      } else if (result.outcome === 'expired') {
        setFeedback('Reconciliação concluída: autorização expirada encerrada com segurança.')
      } else {
        setFeedback(
          `Reconciliação concluída: estado liberado para nova tentativa (${result.remaining_verified_old_factors} fator(es) antigo(s) verificado(s) ainda presente(s)).`,
        )
      }
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao reconciliar estado da remoção administrativa de fatores MFA.')
    } finally {
      setBusyAction('')
    }
  }

  async function handleRevokeAccess(event: FormEvent) {
    event.preventDefault()
    if (busyAction) return
    setBusyAction('revoke')
    setError('')
    setFeedback('')
    try {
      await revokeCompromisedTenantAccess(client, {
        organizationId: revOrgId,
        targetUserId: revUserId,
        reason: revReason,
      })
      setRevReason('')
      setFeedback('Acesso comprometido revogado sem alteração do razão contábil ou auditoria imutável.')
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao revogar acesso comprometido.')
    } finally {
      setBusyAction('')
    }
  }

  async function handleRecordIncident(event: FormEvent) {
    event.preventDefault()
    if (busyAction) return
    setBusyAction('inc')
    setError('')
    setFeedback('')
    try {
      await recordOperationalIncident(client, {
        organizationId: incOrgId.trim() || null,
        severity: incSeverity,
        category: incCategory,
        title: incTitle,
        sanitizedSummary: incSummary,
        escalationLevel: incEscalation,
      })
      setIncTitle('')
      setIncSummary('')
      setFeedback('Incidente registrado com prazo interno de notificação de 24 horas e guarda de 5 anos.')
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao registrar incidente operacional.')
    } finally {
      setBusyAction('')
    }
  }

  async function handleMarkNotified(incidentId: string) {
    if (busyAction) return
    setBusyAction(`inc-notif-${incidentId}`)
    setError('')
    try {
      await updateOperationalIncidentStatus(client, {
        incidentId,
        nextStatus: 'investigating',
        markTenantNotified: true,
      })
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar incidente.')
    } finally {
      setBusyAction('')
    }
  }

  return (
    <div className="space-y-6" data-testid="master-privacy-ops-panel">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">Privacidade, Backups, Recuperação e Incidentes (M05 · D04–D06)</h3>
          <p className="text-xs text-slate-600">
            Governança Master AAL2: metas RPO ≤ 24h / RTO ≤ 8h a comprovar em ambiente descartável, dupla evidência para recuperação e incidentes sem dados sensíveis.
          </p>
        </div>
        <button
          type="button"
          className="secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
          disabled={loading}
          onClick={() => void loadAll()}
        >
          <RefreshCw size={14} aria-hidden="true" />
          Atualizar painel M05
        </button>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-md bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2">
          <ShieldAlert size={16} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div role="status" className="p-3 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs">
          {feedback}
        </div>
      )}

      {/* Overview Metrics (D06) */}
      {overview && (
        <section className="panel space-y-3">
          <div className="section-title">
            <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Activity size={16} className="text-blue-600" aria-hidden="true" />
              Prontidão Operacional e Segurança (Responsável: {overview.operational_owner})
            </h4>
            <span className="text-xs text-slate-600">
              Monitoramento contínuo: {overview.continuous_monitoring_active ? 'Ativo' : 'Pendente de probe externo (meta 5 min)'}
            </span>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs tabular-nums">
            <div className="p-3 rounded-md border border-slate-200 bg-white">
              <div className="text-slate-500">Falhas de jobs (24h)</div>
              <div className="text-lg font-semibold text-slate-900">{overview.failed_jobs_24h}</div>
            </div>
            <div className="p-3 rounded-md border border-slate-200 bg-white">
              <div className="text-slate-500">Incidentes abertos / críticos</div>
              <div className="text-lg font-semibold text-slate-900">{overview.open_incidents} / {overview.critical_incidents}</div>
            </div>
            <div className="p-3 rounded-md border border-slate-200 bg-white">
              <div className="text-slate-500">Meta RPO / RTO (D04)</div>
              <div className="text-sm font-semibold text-slate-900">
                ≤ {overview.latest_backup_verification.rpo_target_hours}h / ≤ {overview.latest_backup_verification.rto_target_hours}h ({overview.latest_backup_verification.verification_status})
              </div>
            </div>
            <div className="p-3 rounded-md border border-slate-200 bg-white">
              <div className="text-slate-500">Comunicação externa automática</div>
              <div className="text-sm font-semibold text-slate-900">
                {overview.external_legal_notice_automated ? 'Ativa' : 'Desativada (ato exclusivo do controlador)'}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* D04 Backup & Selective Recovery Registry */}
      <section className="panel space-y-4">
        <div className="section-title">
          <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Database size={16} className="text-blue-600" aria-hidden="true" />
            Backup Criptografado, Rotação (≤ 35 dias) e Restore Seletivo Descartável (D04)
          </h4>
          <span className="text-xs text-slate-600">Proibido restaurar em PROD/DEV</span>
        </div>
        <form onSubmit={handleRecordBackup} className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label htmlFor="m05-bkp-scope">Escopo do ensaio</label>
            <select id="m05-bkp-scope" value={trialScope} onChange={e => setTrialScope(e.target.value as BackupRestoreVerificationRow['trial_scope'])}>
              <option value="disposable_selective_tenant_restore">Restore seletivo Loja A sem sobrescrever Loja B</option>
              <option value="disposable_full_restore">Restore completo em banco descartável</option>
              <option value="storage_inventory_check">Inventário de storage privado e config</option>
            </select>
          </div>
          <div>
            <label htmlFor="m05-bkp-target">Alvo descartável</label>
            <input id="m05-bkp-target" value={targetEnv} onChange={e => setTargetEnv(e.target.value)} required />
          </div>
          <div>
            <label htmlFor="m05-bkp-source">Origem fictícia</label>
            <input id="m05-bkp-source" value={sourceLabel} onChange={e => setSourceLabel(e.target.value)} required />
          </div>
          <div>
            <label htmlFor="m05-bkp-rot">Rotação máxima (dias ≤ 35)</label>
            <input id="m05-bkp-rot" type="number" min={1} max={35} value={rotationDays} onChange={e => setRotationDays(e.target.value)} required />
          </div>
          <div>
            <label htmlFor="m05-bkp-status">Situação da prova</label>
            <select id="m05-bkp-status" value={verStatus} onChange={e => setVerStatus(e.target.value as BackupRestoreVerificationRow['verification_status'])}>
              <option value="target_unproven">Meta definida (não comprovada)</option>
              <option value="verified_disposable">Comprovada em base descartável</option>
              <option value="failed">Falhou</option>
            </select>
          </div>
          <div>
            <label htmlFor="m05-bkp-sum">Resumo sanitizado da evidência</label>
            <input id="m05-bkp-sum" value={evidenceSummary} onChange={e => setEvidenceSummary(e.target.value)} placeholder="Contagens, centavos e isolamento A/B" required />
          </div>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={isolationPassed} onChange={e => setIsolationPassed(e.target.checked)} />
            Isolamento Loja A/B verificado
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={reintroBlocked} onChange={e => setReintroBlocked(e.target.checked)} />
            Reintrodução de dados eliminados/pseudonimizados bloqueada
          </label>
          <button type="submit" className="primary" disabled={busyAction !== ''}>
            Registrar evidência de restore
          </button>
        </form>

        {backups.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs tabular-nums">
              <thead>
                <tr>
                  <th>Escopo</th>
                  <th>Alvo</th>
                  <th>Rotação</th>
                  <th>Status</th>
                  <th>Resumo</th>
                </tr>
              </thead>
              <tbody>
                {backups.map(b => (
                  <tr key={b.id}>
                    <td>{b.trial_scope}</td>
                    <td>{b.target_env_label}</td>
                    <td>{b.backup_rotation_days}d</td>
                    <td>{b.verification_status}</td>
                    <td>{b.evidence_summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* D05 Privileged Recovery & Compromised Access Revocation */}
      <section className="panel space-y-4">
        <div className="section-title">
          <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <KeyRound size={16} className="text-blue-600" aria-hidden="true" />
            Recuperação Privilegiada com Dupla Evidência e Revogação de Acesso (D05)
          </h4>
          <span className="text-xs text-slate-600">Sem envio de senha/OTP; novo MFA obrigatório pelo titular</span>
        </div>

        <form onSubmit={handleRecoveryDecision} className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label htmlFor="m05-rec-user">UUID do usuário alvo</label>
            <input id="m05-rec-user" value={recTargetUser} onChange={e => setRecTargetUser(e.target.value)} required />
          </div>
          <div>
            <label htmlFor="m05-rec-org">UUID da Loja (opcional para Master)</label>
            <input id="m05-rec-org" value={recOrgId} onChange={e => setRecOrgId(e.target.value)} />
          </div>
          <div>
            <label htmlFor="m05-rec-tier">Nível da conta</label>
            <select id="m05-rec-tier" value={recTier} onChange={e => setRecTier(e.target.value as AccessRecoveryRequestRow['account_tier'])}>
              <option value="tenant_admin">Administrador de Loja</option>
              <option value="platform_master">Operador Master</option>
              <option value="platform_support">Operador Suporte</option>
              <option value="tenant_member">Integrante</option>
            </select>
          </div>
          <div>
            <label htmlFor="m05-rec-purpose">Finalidade da recuperação</label>
            <select id="m05-rec-purpose" value={recPurpose} onChange={e => setRecPurpose(e.target.value as '' | 'production_recovery' | 'qa_homologation_fixture')} required>
              <option value="">Selecione a finalidade</option>
              <option value="production_recovery">Recuperação operacional</option>
              <option value="qa_homologation_fixture">Homologação — sem autorização de recadastramento</option>
            </select>
          </div>
          <div>
            <label htmlFor="m05-rec-dec">Decisão inicial (1º MASTER AAL2)</label>
            <select id="m05-rec-dec" value={recDecision} onChange={e => setRecDecision(e.target.value as 'pending_dual_evidence' | 'rejected')}>
              <option value="pending_dual_evidence">Registrar solicitação (aguardando 2º MASTER AAL2)</option>
              <option value="rejected">Bloqueada (identidade não comprovada)</option>
            </select>
          </div>
          <div>
            <label htmlFor="m05-rec-ev1">Referência evidência 1 ({recEv1Type})</label>
            <input id="m05-rec-ev1" value={recEv1Ref} onChange={e => setRecEv1Ref(e.target.value)} placeholder="ID chamado assinado" required />
          </div>
          <div>
            <label htmlFor="m05-rec-notes">Justificativa sanitizada</label>
            <input id="m05-rec-notes" value={recNotes} onChange={e => setRecNotes(e.target.value)} required />
          </div>
          <div className="md:col-span-2 text-slate-600 self-center">
            A identidade do 2º operador é validada exclusivamente pela sessão AAL2 autenticada no servidor (sem auto-declaração de UUID).
          </div>
          <button type="submit" className="secondary" disabled={busyAction !== ''}>
            Registrar solicitação de recuperação
          </button>
        </form>

        {selectedRecovery && (
          <form
            onSubmit={handleSecondaryRecoveryReview}
            className="p-3 rounded-md border border-blue-200 bg-blue-50/40 space-y-3 text-xs"
            data-testid="privileged-recovery-secondary-form"
          >
            <div className="flex items-center justify-between flex-wrap gap-2">
              <strong className="text-slate-900">
                2ª Aprovação Independente (2º Operador MASTER AAL2) · Solicitação {selectedRecovery.id}
              </strong>
              <button
                type="button"
                className="secondary px-2 py-1 text-xs"
                onClick={() => setSelectedRecoveryId(null)}
              >
                Cancelar revisão
              </button>
            </div>
            <div className="text-slate-700 space-y-0.5">
              <div>Usuário alvo: <code>{selectedRecovery.target_user_id}</code> · Nível: <strong>{selectedRecovery.account_tier}</strong></div>
              <div>Finalidade registrada (imutável): <strong>{selectedRecovery.operational_purpose === 'production_recovery' ? 'Recuperação operacional' : selectedRecovery.operational_purpose === 'qa_homologation_fixture' ? 'Homologação — sem autorização de recadastramento' : 'Histórica não classificada — inelegível'}</strong></div>
              <div>
                Evidência 1 vinculada (imutável): <strong>{selectedRecovery.evidence_primary_type}</strong> / <code>{selectedRecovery.evidence_primary_ref}</code>
              </div>
              {selectedRecovery.verified_by_primary && (
                <div>1º operador MASTER: <code>{selectedRecovery.verified_by_primary}</code></div>
              )}
            </div>
            {currentUserId && selectedRecovery.verified_by_primary === currentUserId && (
              <div role="status" className="p-2 rounded border border-amber-300 bg-amber-50 text-amber-900">
                Esta sessão pertence ao 1º operador solicitante. Um segundo operador MASTER ativo em sessão AAL2 distinta deve confirmar a aprovação.
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label htmlFor="m05-rev2-dec">Decisão do 2º operador MASTER</label>
                <select
                  id="m05-rev2-dec"
                  value={rev2Decision}
                  onChange={e => setRev2Decision(e.target.value as 'approved_awaiting_owner_mfa' | 'rejected')}
                >
                  <option value="approved_awaiting_owner_mfa">Aprovar (aguardando novo MFA pelo titular)</option>
                  <option value="rejected">Rejeitar solicitação</option>
                </select>
              </div>
              <div>
                <label htmlFor="m05-rev2-ev2-type">Tipo da 2ª evidência independente</label>
                <input
                  id="m05-rev2-ev2-type"
                  value={rev2Ev2Type}
                  onChange={e => setRev2Ev2Type(e.target.value)}
                  required={rev2Decision === 'approved_awaiting_owner_mfa'}
                />
              </div>
              <div>
                <label htmlFor="m05-rev2-ev2-ref">Referência da 2ª evidência independente</label>
                <input
                  id="m05-rev2-ev2-ref"
                  value={rev2Ev2Ref}
                  onChange={e => setRev2Ev2Ref(e.target.value)}
                  placeholder="ID conferência independente distinta"
                  required={rev2Decision === 'approved_awaiting_owner_mfa'}
                />
              </div>
              <div className="md:col-span-2">
                <label htmlFor="m05-rev2-notes">Justificativa sanitizada do 2º operador</label>
                <input
                  id="m05-rev2-notes"
                  value={rev2Notes}
                  onChange={e => setRev2Notes(e.target.value)}
                  placeholder="Mín. 5 caracteres (sem segredos/CPF)"
                  required
                />
              </div>
              <button type="submit" className="primary self-end" disabled={busyAction !== ''}>
                Confirmar 2ª decisão (MASTER AAL2)
              </button>
            </div>
          </form>
        )}

        <form onSubmit={handleRevokeAccess} className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs pt-3 border-t border-slate-200">
          <div>
            <label htmlFor="m05-rev-org">UUID da Loja (revogação)</label>
            <input id="m05-rev-org" value={revOrgId} onChange={e => setRevOrgId(e.target.value)} required />
          </div>
          <div>
            <label htmlFor="m05-rev-user">UUID do usuário comprometido</label>
            <input id="m05-rev-user" value={revUserId} onChange={e => setRevUserId(e.target.value)} required />
          </div>
          <div>
            <label htmlFor="m05-rev-reason">Motivo da revogação</label>
            <input id="m05-rev-reason" value={revReason} onChange={e => setRevReason(e.target.value)} required />
          </div>
          <button type="submit" className="secondary" disabled={busyAction !== ''}>
            Revogar acesso comprometido
          </button>
        </form>

        {recoveries.length > 0 && (
          <div className="text-xs space-y-2">
            {recoveries.slice(0, 10).map(r => {
              const isLegacyUnverified =
                Boolean(r.legacy_unverified_approval)
                || (r.status === 'approved_awaiting_owner_mfa' && r.dual_approval_verified === false)
              const canAuthorizeMfa =
                r.status === 'approved_awaiting_owner_mfa'
                && r.dual_approval_verified === true
                && !isLegacyUnverified
                && r.mfa_reenroll_eligible === true
              const needsAdminFactorReset = Boolean(
                r.mfa_authorization_id
                && r.mfa_authorization_status === 'authorized'
                && (r.old_factors_reset_status === 'pending_admin_reset'
                    || r.old_factors_reset_status === 'failed_retryable'),
              )
              const canReconcileFactorReset = Boolean(
                r.mfa_authorization_id
                && r.mfa_authorization_status === 'authorized'
                && (r.old_factors_reset_status === 'in_progress'
                    || r.old_factors_reset_status === 'failed_retryable'),
              )
              const isResetInProgress = Boolean(
                r.mfa_authorization_id
                && r.mfa_authorization_status === 'authorized'
                && r.old_factors_reset_status === 'in_progress',
              )
              const isSelfTarget = Boolean(currentUserId && currentUserId === r.target_user_id)
              return (
                <div key={r.id} className="p-2.5 rounded border border-slate-200 bg-white space-y-1">
                  <div className="flex justify-between items-center flex-wrap gap-2">
                    <span>
                      <strong>{r.account_tier}</strong> · {r.recovery_kind} · {r.status}
                      {r.dual_approval_verified ? ' · Dupla aprovação AAL2 comprovada' : ''}
                    </span>
                    <span>Novo MFA titular obrigatório: {r.requires_owner_mfa_reenroll ? 'Sim' : 'Não'}</span>
                  </div>
                  <div className="text-slate-600 flex justify-between items-center flex-wrap gap-2">
                    <span>
                      Evidência 1: {r.evidence_primary_type} ({r.evidence_primary_ref})
                      {r.evidence_secondary_ref ? ` · Evidência 2: ${r.evidence_secondary_type ?? ''} (${r.evidence_secondary_ref})` : ''}
                    </span>
                    <div className="flex items-center gap-2 flex-wrap">
                      {r.status === 'pending_dual_evidence' && (
                        <button
                          type="button"
                          className="secondary px-2 py-1 text-xs"
                          disabled={busyAction !== ''}
                          onClick={() => {
                            setSelectedRecoveryId(r.id)
                            setRev2Decision('approved_awaiting_owner_mfa')
                            setRev2Ev2Ref('')
                            setRev2Notes('')
                            setError('')
                          }}
                        >
                          Revisar como 2º MASTER AAL2
                        </button>
                      )}
                      {canAuthorizeMfa && (
                        <button
                          type="button"
                          className="secondary px-2 py-1 text-xs"
                          disabled={busyAction !== '' || isSelfTarget}
                          onClick={() => {
                            setMfaAuthRecoveryId(r.id)
                            setMfaAuthHours('24')
                            setMfaAuthNotes('')
                            setError('')
                          }}
                        >
                          Liberar recadastramento MFA
                        </button>
                      )}
                      {needsAdminFactorReset && r.mfa_authorization_id && (
                        <button
                          type="button"
                          className="primary px-2 py-1 text-xs"
                          disabled={busyAction !== '' || isSelfTarget}
                          onClick={() => { void handleExecuteFactorReset(r.mfa_authorization_id!) }}
                        >
                          {busyAction === `mfa-reset-${r.mfa_authorization_id}`
                            ? 'Removendo fator antigo…'
                            : 'Remover fator antigo (Auth Admin)'}
                        </button>
                      )}
                      {canReconcileFactorReset && r.mfa_authorization_id && (
                        <button
                          type="button"
                          className="secondary px-2 py-1 text-xs"
                          disabled={busyAction !== '' || isSelfTarget}
                          onClick={() => { void handleReconcileFactorReset(r.mfa_authorization_id!) }}
                        >
                          {busyAction === `mfa-reconcile-${r.mfa_authorization_id}`
                            ? 'Reconciliando…'
                            : 'Reconciliar reset MFA'}
                        </button>
                      )}
                    </div>
                  </div>
                  {mfaAuthRecoveryId === r.id && (
                    <form
                      onSubmit={handleAuthorizeRecoveryMfa}
                      className="mt-2 p-2.5 rounded border border-emerald-200 bg-emerald-50/40 grid grid-cols-1 md:grid-cols-4 gap-2 text-xs"
                      data-testid="mfa-recovery-authorize-form"
                    >
                      <div>
                        <label htmlFor="m05-mfa-ttl">Prazo (horas, 1-168)</label>
                        <input
                          id="m05-mfa-ttl"
                          type="number"
                          min={1}
                          max={168}
                          value={mfaAuthHours}
                          onChange={e => setMfaAuthHours(e.target.value)}
                          required
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label htmlFor="m05-mfa-notes">Justificativa sanitizada da liberação MFA</label>
                        <input
                          id="m05-mfa-notes"
                          value={mfaAuthNotes}
                          onChange={e => setMfaAuthNotes(e.target.value)}
                          placeholder="Mín. 5 caracteres (sem segredos/CPF)"
                          required
                        />
                      </div>
                      <div className="flex items-end gap-2">
                        <button type="submit" className="primary px-2 py-1 text-xs" disabled={busyAction !== ''}>
                          Confirmar liberação
                        </button>
                        <button
                          type="button"
                          className="secondary px-2 py-1 text-xs"
                          onClick={() => setMfaAuthRecoveryId(null)}
                        >
                          Cancelar
                        </button>
                      </div>
                    </form>
                  )}
                  {needsAdminFactorReset && (
                    <div className="p-1.5 rounded border border-blue-200 bg-blue-50 text-blue-900">
                      Fator antigo verificado ainda ativo — conclua a remoção administrativa via Auth Admin antes que o titular cadastre o novo autenticador.
                    </div>
                  )}
                  {isResetInProgress && (
                    <div className="p-1.5 rounded border border-amber-200 bg-amber-50 text-amber-900">
                      Remoção administrativa em andamento (in_progress). Caso a execução tenha sido interrompida após a expiração do lease (2 min), utilize “Reconciliar reset MFA” para inspecionar fatores/sessões com segurança.
                    </div>
                  )}
                  {r.mfa_authorization_status === 'authorized' && r.old_factors_reset_status === 'completed' && (
                    <div className="p-1.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-900">
                      Fatores antigos removidos e ausência de sessões AAL2 ativas verificada — titular liberado para cadastrar novo autenticador.
                    </div>
                  )}
                  {isLegacyUnverified && (
                    <div className="p-1.5 rounded border border-amber-300 bg-amber-50 text-amber-900">
                      Registro legado sem dupla aprovação AAL2 comprovada (não autorizado automaticamente).
                    </div>
                  )}
                  {!isLegacyUnverified
                    && !needsAdminFactorReset
                    && !isResetInProgress
                    && r.status === 'approved_awaiting_owner_mfa'
                    && r.mfa_reenroll_eligible === false
                    && r.mfa_reenroll_ineligible_reason && (
                      <div className="p-1.5 rounded border border-amber-200 bg-amber-50/70 text-amber-900">
                        {describeRecoveryIneligibleReason(r.mfa_reenroll_ineligible_reason)}
                      </div>
                    )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* D06 Incidents & Escalation Runbook */}
      <section className="panel space-y-4">
        <div className="section-title">
          <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <ShieldAlert size={16} className="text-rose-600" aria-hidden="true" />
            Registro de Incidentes e Escalonamento (Meta 24h · Guarda 5 anos · D06)
          </h4>
          <span className="text-xs text-slate-600">Sem CPF, dados financeiros ou segredos</span>
        </div>

        <form onSubmit={handleRecordIncident} className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label htmlFor="m05-inc-title">Título técnico</label>
            <input id="m05-inc-title" value={incTitle} onChange={e => setIncTitle(e.target.value)} required />
          </div>
          <div>
            <label htmlFor="m05-inc-sev">Gravidade</label>
            <select id="m05-inc-sev" value={incSeverity} onChange={e => setIncSeverity(e.target.value as OperationalIncidentRow['severity'])}>
              <option value="low">Baixa</option>
              <option value="medium">Média</option>
              <option value="high">Alta</option>
              <option value="critical">Crítica</option>
            </select>
          </div>
          <div>
            <label htmlFor="m05-inc-cat">Categoria</label>
            <select id="m05-inc-cat" value={incCategory} onChange={e => setIncCategory(e.target.value as OperationalIncidentRow['category'])}>
              <option value="auth_authz">Autenticação / Autorização</option>
              <option value="availability">Disponibilidade</option>
              <option value="job_failure">Falha de jobs</option>
              <option value="backup_restore">Backup / Restauração</option>
              <option value="privacy_security">Privacidade / Segurança</option>
            </select>
          </div>
          <div>
            <label htmlFor="m05-inc-esc">Nível de escalonamento</label>
            <select id="m05-inc-esc" value={incEscalation} onChange={e => setIncEscalation(e.target.value as OperationalIncidentRow['escalation_level'])}>
              <option value="L1_ops">L1 · Operação inicial (Michael)</option>
              <option value="L2_engineering">L2 · Engenharia e Contenção</option>
              <option value="L3_controller_legal">L3 · Controlador / Jurídico (Comunicação ANPD/Titulares)</option>
            </select>
          </div>
          <div>
            <label htmlFor="m05-inc-org">UUID da Loja afetada (opcional)</label>
            <input id="m05-inc-org" value={incOrgId} onChange={e => setIncOrgId(e.target.value)} />
          </div>
          <div>
            <label htmlFor="m05-inc-sum">Resumo sanitizado (sem segredos/CPF)</label>
            <input id="m05-inc-sum" value={incSummary} onChange={e => setIncSummary(e.target.value)} placeholder="Mín. 10 caracteres" required />
          </div>
          <button type="submit" className="secondary" disabled={busyAction !== ''}>
            Registrar incidente
          </button>
        </form>

        {incidents.length > 0 && (
          <div className="space-y-2 text-xs tabular-nums">
            {incidents.map(inc => (
              <div key={inc.id} className="p-3 rounded border border-slate-200 bg-white flex justify-between items-center flex-wrap gap-2">
                <div>
                  <strong>[{inc.severity.toUpperCase()}] {inc.title}</strong> ({inc.status} · {inc.escalation_level})
                  <div className="text-slate-600">{inc.sanitized_summary}</div>
                  <div className="text-slate-500">
                    Prazo interno 24h: {new Date(inc.tenant_notification_due_at).toLocaleString('pt-BR')} · Notificado: {inc.tenant_notified_at ? 'Sim' : 'Pendente'} · Retenção: {inc.retention_years} anos
                  </div>
                </div>
                {!inc.tenant_notified_at && (
                  <button type="button" className="secondary" disabled={busyAction !== ''} onClick={() => void handleMarkNotified(inc.id)}>
                    Registrar ciência da Loja
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
