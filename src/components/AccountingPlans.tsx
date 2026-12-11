import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  ACCOUNT_NATURES,
  ACCOUNT_NATURE_LABELS,
  BOOTSTRAP_BLOCKING_REASON_LABELS,
  OPERATIONAL_CLASSIFICATION_LABELS,
  allowedOperationalClassifications,
  buildCreateDraftAccountArgs,
  computeDraftConfigurationPendencies,
  endOfMonth,
  getEligibleParentAccounts,
  loadAccountingBootstrapEligibility,
  loadAccountingCatalog,
  loadAccountingDetail,
  validateDraftAccountInput,
  type AccountNature,
  type AccountingBootstrapEligibility,
  type Catalog,
  type Detail,
  type OperationalClassification,
} from '../lib/accounting-plans'
import {
  ACCOUNTING_ROLE_LABELS,
  loadAccountingPlanRoleMappings,
  type AccountingPlanRoleMapping,
} from '../lib/accounting-books'
import { AccountingPrepublication } from './AccountingPrepublication'

type Command = { name: string; args: Record<string, unknown> }
type Kind = 'category' | 'financial_account'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function AccountingPlans({
  client,
  organizationId,
}: {
  client: SupabaseClient
  organizationId: string
}) {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [roleMappings, setRoleMappings] = useState<AccountingPlanRoleMapping[]>([])
  const [selected, setSelected] = useState('')
  const [revision, setRevision] = useState(0)
  const [origin, setOrigin] = useState('template')
  const [draftFrom, setDraftFrom] = useState('')
  const [draftTo, setDraftTo] = useState('')
  const [bootstrapEligibility, setBootstrapEligibility] =
    useState<AccountingBootstrapEligibility | null>(null)
  const [checkingBootstrap, setCheckingBootstrap] = useState(false)
  const [bootstrapError, setBootstrapError] = useState('')
  const [kind, setKind] = useState<Kind>('category')
  const [source, setSource] = useState('')
  const [target, setTarget] = useState('')

  // Governed analytic account registration state (draft plans only)
  const [newNature, setNewNature] = useState<AccountNature>('patrimonial')
  const [newParentId, setNewParentId] = useState('')
  const [newCode, setNewCode] = useState('')
  const [newDescription, setNewDescription] = useState('')
  const [newClassification, setNewClassification] = useState<OperationalClassification | ''>('')
  const [newReason, setNewReason] = useState('')

  const [error, setError] = useState('')
  const [detailError, setDetailError] = useState('')
  const [savedMessage, setSavedMessage] = useState('')
  const [pending, setPending] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [conflict, setConflict] = useState(false)
  const current = useRef<Command | null>(null)
  const busy = useRef(false)
  const mounted = useRef(false)
  const bootstrapReqSeq = useRef(0)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    let live = true
    setCatalog(null)
    setDetail(null)
    setRoleMappings([])
    setBootstrapEligibility(null)
    setBootstrapError('')
    setCheckingBootstrap(false)
    bootstrapReqSeq.current += 1
    setError('')
    setDetailError('')
    loadAccountingCatalog(client, organizationId, abort.signal)
      .then(rows => {
        if (!live) return
        setCatalog(rows)
        setSelected(prev =>
          rows.plans.some(p => p.id === prev)
            ? prev
            : rows.plans.find(p => p.status === 'draft')?.id ?? rows.plans[0]?.id ?? '',
        )
      })
      .catch(() => {
        if (live) setError('Não foi possível carregar planos e catálogos contábeis.')
      })
    return () => {
      live = false
      abort.abort()
    }
  }, [client, organizationId, revision])

  useEffect(() => {
    const abort = new AbortController()
    let live = true
    setDetail(null)
    setRoleMappings([])
    setDetailError('')
    setSource('')
    setTarget('')
    setNewParentId('')
    if (selected && catalog?.plans.some(p => p.id === selected)) {
      Promise.all([
        loadAccountingDetail(client, organizationId, selected, abort.signal),
        loadAccountingPlanRoleMappings(client, organizationId, selected, abort.signal),
      ])
        .then(([rows, roles]) => {
          if (!live) return
          setDetail(rows)
          setRoleMappings(roles)
        })
        .catch(() => {
          if (live) setDetailError('Não foi possível carregar as contas e vínculos deste plano.')
        })
    }
    return () => {
      live = false
      abort.abort()
    }
  }, [client, organizationId, selected, catalog])

  async function run(command: Command) {
    if (busy.current || conflict) return
    current.current = current.current ?? command
    const activeCommand = current.current
    busy.current = true
    setPending(true)
    setSavedMessage('')
    setError('')
    try {
      const { data, error: failure } = await client.rpc(activeCommand.name, activeCommand.args)
      if (failure) throw failure
      if (typeof data !== 'string' || !uuid.test(data)) {
        throw new Error('Unconfirmed accounting command')
      }
      if (mounted.current) {
        current.current = null
        setUncertain(false)
        if (activeCommand.name === 'create_draft_accounting_account_idempotent') {
          setNewCode('')
          setNewDescription('')
          setNewReason('')
          setSavedMessage('Conta analítica cadastrada no rascunho. Histórico atualizado.')
        } else {
          setSavedMessage('Plano ou vínculo salvo. Histórico atualizado.')
        }
        setRevision(v => v + 1)
      }
    } catch (cause) {
      if (!mounted.current) return
      const code = (cause as { code?: string } | null)?.code ?? ''
      const isCreateAccount = activeCommand.name === 'create_draft_accounting_account_idempotent'
      const isCreateDraft = activeCommand.name === 'create_tenant_accounting_draft'
      if (
        ['22023', '23503', '23505', '23514', '23P01', '40001', 'PT409', '42501', '28000', '55000'].includes(
          code,
        )
      ) {
        current.current = null
        setUncertain(false)
        setConflict(code === '40001' || code === 'PT409')
        setError(
          code === '40001' || code === 'PT409'
            ? isCreateAccount
              ? 'Conflito concorrente ao cadastrar a conta. Atualize os planos antes de tentar novamente.'
              : 'O vínculo mudou. Atualize os planos antes de tentar novamente.'
            : code === '42501' || code === '28000'
              ? 'Acesso negado para alterar o plano contábil.'
              : code === '23514'
                ? isCreateAccount
                  ? 'Hierarquia, natureza contábil ou classificação operacional incompatível com o plano em rascunho.'
                  : 'A natureza da conta contábil é incompatível com o vínculo.'
                : code === '23505' || code === '23P01'
                  ? isCreateAccount
                    ? 'Já existe uma conta contábil com este código neste plano. Informe um código único.'
                    : 'Já existe uma configuração conflitante.'
                  : code === '55000'
                    ? 'O plano publicado é imutável. Crie um sucessor.'
                    : code === '23503' && isCreateAccount
                      ? 'Plano em rascunho ou conta pai não encontrado nesta Loja.'
                      : isCreateAccount
                        ? 'Confira código, descrição, natureza, classificação operacional e justificativa; nenhuma conta foi cadastrada.'
                        : isCreateDraft
                          ? 'Confira origem e vigência: a competência atual só é permitida na implantação inicial sem plano publicado e sem histórico financeiro; nos demais casos informe mês inicial futuro.'
                          : 'Confira a origem, a vigência e os dados; nenhuma alteração foi confirmada.',
        )
      } else {
        setUncertain(true)
        setError(
          'Resultado não confirmado. Use Verificar envio para repetir a mesma operação, sem duplicar.',
        )
      }
    } finally {
      busy.current = false
      if (mounted.current) setPending(false)
    }
  }

  async function checkBootstrapEligibility() {
    if (checkingBootstrap || blocked) return
    const reqId = ++bootstrapReqSeq.current
    setCheckingBootstrap(true)
    setBootstrapError('')
    setBootstrapEligibility(null)
    try {
      const result = await loadAccountingBootstrapEligibility(client, organizationId)
      if (mounted.current && reqId === bootstrapReqSeq.current) {
        setBootstrapEligibility(result)
      }
    } catch (cause) {
      if (mounted.current && reqId === bootstrapReqSeq.current) {
        const code = (cause as { code?: string } | null)?.code ?? ''
        setBootstrapError(
          code === '42501' || code === '28000'
            ? 'Seu perfil ou a assinatura da Loja não autoriza verificar a implantação contábil inicial.'
            : 'Não foi possível verificar a elegibilidade da competência atual. Mantenha a regra de mês inicial futuro.',
        )
      }
    } finally {
      if (mounted.current && reqId === bootstrapReqSeq.current) {
        setCheckingBootstrap(false)
      }
    }
  }

  function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy.current || uncertain || conflict) return
    const values = new FormData(e.currentTarget)
    const get = (key: string) => String(values.get(key) ?? '').trim()
    try {
      void run({
        name: 'create_tenant_accounting_draft',
        args: {
          p_organization_id: organizationId,
          p_name: get('name'),
          p_valid_from: `${get('from')}-01`,
          p_valid_to: endOfMonth(get('to')),
          p_source_kind: origin,
          p_source_id: origin === 'blank' ? null : get('source_id'),
          p_reason: get('reason'),
          p_idempotency_key: crypto.randomUUID(),
        },
      })
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  const plan = catalog?.plans.find(p => p.id === selected)
  const sources = kind === 'category' ? catalog?.categories ?? [] : catalog?.cash ?? []
  const category = catalog?.categories.find(c => c.id === source)
  const currentMapping = (
    kind === 'category' ? detail?.categoryMappings : detail?.cashMappings
  )?.find(m => (kind === 'category' ? m.category_id === source : m.financial_account_id === source))
  const expected = currentMapping?.accounting_account_id ?? null
  const eligible = (detail?.accounts ?? []).filter(
    a =>
      a.row_type === 'analytic' &&
      a.active &&
      (kind === 'financial_account'
        ? a.nature === 'patrimonial'
        : category?.domain === 'member_receivable' ||
            category?.domain === 'institutional_revenue'
          ? a.nature === 'revenue'
          : category?.domain === 'institutional_expense'
            ? ['cost', 'expense', 'financial_result'].includes(a.nature)
            : false),
  )

  const eligibleParents = detail ? getEligibleParentAccounts(detail.accounts, newNature) : []
  const selectedParent = eligibleParents.find(p => p.id === newParentId) ?? null
  const allowedClassifications = allowedOperationalClassifications(newNature)
  const pendencies =
    plan?.status === 'draft' && catalog && detail
      ? computeDraftConfigurationPendencies({
          accounts: detail.accounts,
          categories: catalog.categories,
          cash: catalog.cash,
          categoryMappings: detail.categoryMappings,
          cashMappings: detail.cashMappings,
          roleMappings,
        })
      : null

  function handleNatureChange(nextNature: AccountNature) {
    setNewNature(nextNature)
    setNewParentId('')
    setNewClassification('')
  }

  function createDraftAccount(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy.current || uncertain || conflict || !detail || plan?.status !== 'draft') return

    const classificationValue: OperationalClassification | null =
      newNature === 'patrimonial' ? null : newClassification || null

    const validationError = validateDraftAccountInput(
      {
        parentAccountId: newParentId || null,
        code: newCode,
        description: newDescription,
        nature: newNature,
        operationalClassification: classificationValue,
        reason: newReason,
      },
      detail.accounts,
    )

    if (validationError) {
      setSavedMessage('')
      setError(validationError)
      return
    }

    void run({
      name: 'create_draft_accounting_account_idempotent',
      args: buildCreateDraftAccountArgs({
        organizationId,
        planId: selected,
        parentAccountId: newParentId || null,
        code: newCode,
        description: newDescription,
        nature: newNature,
        operationalClassification: classificationValue,
        reason: newReason,
        idempotencyKey: crypto.randomUUID(),
      }),
    })
  }

  function saveMapping(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (
      busy.current ||
      uncertain ||
      conflict ||
      !detail ||
      plan?.status !== 'draft' ||
      !source ||
      !target
    ) {
      return
    }
    const reason = String(new FormData(e.currentTarget).get('reason') ?? '').trim()
    void run({
      name: 'set_draft_accounting_mapping',
      args: {
        p_organization_id: organizationId,
        p_accounting_plan_id: selected,
        p_kind: kind,
        p_source_id: source,
        p_accounting_account_id: target,
        p_expected_account_id: expected,
        p_reason: reason,
        p_idempotency_key: crypto.randomUUID(),
      },
    })
  }

  const blocked = pending || uncertain || conflict

  return (
    <section className="accounting-plans" aria-label="Planos contábeis e mapeamentos">
      <div className="section-title">
        <h2>Planos contábeis e vínculos</h2>
        <button
          type="button"
          className="secondary"
          disabled={pending || uncertain}
          onClick={() => {
            setConflict(false)
            setSavedMessage('')
            setRevision(v => v + 1)
          }}
        >
          Atualizar planos
        </button>
      </div>
      {savedMessage && <p role="status">{savedMessage}</p>}
      {error && <p role="alert">{error}</p>}
      {uncertain && (
        <button
          type="button"
          className="secondary"
          disabled={pending}
          onClick={() => {
            if (current.current) void run(current.current)
          }}
        >
          Verificar envio
        </button>
      )}
      {!catalog ? (
        !error && <p role="status">Carregando planos contábeis…</p>
      ) : (
        <>
          {catalog.plans.some(p => p.status === 'published') ? (
            <section
              aria-label="Regra de vigência para plano sucessor"
              className="accounting-prepublication"
            >
              <h3>Plano sucessor — vigência futura obrigatória</h3>
              <p className="subtle">
                Esta Loja já possui plano contábil publicado. Novos rascunhos funcionam como planos
                sucessores e exigem competência inicial estritamente futura (mês seguinte ou
                posterior), preservando os planos publicados e os fatos históricos sem alteração.
              </p>
            </section>
          ) : (
            <section
              aria-label="Implantação contábil inicial"
              className="accounting-prepublication"
            >
              <h3>Implantação contábil inicial</h3>
              <p className="subtle">
                Para uma Loja recém-provisionada sem plano publicado, sem fatos financeiros, sem
                saldo de abertura e sem registros legados, o primeiro plano contábil pode iniciar no
                1º dia da competência atual (no fuso horário da Loja) ou em competência futura.
                Após a primeira publicação, planos sucessores exigem competência futura e novas
                categorias começam inativas.
              </p>
              <button
                type="button"
                className="secondary"
                disabled={blocked || checkingBootstrap}
                onClick={() => void checkBootstrapEligibility()}
              >
                {checkingBootstrap
                  ? 'Verificando elegibilidade…'
                  : 'Verificar elegibilidade da competência atual'}
              </button>
              {bootstrapError && <p role="alert">{bootstrapError}</p>}
              {bootstrapEligibility && (
                <div role="status">
                  {bootstrapEligibility.eligible ? (
                    <>
                      <p>
                        <strong>
                          Elegível para implantação inicial na competência atual (
                          {bootstrapEligibility.current_competence.slice(0, 7)}).
                        </strong>{' '}
                        Zero planos publicados, zero fatos financeiros, zero saldos de abertura e
                        zero registros legados confirmados no servidor. O banco revalidará sob
                        bloqueio transacional na publicação.
                      </p>
                      <button
                        type="button"
                        className="secondary"
                        disabled={blocked}
                        onClick={() => {
                          const currentMonth = bootstrapEligibility.current_competence.slice(0, 7)
                          setDraftFrom(currentMonth)
                          if (!draftTo) {
                            setDraftTo(`${currentMonth.slice(0, 4)}-12`)
                          }
                        }}
                      >
                        Usar competência atual ({bootstrapEligibility.current_competence.slice(0, 7)})
                      </button>
                    </>
                  ) : (
                    <>
                      <p>
                        <strong>
                          Competência atual indisponível: informe vigência a partir de{' '}
                          {bootstrapEligibility.next_future_competence.slice(0, 7)}.
                        </strong>
                      </p>
                      <ul>
                        {bootstrapEligibility.blocking_reasons.map(reason => (
                          <li key={reason}>{BOOTSTRAP_BLOCKING_REASON_LABELS[reason]}</li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}
              <details>
                <summary>Jornada completa de implantação contábil inicial</summary>
                <ol>
                  <li>
                    Cadastre e ative as contas bancárias/caixa e as categorias financeiras iniciais
                    da Loja (antes do primeiro plano publicado, categorias e contas podem ser
                    ativadas diretamente).
                  </li>
                  <li>
                    Crie o rascunho inicial abaixo (a partir do modelo padrão de 91 contas,
                    duplicação ou em branco) com vigência na competência atual (se elegível) ou
                    futura.
                  </li>
                  <li>
                    Cadastre contas analíticas patrimoniais próprias para caixa, bancos e controles
                    do Anexo III, sem reutilizar contas de bens ou tributos.
                  </li>
                  <li>
                    Vincule todas as categorias ativas, todas as contas financeiras ativas e os 8
                    papéis estruturais na aba Papéis Contábeis.
                  </li>
                  <li>
                    Execute a validação pré-publicação e confirme a publicação governada. Após
                    publicado, o plano torna-se imutável e novas categorias exigirão plano sucessor
                    futuro.
                  </li>
                </ol>
              </details>
            </section>
          )}

          <form aria-label="Criar rascunho contábil" onSubmit={create}>
            <fieldset disabled={blocked}>
              <legend>
                {catalog.plans.some(p => p.status === 'published')
                  ? 'Novo plano sucessor — rascunho, sem publicação'
                  : 'Novo plano — rascunho, sem publicação'}
              </legend>
              <div className="member-form-grid">
                <div>
                  <label htmlFor="acct-name">Nome do plano</label>
                  <input id="acct-name" name="name" required minLength={3} maxLength={120} />
                </div>
                <div>
                  <label htmlFor="acct-from">
                    {bootstrapEligibility?.eligible
                      ? 'Mês inicial (competência atual ou futura)'
                      : 'Mês inicial futuro'}
                  </label>
                  <input
                    id="acct-from"
                    name="from"
                    type="month"
                    value={draftFrom}
                    onChange={e => setDraftFrom(e.target.value)}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="acct-to">Mês final</label>
                  <input
                    id="acct-to"
                    name="to"
                    type="month"
                    value={draftTo}
                    onChange={e => setDraftTo(e.target.value)}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="acct-origin">Origem da estrutura</label>
                  <select
                    id="acct-origin"
                    value={origin}
                    onChange={e => setOrigin(e.target.value)}
                  >
                    <option value="template">Modelo padrão</option>
                    <option value="duplicate">Duplicar plano da Loja</option>
                    <option value="blank">Em branco</option>
                  </select>
                </div>
                {origin === 'template' && (
                  <div>
                    <label htmlFor="acct-source">Modelo contábil</label>
                    <select id="acct-source" name="source_id" required defaultValue="">
                      <option value="">Selecione</option>
                      {catalog.templates.map(t => (
                        <option value={t.id} key={t.id}>
                          {t.name} — versão {t.version}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {origin === 'duplicate' && (
                  <div>
                    <label htmlFor="acct-source">Plano da própria Loja</label>
                    <select id="acct-source" name="source_id" required defaultValue="">
                      <option value="">Selecione</option>
                      {catalog.plans.map(p => (
                        <option value={p.id} key={p.id}>
                          {p.name} ({p.status === 'published' ? 'publicado' : 'rascunho'})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <label htmlFor="acct-reason">Motivo do rascunho</label>
                  <input id="acct-reason" name="reason" required minLength={3} maxLength={500} />
                </div>
              </div>
              <button
                type="submit"
                className="primary"
                disabled={
                  blocked ||
                  (origin === 'template' && !catalog.templates.length) ||
                  (origin === 'duplicate' && !catalog.plans.length)
                }
              >
                Criar rascunho
              </button>
            </fieldset>
          </form>

          <label htmlFor="acct-select-plan">Plano para consulta e mapeamento</label>
          <select
            id="acct-select-plan"
            value={selected}
            onChange={e => setSelected(e.target.value)}
          >
            {!catalog.plans.length && <option value="">Nenhum plano cadastrado</option>}
            {catalog.plans.map(p => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.status === 'draft' ? 'Rascunho' : 'Publicado (imutável)'} ·{' '}
                {p.valid_from.slice(0, 7)}–{p.valid_to.slice(0, 7)}
              </option>
            ))}
          </select>

          {plan && (
            <p className="subtle">
              Vigência: {plan.valid_from} a {plan.valid_to}.{' '}
              {plan.status === 'published'
                ? 'Plano publicado — somente leitura, alterações exigem sucessor.'
                : 'Rascunho — não utilizado para lançamentos financeiros até ser validado e publicado.'}
            </p>
          )}

          {detailError && <p role="alert">{detailError}</p>}
          {plan && !detail && !detailError && <p role="status">Carregando contas contábeis…</p>}

          {plan && detail && (
            <>
              <p>
                <strong>{detail.accounts.length}</strong> contas contábeis;{' '}
                <strong>{detail.categoryMappings.length}</strong> categorias mapeadas;{' '}
                <strong>{detail.cashMappings.length}</strong> contas financeiras mapeadas.
              </p>

              {plan.status === 'draft' && pendencies && (
                <section
                  aria-label="Pendências de configuração do plano"
                  className="accounting-prepublication"
                >
                  <h3>Pendências de configuração antes da publicação</h3>
                  {!pendencies.hasBlockingPendencies ? (
                    <p role="status">
                      Categorias ativas, contas financeiras ativas e papéis estruturais do Anexo III
                      estão vinculados neste rascunho. Execute a validação pré-publicação abaixo.
                    </p>
                  ) : (
                    <ul>
                      {pendencies.unmappedActiveCategories.length > 0 && (
                        <li>
                          <strong>
                            {pendencies.unmappedActiveCategories.length} de{' '}
                            {pendencies.activeCategoryCount} categorias financeiras ativas
                          </strong>{' '}
                          sem vínculo contábil:{' '}
                          {pendencies.unmappedActiveCategories.map(c => c.name).join(', ')}.
                        </li>
                      )}
                      {pendencies.unmappedActiveFinancialAccounts.length > 0 && (
                        <li>
                          <strong>
                            {pendencies.unmappedActiveFinancialAccounts.length} de{' '}
                            {pendencies.activeFinancialAccountCount} contas financeiras ativas
                          </strong>{' '}
                          (caixa/bancos) sem vínculo patrimonial:{' '}
                          {pendencies.unmappedActiveFinancialAccounts.map(c => c.name).join(', ')}.
                        </li>
                      )}
                      {pendencies.missingRoleCodes.length > 0 && (
                        <li>
                          <strong>
                            {pendencies.missingRoleCodes.length} de 8 papéis estruturais (Anexo III)
                          </strong>{' '}
                          pendentes na aba Papéis Contábeis:{' '}
                          {pendencies.missingRoleCodes
                            .map(code => ACCOUNTING_ROLE_LABELS[code])
                            .join(', ')}
                          .
                        </li>
                      )}
                    </ul>
                  )}
                  <p className="subtle">
                    Contas analíticas patrimoniais ativas neste rascunho:{' '}
                    <strong>{pendencies.activePatrimonialAnalyticAccounts.length}</strong>.{' '}
                    {pendencies.needsAdditionalPatrimonialGuidance &&
                      'Cadastre contas analíticas patrimoniais próprias para caixa, bancos e controles contábeis antes de vincular; não mapeie caixa ou bancos em contas de bens ou tributos (como automóveis, imóveis ou impostos retidos) apenas para destravar a publicação.'}
                  </p>
                </section>
              )}

              <details className="accounting-accounts-list">
                <summary>Consultar códigos e hierarquia contábil</summary>
                <ul>
                  {detail.accounts.map(a => (
                    <li key={a.id}>
                      <strong>{a.code}</strong> — {a.description} · {a.nature} · {a.row_type}
                      {a.operational_classification
                        ? ` · ${OPERATIONAL_CLASSIFICATION_LABELS[a.operational_classification]}`
                        : ''}
                      {a.active ? '' : ' (inativa)'}
                    </li>
                  ))}
                </ul>
              </details>

              {plan.status === 'draft' && (
                <form
                  aria-label="Cadastrar conta analítica no rascunho"
                  onSubmit={createDraftAccount}
                  noValidate
                >
                  <fieldset disabled={blocked}>
                    <legend>Cadastrar conta analítica no rascunho</legend>
                    <p className="subtle">
                      Complementação governada do rascunho preservando o modelo padrão de 91 contas.
                      Use contas patrimoniais próprias para caixa, bancos e controles do Anexo III.
                    </p>
                    <div className="member-form-grid">
                      <div>
                        <label htmlFor="acct-new-nature">Natureza contábil</label>
                        <select
                          id="acct-new-nature"
                          value={newNature}
                          onChange={e => handleNatureChange(e.target.value as AccountNature)}
                        >
                          {ACCOUNT_NATURES.map(nature => (
                            <option key={nature} value={nature}>
                              {ACCOUNT_NATURE_LABELS[nature]}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="acct-new-parent">Conta pai estrutural</label>
                        <select
                          id="acct-new-parent"
                          value={newParentId}
                          onChange={e => setNewParentId(e.target.value)}
                          required={eligibleParents.length > 0}
                        >
                          <option value="">
                            {eligibleParents.length > 0
                              ? 'Selecione o grupo ou seção pai'
                              : 'Sem conta pai estrutural (plano em branco)'}
                          </option>
                          {eligibleParents.map(parent => (
                            <option key={parent.id} value={parent.id}>
                              {parent.code} — {parent.description} (
                              {parent.row_type === 'group' ? 'grupo' : 'seção'})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="acct-new-code">Código da conta analítica</label>
                        <input
                          id="acct-new-code"
                          value={newCode}
                          onChange={e => setNewCode(e.target.value)}
                          required
                          maxLength={40}
                          placeholder={
                            selectedParent ? `Ex.: ${selectedParent.code}.001` : 'Ex.: 5.03.001'
                          }
                        />
                      </div>
                      <div>
                        <label htmlFor="acct-new-description">Descrição da conta</label>
                        <input
                          id="acct-new-description"
                          value={newDescription}
                          onChange={e => setNewDescription(e.target.value)}
                          required
                          minLength={3}
                          maxLength={200}
                          placeholder="Ex.: Banco Conta Movimento"
                        />
                      </div>
                      <div>
                        <label htmlFor="acct-new-classification">Classificação operacional</label>
                        {newNature === 'patrimonial' ? (
                          <input
                            id="acct-new-classification"
                            value="Não aplicável (patrimonial fora do DRE)"
                            disabled
                            readOnly
                          />
                        ) : (
                          <select
                            id="acct-new-classification"
                            value={newClassification}
                            onChange={e =>
                              setNewClassification(
                                e.target.value as OperationalClassification | '',
                              )
                            }
                            required
                          >
                            <option value="">Selecione</option>
                            {allowedClassifications.map(classification => (
                              <option key={classification} value={classification}>
                                {OPERATIONAL_CLASSIFICATION_LABELS[classification]}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                      <div>
                        <label htmlFor="acct-new-reason">Justificativa do cadastro</label>
                        <input
                          id="acct-new-reason"
                          value={newReason}
                          onChange={e => setNewReason(e.target.value)}
                          required
                          minLength={3}
                          maxLength={500}
                          placeholder="Ex.: Conta analítica patrimonial para banco principal da Loja"
                        />
                      </div>
                    </div>
                    {selectedParent && (
                      <p className="subtle">
                        Hierarquia selecionada: o código deve começar com{' '}
                        <strong>{selectedParent.code}.</strong> e manter a natureza{' '}
                        <strong>{ACCOUNT_NATURE_LABELS[newNature]}</strong>.
                      </p>
                    )}
                    <button type="submit" className="primary" disabled={blocked}>
                      {pending ? 'Salvando…' : 'Cadastrar conta analítica'}
                    </button>
                  </fieldset>
                </form>
              )}

              {plan.status === 'draft' && (
                <AccountingPrepublication
                  key={`${organizationId}:${selected}:${revision}`}
                  client={client}
                  organizationId={organizationId}
                  planId={selected}
                  validFrom={plan.valid_from}
                  validTo={plan.valid_to}
                  onPublished={() => setRevision(value => value + 1)}
                  disabled={blocked}
                />
              )}

              {plan.status === 'draft' && (
                <form aria-label="Configurar vínculo contábil" onSubmit={saveMapping}>
                  <fieldset disabled={blocked}>
                    <legend>Mapear categoria ou conta financeira</legend>
                    <div className="member-form-grid">
                      <div>
                        <label htmlFor="acct-kind">Tipo de origem</label>
                        <select
                          id="acct-kind"
                          value={kind}
                          onChange={e => {
                            setKind(e.target.value as Kind)
                            setSource('')
                            setTarget('')
                          }}
                        >
                          <option value="category">Categoria financeira</option>
                          <option value="financial_account">Conta bancária/caixa</option>
                        </select>
                      </div>
                      <div>
                        <label htmlFor="acct-src">Cadastro da Loja</label>
                        <select
                          id="acct-src"
                          value={source}
                          required
                          onChange={e => {
                            setSource(e.target.value)
                            setTarget('')
                          }}
                        >
                          <option value="">Selecione</option>
                          {sources.map(s => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                              {s.active ? '' : ' (inativo)'}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="acct-target">Conta contábil analítica compatível</label>
                        <select
                          id="acct-target"
                          value={target}
                          required
                          onChange={e => setTarget(e.target.value)}
                        >
                          <option value="">Selecione</option>
                          {eligible.map(a => (
                            <option key={a.id} value={a.id}>
                              {a.code} — {a.description}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="acct-map-reason">Motivo do vínculo</label>
                        <input
                          id="acct-map-reason"
                          name="reason"
                          required
                          minLength={3}
                          maxLength={500}
                        />
                      </div>
                    </div>
                    {source && (
                      <p className="subtle">
                        Vínculo atual:{' '}
                        {expected
                          ? detail.accounts.find(a => a.id === expected)?.code ??
                            'conta fora da consulta'
                          : 'não configurado'}
                        .
                      </p>
                    )}
                    <button
                      type="submit"
                      className="primary"
                      disabled={blocked || !source || !target || !eligible.length}
                    >
                      Salvar vínculo
                    </button>
                  </fieldset>
                </form>
              )}
            </>
          )}

          <p className="subtle">
            O modelo padrão possui 91 contas. Publicação automática indisponível: exige todos os
            vínculos ativos, vigências sem sobreposição e homologação. Os registros históricos não
            são alterados. Limites: 100 planos e 300 linhas por consulta.
          </p>
        </>
      )}
    </section>
  )
}
