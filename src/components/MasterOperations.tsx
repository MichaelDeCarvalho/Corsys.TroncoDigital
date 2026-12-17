import { useEffect, useRef, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  LifeBuoy,
  Activity,
  Shield,
  Users,
  FileCheck,
  RefreshCw,
  Clock,
  CheckCircle,
  AlertTriangle,
  Info,
} from 'lucide-react'
import { MasterSupportQueue } from './MasterSupportQueue'
import { MasterAudit } from './MasterAudit'
import { MasterPrivacyOpsPanel } from './MasterPrivacyOpsPanel'
import {
  loadPlatformJobPage, platformJobStatuses, platformJobTypes,
  type PlatformJob, type PlatformJobFilters, type JobCursor,
} from '../lib/platform-job-history'
import { loadMasterTenants, type MasterTenant } from '../lib/master-console'
import {
  generateSupportIdempotencyKey,
  getActiveMasterSupportSession,
  startMasterSupportSession,
  endMasterSupportSession,
  type ActiveMasterSupportSession,
} from '../lib/master-support-sessions'
import {
  authorizeMfaEnrollment,
  formatAuthorizationExpiration,
  listPlatformStaffMfaGovernance,
  provisionPlatformStaff,
  revokeMfaEnrollmentAuthorization,
  type PlatformStaffMfaRow,
  type PlatformStaffRole,
} from '../lib/mfa-enrollment'

export function MasterOperations({ client, initialTicketOrganizationId = '' }: { client: SupabaseClient; initialTicketOrganizationId?: string }) {
  const [activeTab, setActiveTab] = useState<'tickets' | 'health' | 'support' | 'team' | 'audit' | 'privacy'>('tickets')
  const [jobs, setJobs] = useState<PlatformJob[] | null>(null)
  const [jobNextCursor, setJobNextCursor] = useState<JobCursor | null>(null)
  const [jobsLoading, setJobsLoading] = useState(false)
  const [jobsError, setJobsError] = useState('')
  const [jobsRevision, setJobsRevision] = useState(0)
  const emptyFilters: PlatformJobFilters = { status: '', jobType: '', organizationId: '' }
  const [jobDraft, setJobDraft] = useState<PlatformJobFilters>(emptyFilters)
  const [jobFilters, setJobFilters] = useState<PlatformJobFilters>(emptyFilters)
  const [jobCursors, setJobCursors] = useState<Array<JobCursor | null>>([null])
  const [jobPage, setJobPage] = useState(0)

  useEffect(() => {
    if (activeTab !== 'health') return
    let live = true
    const controller = new AbortController()
    setJobs(null)
    setJobNextCursor(null)
    setJobsLoading(true)
    setJobsError('')
    loadPlatformJobPage(client, jobFilters, jobCursors[jobPage], controller.signal)
      .then(result => {
        if (!live) return
        setJobs(result.rows)
        setJobNextCursor(result.next)
        setJobsLoading(false)
      })
      .catch(() => {
        if (!live || controller.signal.aborted) return
        setJobs(null)
        setJobNextCursor(null)
        setJobsError('Não foi possível verificar a consulta de jobs. Verifique o acesso Master e os filtros informados.')
        setJobsLoading(false)
      })
    return () => { live = false; controller.abort() }
  }, [client, activeTab, jobFilters, jobCursors, jobPage, jobsRevision])

  function applyJobFilters(e: React.FormEvent) {
    e.preventDefault()
    setJobFilters({ ...jobDraft, organizationId: jobDraft.organizationId.trim() })
    setJobPage(0)
    setJobCursors([null])
  }
  function clearJobFilters() {
    setJobDraft({ ...emptyFilters })
    setJobFilters({ ...emptyFilters })
    setJobPage(0)
    setJobCursors([null])
    setJobsRevision(v => v + 1)
  }
  function nextJobPage() {
    if (!jobNextCursor || jobsLoading || !jobs) return
    setJobCursors(prev => [...prev.slice(0, jobPage + 1), jobNextCursor])
    setJobPage(prev => prev + 1)
  }
  function previousJobPage() {
    if (!jobPage || jobsLoading) return
    setJobPage(prev => prev - 1)
  }

  // Support Sessions State (P1 Master Read-Only Support Sessions)
  const [supportOrgId, setSupportOrgId] = useState('')
  const [tenants, setTenants] = useState<MasterTenant[]>([])
  const [activeSession, setActiveSession] = useState<ActiveMasterSupportSession | null>(null)
  const [sessionLoading, setSessionLoading] = useState(false)
  const [sessionError, setSessionError] = useState('')
  const [sessionSuccess, setSessionSuccess] = useState('')
  const [sessionReason, setSessionReason] = useState('')
  const [sessionPending, setSessionPending] = useState(false)
  const [remainingSeconds, setRemainingSeconds] = useState(0)

  const [verifiedOrg, setVerifiedOrg] = useState('')
  const [sessionRevision, setSessionRevision] = useState(0)
  const pendingCommand = useRef<{ payload: string; key: string } | null>(null)
  const commandBusy = useRef(false)
  const sessionVerified = Boolean(supportOrgId.trim() && verifiedOrg === supportOrgId.trim())

  function commandKey(payload: string) {
    if (pendingCommand.current?.payload !== payload) {
      pendingCommand.current = { payload, key: generateSupportIdempotencyKey() }
    }
    return pendingCommand.current.key
  }

  // Load tenants for selection in support tab
  useEffect(() => {
    if (activeTab !== 'support') return
    let live = true
    loadMasterTenants(client, 0)
      .then(res => {
        if (live && res.rows) {
          setTenants(res.rows)
          if (!supportOrgId && res.rows.length > 0) {
            setSupportOrgId(res.rows[0].organization_id)
          }
        }
      })
      .catch(() => {
        // Tenants list is optional convenience; manual input remains available
      })
    return () => {
      live = false
    }
  }, [client, activeTab, supportOrgId])

  // Query active session when organization changes
  useEffect(() => {
    setActiveSession(null)
    setRemainingSeconds(0)
    setVerifiedOrg('')
    setSessionLoading(false)
    if (activeTab !== 'support' || !supportOrgId.trim()) return
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    if (!uuidRegex.test(supportOrgId.trim())) return

    let live = true
    setSessionLoading(true)
    setSessionError('')

    getActiveMasterSupportSession(client, supportOrgId.trim())
      .then(session => {
        if (!live) return
        setVerifiedOrg(supportOrgId.trim())
        setActiveSession(session)
        if (session && session.seconds_remaining > 0) {
          setRemainingSeconds(session.seconds_remaining)
        } else {
          setRemainingSeconds(0)
        }
        setSessionLoading(false)
      })
      .catch((err: any) => {
        if (!live) return
        setSessionError(err?.message || 'Falha ao consultar sessão ativa de suporte.')
        setSessionLoading(false)
      })

    return () => {
      live = false
    }
  }, [client, activeTab, supportOrgId, sessionRevision])

  // The server authorizes access. A monotonic deadline keeps the visual timer
  // from extending when the tab is suspended or its interval is throttled.
  useEffect(() => {
    if (!activeSession) return
    const deadline = performance.now() + activeSession.seconds_remaining * 1000
    const timer = setInterval(() => {
      const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000))
      setRemainingSeconds(seconds)
      if (seconds === 0) {
        clearInterval(timer)
        setActiveSession(null)
      }
    }, 250)
    return () => clearInterval(timer)
  }, [activeSession])

  async function handleStartSession(e: React.FormEvent) {
    e.preventDefault()
    if (commandBusy.current || !sessionVerified || sessionLoading || activeSession) return
    setSessionError('')
    setSessionSuccess('')
    if (!supportOrgId.trim()) {
      setSessionError('Selecione ou informe o ID da Loja para abrir a sessão.')
      return
    }
    if (sessionReason.trim().length < 5 || sessionReason.trim().length > 500) {
      setSessionError('O motivo do acesso deve conter entre 5 e 500 caracteres.')
      return
    }

    commandBusy.current = true
    setSessionPending(true)
    try {
      await startMasterSupportSession(client, {
        organizationId: supportOrgId.trim(),
        reason: sessionReason.trim(),
        idempotencyKey: commandKey(JSON.stringify(['start', supportOrgId.trim(), sessionReason.trim()])),
      })
      setSessionSuccess('Sessão de suporte iniciada com sucesso. Prazo fixo de 15 minutos (somente leitura).')
      pendingCommand.current = null
      setVerifiedOrg('')
      setSessionReason('')
      // Refresh active session
      const freshSession = await getActiveMasterSupportSession(client, supportOrgId.trim())
      setVerifiedOrg(supportOrgId.trim())
      setActiveSession(freshSession)
      if (freshSession) {
        setRemainingSeconds(freshSession.seconds_remaining)
      }
    } catch (err: any) {
      setSessionError(err?.message || 'Falha ao iniciar sessão de suporte Master.')
    } finally {
      commandBusy.current = false
      setSessionPending(false)
    }
  }

  async function handleEndSession() {
    if (!activeSession || !sessionVerified || commandBusy.current || remainingSeconds <= 0) return
    setSessionError('')
    setSessionSuccess('')
    commandBusy.current = true
    setSessionPending(true)
    try {
      await endMasterSupportSession(client, {
        organizationId: activeSession.organization_id,
        sessionId: activeSession.id,
        idempotencyKey: commandKey(JSON.stringify(['end', activeSession.organization_id, activeSession.id])),
      })
      setActiveSession(null)
      setRemainingSeconds(0)
      pendingCommand.current = null
      setSessionSuccess('Sessão de suporte encerrada com sucesso sob auditoria.')
    } catch (err: any) {
      setSessionError(err?.message || 'Falha ao encerrar sessão de suporte Master.')
    } finally {
      commandBusy.current = false
      setSessionPending(false)
    }
  }

  // MFA-06: Team & Initial MFA Provisioning Governance State (reuses existing Equipe e Segurança tab)
  const [teamStaff, setTeamStaff] = useState<PlatformStaffMfaRow[]>([])
  const [teamLoading, setTeamLoading] = useState(false)
  const [teamBusy, setTeamBusy] = useState('')
  const [teamError, setTeamError] = useState('')
  const [teamFeedback, setTeamFeedback] = useState('')
  const [teamRevision, setTeamRevision] = useState(0)
  const [teamCurrentUserId, setTeamCurrentUserId] = useState<string | null>(null)

  const [newStaffUserId, setNewStaffUserId] = useState('')
  const [newStaffRole, setNewStaffRole] = useState<PlatformStaffRole>('SUPPORT')
  const [newStaffNotes, setNewStaffNotes] = useState('')

  const [initAuthUserId, setInitAuthUserId] = useState<string | null>(null)
  const [initAuthHours, setInitAuthHours] = useState('24')
  const [initAuthNotes, setInitAuthNotes] = useState('')

  const [revokeAuthId, setRevokeAuthId] = useState<string | null>(null)
  const [revokeReason, setRevokeReason] = useState('')

  useEffect(() => {
    if (activeTab !== 'team' || typeof client?.rpc !== 'function') return
    let live = true
    setTeamLoading(true)
    setTeamError('')
    if (typeof client?.auth?.getUser === 'function') {
      void client.auth.getUser()
        .then(res => { if (live) setTeamCurrentUserId(res?.data?.user?.id ?? null) })
        .catch(() => { if (live) setTeamCurrentUserId(null) })
    }
    listPlatformStaffMfaGovernance(client)
      .then(rows => {
        if (!live) return
        setTeamStaff(rows)
        setTeamLoading(false)
      })
      .catch((err: unknown) => {
        if (!live) return
        setTeamError(err instanceof Error ? err.message : 'Não foi possível consultar a equipe operacional (requer MASTER AAL2).')
        setTeamLoading(false)
      })
    return () => { live = false }
  }, [client, activeTab, teamRevision])

  async function handleProvisionStaff(e: React.FormEvent) {
    e.preventDefault()
    if (teamBusy) return
    setTeamBusy('provision')
    setTeamError('')
    setTeamFeedback('')
    try {
      await provisionPlatformStaff(client, {
        targetUserId: newStaffUserId,
        role: newStaffRole,
        notes: newStaffNotes,
      })
      setNewStaffUserId('')
      setNewStaffNotes('')
      setTeamFeedback('Operador provisionado em estado seguro pending_initial_enrollment. Autorize o cadastramento inicial de MFA para liberar o primeiro acesso.')
      setTeamRevision(v => v + 1)
    } catch (err: unknown) {
      setTeamError(err instanceof Error ? err.message : 'Falha ao provisionar novo operador da plataforma.')
    } finally {
      setTeamBusy('')
    }
  }

  async function handleAuthorizeInitialMfa(e: React.FormEvent) {
    e.preventDefault()
    if (teamBusy || !initAuthUserId) return
    setTeamBusy('init-auth')
    setTeamError('')
    setTeamFeedback('')
    try {
      await authorizeMfaEnrollment(client, {
        targetUserId: initAuthUserId,
        flowKind: 'initial_provisioning',
        recoveryRequestId: null,
        expiresHours: Number(initAuthHours) || 24,
        notes: initAuthNotes,
      })
      setInitAuthUserId(null)
      setInitAuthNotes('')
      setTeamFeedback('Autorização temporária de cadastramento inicial de MFA emitida para o operador.')
      setTeamRevision(v => v + 1)
    } catch (err: unknown) {
      setTeamError(err instanceof Error ? err.message : 'Falha ao autorizar cadastramento inicial de MFA.')
    } finally {
      setTeamBusy('')
    }
  }

  async function handleRevokeInitialMfa(e: React.FormEvent) {
    e.preventDefault()
    if (teamBusy || !revokeAuthId) return
    setTeamBusy('revoke-auth')
    setTeamError('')
    setTeamFeedback('')
    try {
      await revokeMfaEnrollmentAuthorization(client, {
        authorizationId: revokeAuthId,
        reason: revokeReason,
      })
      setRevokeAuthId(null)
      setRevokeReason('')
      setTeamFeedback('Autorização de cadastramento MFA revogada com auditoria.')
      setTeamRevision(v => v + 1)
    } catch (err: unknown) {
      setTeamError(err instanceof Error ? err.message : 'Falha ao revogar autorização MFA.')
    } finally {
      setTeamBusy('')
    }
  }

  return (
    <div className="space-y-6" id="view-master-operacao">
      <section className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-slate-900">
            Operação e Suporte Master
          </h2>
          <p className="text-sm text-slate-500">
            Fila de atendimento com resposta autorizada, consulta a jobs assíncronos e diretrizes operacionais.
          </p>
        </div>
      </section>

      {/* Tabs */}
      <div
        className="flex flex-wrap gap-2 border-b pb-2"
        role="tablist"
        aria-label="Abas operacionais"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'tickets'}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
            activeTab === 'tickets'
              ? 'bg-blue-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
          data-operation-tab="tickets"
          onClick={() => setActiveTab('tickets')}
        >
          Chamados (Operação Funcional)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'health'}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
            activeTab === 'health'
              ? 'bg-blue-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
          data-operation-tab="health"
          onClick={() => setActiveTab('health')}
        >
          Saúde / Jobs (Consulta sob demanda)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'support'}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
            activeTab === 'support'
              ? 'bg-blue-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
          data-operation-tab="support"
          onClick={() => setActiveTab('support')}
        >
          Sessões de Suporte (Informativo)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'team'}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
            activeTab === 'team'
              ? 'bg-blue-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
          data-operation-tab="team"
          onClick={() => setActiveTab('team')}
        >
          Equipe e Segurança (Governança)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'audit'}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
            activeTab === 'audit'
              ? 'bg-blue-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
          data-operation-tab="audit"
          onClick={() => setActiveTab('audit')}
        >
          Auditoria Master
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'privacy'}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
            activeTab === 'privacy'
              ? 'bg-blue-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
          data-operation-tab="privacy"
          onClick={() => setActiveTab('privacy')}
        >
          Privacidade e Segurança
        </button>
      </div>

      {/* Tab 1: Chamados (MasterSupportQueue - Operação Funcional e Escrita Autorizada) */}
      {activeTab === 'tickets' && <MasterSupportQueue client={client} initialOrganizationId={initialTicketOrganizationId} />}

      {/* Tab 2: Saúde / Jobs — keyset-paginated read-only history. */}
      {activeTab === 'health' && (
        <section className="panel space-y-4">
          <div className="section-title">
            <h3 className="flex items-center gap-2"><Activity size={18} aria-hidden="true" /> Fila de Tarefas Assíncronas</h3>
            <button type="button" className="secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
              disabled={jobsLoading} onClick={() => setJobsRevision(v => v + 1)}>
              <RefreshCw size={14} aria-hidden="true" /> Atualizar consulta
            </button>
          </div>
          <p className="subtle text-xs">
            Histórico de jobs em consulta sob demanda, sem monitoramento contínuo nem reprocessamento.
            Paginação por data e identificador, em ordem estável para novos registros.
            Dados internos e payloads dos jobs não são exibidos.
          </p>
          <form aria-label="Filtrar jobs" className="flex flex-wrap items-end gap-3" onSubmit={applyJobFilters}>
            <label className="flex flex-col text-xs gap-1">Status
              <select aria-label="Filtrar status" value={jobDraft.status}
                onChange={e => setJobDraft(v => ({...v,status:e.target.value as PlatformJobFilters['status']}))}>
                <option value="">Todos</option>
                {platformJobStatuses.map(status => <option key={status} value={status}>{status}</option>)}
              </select>
            </label>
            <label className="flex flex-col text-xs gap-1">Tipo
              <select aria-label="Filtrar tipo de job" value={jobDraft.jobType}
                onChange={e => setJobDraft(v => ({...v,jobType:e.target.value as PlatformJobFilters['jobType']}))}>
                <option value="">Todos</option>
                {platformJobTypes.map(type => <option key={type} value={type}>{type}</option>)}
              </select>
            </label>
            <label className="flex flex-col text-xs gap-1">Loja (UUID)
              <input aria-label="Filtrar Loja por UUID" type="text" placeholder="UUID da Loja" maxLength={36}
                value={jobDraft.organizationId}
                onChange={e => setJobDraft(v => ({...v,organizationId:e.target.value}))}/>
            </label>
            <button type="submit" className="primary">Aplicar filtros</button>
            <button type="button" className="secondary" onClick={clearJobFilters}>Limpar filtros</button>
          </form>
          {jobsError && <p role="alert" className="message error">{jobsError}</p>}
          {jobs && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" aria-label="Resumo operacional de jobs">
              <div className="border rounded-md p-3 bg-slate-50">
                <span className="text-xs text-slate-500 block">Exibidos na página</span>
                <strong className="text-base text-slate-900 tabular-nums">{jobs.length}</strong>
              </div>
              <div className="border rounded-md p-3 bg-slate-50">
                <span className="text-xs text-slate-500 block">Em fila / em execução</span>
                <strong className="text-base text-slate-900 tabular-nums">
                  {jobs.filter(j => ['queued', 'running', 'retrying'].includes(j.status)).length}
                </strong>
              </div>
              <div className="border rounded-md p-3 bg-slate-50">
                <span className="text-xs text-slate-500 block">Falhas na página</span>
                <strong className="text-base text-red-700 tabular-nums">
                  {jobs.filter(j => j.status === 'failed').length}
                </strong>
              </div>
            </div>
          )}
          {jobsLoading ? <p role="status" className="py-6 text-center text-slate-500 text-sm">
            Consultando histórico de jobs no servidor…
          </p> : jobs && !jobs.length ? (
            <p className="text-sm text-slate-500 py-4">Nenhum job encontrado para os filtros desta página.</p>
          ) : jobs ? (
            <div className="overflow-x-auto max-w-full min-w-0 border rounded-md">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b text-slate-600 font-semibold text-xs uppercase tracking-wider">
                  <tr>
                    <th className="py-3 px-3">Tipo</th><th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3">Loja</th><th className="py-3 px-3">Tentativas</th>
                    <th className="py-3 px-3">Último erro</th><th className="py-3 px-3">Criado em</th>
                  </tr>
                </thead>
                <tbody className="divide-y text-slate-700">
                  {jobs.map(job => <tr key={job.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-3 font-medium text-slate-900">{job.job_type}</td>
                    <td className="py-3 px-3">{job.status}</td>
                    <td className="py-3 px-3 font-mono text-xs">{job.organization_id?.slice(0,8) ?? 'Plataforma'}</td>
                    <td className="py-3 px-3">{job.attempts} / {job.max_attempts}</td>
                    <td className="py-3 px-3 font-mono text-xs">{job.last_error_code || '—'}</td>
                    <td className="py-3 px-3 whitespace-nowrap">{new Date(job.created_at).toLocaleString('pt-BR')}</td>
                  </tr>)}
                </tbody>
              </table>
            </div>
          ) : null}
          {jobs && <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="secondary" disabled={jobPage === 0 || jobsLoading}
              onClick={previousJobPage}>Anterior</button>
            <span role="status">Página {jobPage + 1} — {jobs.length} registros exibidos</span>
            <button type="button" className="secondary" disabled={!jobNextCursor || jobsLoading}
              onClick={nextJobPage}>Próxima</button>
          </div>}
        </section>
      )}

      {/* Tab 3: Sessões de Suporte (Gestão de Sessão Temporária Somente Leitura) */}
      {activeTab === 'support' && (
        <section className="panel space-y-4">
          <div className="section-title">
            <h3 className="flex items-center gap-2">
              <LifeBuoy size={18} aria-hidden="true" />
              Sessões Temporárias de Suporte — Diretrizes de Segurança
            </h3>
            <span className="pill text-xs">Acesso Controlado / Somente Leitura (15 min)</span>
          </div>

          <div className="bg-slate-50 border rounded-md p-4 text-xs text-slate-700 space-y-2">
            <p className="font-semibold text-slate-900">
              Boundary de Segurança e Imutabilidade Financeira:
            </p>
            <p>
              Conforme as diretrizes arquiteturais, o acesso Master não possui impersonação client-side. Sessões de
              suporte serão estritamente <strong>somente leitura (read_only)</strong>, motivadas e auditadas.
            </p>
            <p>
              A escrita financeira em contas de Lojas permanece tecnicamente proibida em todas as camadas de autorização.
            </p>
          </div>

          {sessionError && (
            <p role="alert" className="p-3 bg-red-50 border border-red-300 text-red-800 rounded-md text-xs font-mono">
              {sessionError}
            </p>
          )}

          {sessionSuccess && (
            <p role="status" className="p-3 bg-emerald-50 border border-emerald-300 text-emerald-800 rounded-md text-xs">
              {sessionSuccess}
            </p>
          )}

          <div className="space-y-4 border rounded-md p-4 bg-white">
            <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Shield size={16} className="text-blue-600" aria-hidden="true" />
              Gestão de Sessão Temporária por Loja
            </h4>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="support-org-select" className="block text-xs font-medium text-slate-700 mb-1">
                  Selecionar Loja (Diretório Master)
                </label>
                <select
                  id="support-org-select"
                  className="w-full text-xs border rounded p-2 bg-slate-50"
                  value={supportOrgId}
                  onChange={e => setSupportOrgId(e.target.value)}
                  disabled={sessionPending || Boolean(activeSession)}
                >
                  <option value="">Selecione uma Loja...</option>
                  {tenants.map(t => (
                    <option key={t.organization_id} value={t.organization_id}>
                      {t.organization_name} ({t.organization_number || t.organization_id.slice(0, 8)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="support-org-id-input" className="block text-xs font-medium text-slate-700 mb-1">
                  ID da Loja (UUID da Organização)
                </label>
                <input
                  id="support-org-id-input"
                  type="text"
                  placeholder="00000000-0000-0000-0000-000000000000"
                  className="w-full text-xs font-mono border rounded p-2"
                  value={supportOrgId}
                  onChange={e => setSupportOrgId(e.target.value)}
                  disabled={sessionPending || Boolean(activeSession)}
                />
              </div>
            </div>

            {sessionLoading && (
              <p className="text-xs text-slate-500 py-2">Consultando status da sessão no servidor…</p>
            )}

            {/* Active Session Card */}
            {!sessionLoading && !sessionVerified && supportOrgId.trim() &&
              <button type="button" onClick={() => setSessionRevision(n => n + 1)}>Consultar sessão novamente</button>}
            {sessionVerified && activeSession ? (
              <div className="border border-emerald-300 bg-emerald-50/50 rounded-md p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                    <CheckCircle size={14} /> Sessão Ativa (Somente Leitura)
                  </span>
                  <div className="flex items-center gap-1.5 text-xs font-mono font-bold text-slate-800 bg-white px-3 py-1 rounded border">
                    <Clock size={14} className="text-blue-600" />
                    Tempo restante: {Math.floor(remainingSeconds / 60)}m {String(remainingSeconds % 60).padStart(2, '0')}s
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs text-slate-700">
                  <div>
                    <span className="font-semibold text-slate-900">ID da Sessão:</span>{' '}
                    <span className="font-mono">{activeSession.id}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-slate-900">Loja (Org ID):</span>{' '}
                    <span className="font-mono">{activeSession.organization_id}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-slate-900">Escopo:</span>{' '}
                    <span className="font-mono bg-slate-200 px-1 rounded">{activeSession.scope}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-slate-900">Expiração:</span>{' '}
                    <span>{new Date(activeSession.expires_at).toLocaleTimeString('pt-BR')}</span>
                  </div>
                  <div className="col-span-full">
                    <span className="font-semibold text-slate-900">Motivo registrado:</span>{' '}
                    <span>{activeSession.reason}</span>
                  </div>
                </div>

                <div className="pt-2">
                  <button
                    type="button"
                    onClick={handleEndSession}
                    disabled={sessionPending}
                    className="px-4 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors inline-flex items-center gap-1.5"
                  >
                    <AlertTriangle size={14} />
                    {sessionPending ? 'Encerrando sessão…' : 'Encerrar Sessão de Suporte'}
                  </button>
                </div>
              </div>
            ) : (
              /* Start Session Form */
              <form onSubmit={handleStartSession} className="space-y-3 pt-2">
                <div>
                  <label htmlFor="support-reason" className="block text-xs font-medium text-slate-700 mb-1">
                    Motivo do Acesso de Suporte (obrigatório, auditado)
                  </label>
                  <textarea
                    id="support-reason"
                    rows={3}
                    placeholder="Descreva a justificativa operacional/técnica para abertura de sessão nesta Loja..."
                    value={sessionReason}
                    onChange={e => setSessionReason(e.target.value)}
                    disabled={sessionPending}
                    className="w-full text-xs border rounded p-2 focus:ring-1 focus:ring-blue-500"
                    maxLength={500}
                  />
                  <span className="text-[11px] text-slate-400">
                    {sessionReason.length}/500 caracteres (mínimo de 5 caracteres)
                  </span>
                </div>

                <div className="bg-slate-50 border rounded p-3 text-xs text-slate-600 space-y-1">
                  <p className="font-medium text-slate-800">
                    Condições do Acesso de Suporte Master:
                  </p>
                  <ul className="list-disc list-inside space-y-0.5 text-[11px]">
                    <li>Prazo fixo no servidor: exatamente 15 minutos (sem renovação automática).</li>
                    <li>Escopo imutável: estritamente <code>read_only</code>.</li>
                    <li>Operação gravada em log de auditoria com vínculo imutável a <code>auth.uid()</code>.</li>
                  </ul>
                </div>

                <button
                  type="submit"
                  disabled={sessionPending || sessionLoading || !sessionVerified || sessionReason.trim().length < 5 || !supportOrgId.trim()}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-md transition-colors"
                >
                  {sessionPending ? 'Iniciando sessão…' : 'Iniciar Sessão Temporária (15 min)'}
                </button>
              </form>
            )}
          </div>
        </section>
      )}

      {/* Tab 4: Equipe e Segurança (Painel de Governança e Provisionamento MFA Inicial - MFA-06) */}
      {activeTab === 'team' && (
        <section className="panel space-y-4" data-testid="master-team-mfa-governance">
          <div className="section-title">
            <h3 className="flex items-center gap-2">
              <Users size={18} aria-hidden="true" />
              Equipe da Plataforma e Diretrizes de Controle de Acesso
            </h3>
            <div className="flex items-center gap-2">
              <span className="pill text-xs">Governança</span>
              {typeof client?.rpc === 'function' && (
                <button
                  type="button"
                  className="secondary inline-flex items-center gap-1.5 px-2.5 py-1 text-xs"
                  disabled={teamLoading}
                  onClick={() => setTeamRevision(v => v + 1)}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  Atualizar equipe
                </button>
              )}
            </div>
          </div>
          <p className="subtle text-xs">
            A concessão de papéis da plataforma é gerenciada exclusivamente pelo banco de dados através de funções
            administrativas com exigência compulsória de MFA (AAL2). Novos operadores iniciam bloqueados em{' '}
            <code>pending_initial_enrollment</code> até receberem autorização temporária e concluírem o cadastro TOTP em AAL2.
          </p>

          <div className="border rounded-md p-4 bg-slate-50 space-y-2">
            <div className="flex items-center gap-2">
              <Shield size={18} className="text-blue-600" aria-hidden="true" />
              <strong className="text-slate-900 text-sm">Política de Least Privilege</strong>
            </div>
            <p className="text-xs text-slate-600">
              Papéis administrativos da Corsys são estritamente particionados em <code>MASTER</code>, <code>SUPPORT</code> e <code>BILLING</code>.
              Nenhum papel administrativo possui acesso irrestrito às contas bancárias ou credenciais privadas dos tenants.
            </p>
          </div>

          {teamError && (
            <p role="alert" className="p-3 rounded-md bg-rose-50 border border-rose-200 text-rose-800 text-xs">
              {teamError}
            </p>
          )}
          {teamFeedback && (
            <p role="status" className="p-3 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs">
              {teamFeedback}
            </p>
          )}

          {typeof client?.rpc === 'function' && (
            <>
              <form
                onSubmit={handleProvisionStaff}
                className="border rounded-md p-4 bg-white space-y-3 text-xs"
                aria-label="Provisionar operador da plataforma"
              >
                <strong className="text-slate-900 text-sm block">
                  Provisionar Novo Operador (estado seguro pending_initial_enrollment)
                </strong>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="team-new-staff-uuid">UUID do usuário (Auth)</label>
                    <input
                      id="team-new-staff-uuid"
                      value={newStaffUserId}
                      onChange={e => setNewStaffUserId(e.target.value)}
                      placeholder="00000000-0000-0000-0000-000000000000"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="team-new-staff-role">Papel operacional</label>
                    <select
                      id="team-new-staff-role"
                      value={newStaffRole}
                      onChange={e => setNewStaffRole(e.target.value as PlatformStaffRole)}
                    >
                      <option value="SUPPORT">SUPPORT</option>
                      <option value="BILLING">BILLING</option>
                      <option value="MASTER">MASTER</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="team-new-staff-notes">Justificativa sanitizada</label>
                    <input
                      id="team-new-staff-notes"
                      value={newStaffNotes}
                      onChange={e => setNewStaffNotes(e.target.value)}
                      placeholder="Mín. 5 caracteres (sem segredos/CPF)"
                      required
                    />
                  </div>
                </div>
                <button type="submit" className="primary px-3 py-1.5 text-xs" disabled={teamBusy !== ''}>
                  {teamBusy === 'provision' ? 'Provisionando…' : 'Provisionar operador (MFA pendente)'}
                </button>
              </form>

              <div className="space-y-2 text-xs">
                <strong className="text-slate-900 text-sm block">
                  Operadores da Plataforma e Governança MFA Inicial
                </strong>
                {teamLoading ? (
                  <p role="status" className="text-slate-500 py-2">Consultando equipe operacional…</p>
                ) : teamStaff.length === 0 ? (
                  <p className="text-slate-500">Nenhum operador retornado para esta sessão.</p>
                ) : (
                  <div className="space-y-2">
                    {teamStaff.map(member => {
                      const isSelf = Boolean(teamCurrentUserId && teamCurrentUserId === member.user_id)
                      const canAuthorizeInitial =
                        member.active
                        && member.mfa_enrollment_status === 'pending_initial_enrollment'
                        && !member.active_authorization
                        && !isSelf
                      return (
                        <div key={member.user_id} className="p-3 rounded border border-slate-200 bg-white space-y-2">
                          <div className="flex justify-between items-center flex-wrap gap-2">
                            <span>
                              <strong>{member.role}</strong> · <code>{member.user_id}</code> ·{' '}
                              {member.active ? 'Ativo' : 'Inativo'}
                            </span>
                            <span>
                              MFA: <strong>{member.mfa_enrollment_status}</strong> ·{' '}
                              {member.has_bound_verified_factor ? 'Fator verificado vinculado' : 'Sem fator vinculado'}
                            </span>
                          </div>
                          {member.active_authorization && (
                            <div className="text-slate-600">
                              Autorização ativa ({member.active_authorization.flow_kind}) válida até{' '}
                              {formatAuthorizationExpiration(member.active_authorization.expires_at)}
                            </div>
                          )}
                          <div className="flex items-center gap-2 flex-wrap">
                            {canAuthorizeInitial && (
                              <button
                                type="button"
                                className="secondary px-2.5 py-1 text-xs"
                                disabled={teamBusy !== ''}
                                onClick={() => {
                                  setInitAuthUserId(member.user_id)
                                  setInitAuthHours('24')
                                  setInitAuthNotes('')
                                  setRevokeAuthId(null)
                                  setTeamError('')
                                }}
                              >
                                Autorizar cadastramento inicial MFA
                              </button>
                            )}
                            {member.active_authorization && !isSelf && (
                              <button
                                type="button"
                                className="secondary px-2.5 py-1 text-xs"
                                disabled={teamBusy !== ''}
                                onClick={() => {
                                  setRevokeAuthId(member.active_authorization!.id)
                                  setRevokeReason('')
                                  setInitAuthUserId(null)
                                  setTeamError('')
                                }}
                              >
                                Revogar autorização MFA
                              </button>
                            )}
                          </div>

                          {initAuthUserId === member.user_id && (
                            <form
                              onSubmit={handleAuthorizeInitialMfa}
                              className="p-2.5 rounded border border-emerald-200 bg-emerald-50/40 grid grid-cols-1 md:grid-cols-4 gap-2"
                              data-testid="mfa-initial-authorize-form"
                            >
                              <div>
                                <label htmlFor="team-mfa-init-ttl">Prazo (horas, 1-168)</label>
                                <input
                                  id="team-mfa-init-ttl"
                                  type="number"
                                  min={1}
                                  max={168}
                                  value={initAuthHours}
                                  onChange={e => setInitAuthHours(e.target.value)}
                                  required
                                />
                              </div>
                              <div className="md:col-span-2">
                                <label htmlFor="team-mfa-init-notes">Justificativa sanitizada do provisionamento inicial</label>
                                <input
                                  id="team-mfa-init-notes"
                                  value={initAuthNotes}
                                  onChange={e => setInitAuthNotes(e.target.value)}
                                  placeholder="Mín. 5 caracteres (sem segredos/CPF)"
                                  required
                                />
                              </div>
                              <div className="flex items-end gap-2">
                                <button type="submit" className="primary px-2 py-1 text-xs" disabled={teamBusy !== ''}>
                                  Confirmar autorização inicial
                                </button>
                                <button
                                  type="button"
                                  className="secondary px-2 py-1 text-xs"
                                  onClick={() => setInitAuthUserId(null)}
                                >
                                  Cancelar
                                </button>
                              </div>
                            </form>
                          )}

                          {member.active_authorization && revokeAuthId === member.active_authorization.id && (
                            <form
                              onSubmit={handleRevokeInitialMfa}
                              className="p-2.5 rounded border border-rose-200 bg-rose-50/40 grid grid-cols-1 md:grid-cols-4 gap-2"
                              data-testid="mfa-revoke-auth-form"
                            >
                              <div className="md:col-span-3">
                                <label htmlFor="team-mfa-revoke-reason">Motivo sanitizado da revogação</label>
                                <input
                                  id="team-mfa-revoke-reason"
                                  value={revokeReason}
                                  onChange={e => setRevokeReason(e.target.value)}
                                  placeholder="Mín. 5 caracteres (sem segredos/CPF)"
                                  required
                                />
                              </div>
                              <div className="flex items-end gap-2">
                                <button type="submit" className="primary px-2 py-1 text-xs" disabled={teamBusy !== ''}>
                                  Confirmar revogação
                                </button>
                                <button
                                  type="button"
                                  className="secondary px-2 py-1 text-xs"
                                  onClick={() => setRevokeAuthId(null)}
                                >
                                  Cancelar
                                </button>
                              </div>
                            </form>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      )}

      {activeTab === 'audit' && <MasterAudit client={client} />}

      {activeTab === 'privacy' && <MasterPrivacyOpsPanel client={client} />}

    </div>
  )
}
