import type { SupabaseClient } from '@supabase/supabase-js'
import {
  ACCOUNTING_ROLE_LABELS,
  type AccountingPlanRoleMapping,
  type AccountingRoleCode,
} from './accounting-books'

export type AccountNature = 'revenue' | 'cost' | 'expense' | 'financial_result' | 'patrimonial'
export type OperationalClassification = 'fixed' | 'variable' | 'recurring' | 'ad_hoc'

export type Plan = {
  id: string
  organization_id: string
  name: string
  status: 'draft' | 'published'
  valid_from: string
  valid_to: string
}

export type Account = {
  id: string
  organization_id: string
  accounting_plan_id: string
  code: string
  description: string
  nature: string
  row_type: string
  operational_classification?: OperationalClassification | null
  active: boolean
  parent_account_id: string | null
}

export type Mapping = {
  id: string
  organization_id: string
  accounting_plan_id: string
  accounting_account_id: string
  category_id?: string
  financial_account_id?: string
}

export type Source = {
  id: string
  organization_id: string
  name: string
  domain?: string
  active: boolean
}

export type Catalog = {
  plans: Plan[]
  templates: { id: string; name: string; version: number; active: boolean }[]
  categories: Source[]
  cash: Source[]
}

export type Detail = {
  accounts: Account[]
  categoryMappings: Mapping[]
  cashMappings: Mapping[]
}

export const ACCOUNT_NATURES: AccountNature[] = [
  'patrimonial',
  'revenue',
  'cost',
  'expense',
  'financial_result',
]

export const ACCOUNT_NATURE_LABELS: Record<AccountNature, string> = {
  patrimonial: 'Patrimonial (caixa, bancos e controles fora do DRE)',
  revenue: 'Receita',
  cost: 'Custo',
  expense: 'Despesa operacional',
  financial_result: 'Resultado financeiro',
}

export const OPERATIONAL_CLASSIFICATION_LABELS: Record<OperationalClassification, string> = {
  recurring: 'Recorrente',
  ad_hoc: 'Eventual (avulsa)',
  fixed: 'Fixa',
  variable: 'Variável',
}

export const ALL_STRUCTURAL_ROLES = Object.keys(ACCOUNTING_ROLE_LABELS) as AccountingRoleCode[]

export const PATRIMONIAL_STRUCTURAL_ROLES: AccountingRoleCode[] = [
  'member_receivable_control',
  'institutional_receivable_control',
  'member_advance_liability',
  'institutional_payable_control',
  'opening_balance_contra',
  'closing_result_account',
]

const ACCOUNT_CODE_REGEX = /^[0-9]+(\.[0-9]+)*$/

export function allowedOperationalClassifications(nature: AccountNature): OperationalClassification[] {
  if (nature === 'patrimonial') return []
  if (nature === 'revenue') return ['recurring', 'ad_hoc']
  return ['fixed', 'variable']
}

export function isValidAccountCode(code: string): boolean {
  const trimmed = code.trim()
  return trimmed.length >= 1 && trimmed.length <= 40 && ACCOUNT_CODE_REGEX.test(trimmed)
}

export function getEligibleParentAccounts(accounts: Account[], nature: AccountNature): Account[] {
  return accounts.filter(
    account =>
      account.active &&
      (account.row_type === 'group' || account.row_type === 'section') &&
      account.nature === nature,
  )
}

export type DraftAccountInput = {
  organizationId: string
  planId: string
  parentAccountId: string | null
  code: string
  description: string
  nature: AccountNature
  operationalClassification: OperationalClassification | null
  reason: string
  idempotencyKey: string
}

export function validateDraftAccountInput(
  input: Omit<DraftAccountInput, 'organizationId' | 'planId' | 'idempotencyKey'>,
  existingAccounts: Account[],
): string | null {
  const code = input.code.trim()
  const description = input.description.trim()
  const reason = input.reason.trim()

  if (!ACCOUNT_NATURES.includes(input.nature)) {
    return 'Selecione uma natureza contábil válida.'
  }

  if (!isValidAccountCode(code)) {
    return 'Informe um código contábil numérico separado por pontos (ex.: 5.03.001).'
  }

  if (description.length < 3 || description.length > 200) {
    return 'Informe uma descrição explícita entre 3 e 200 caracteres.'
  }

  if (reason.length < 3 || reason.length > 500) {
    return 'Informe uma justificativa entre 3 e 500 caracteres.'
  }

  const allowedClassifications = allowedOperationalClassifications(input.nature)
  if (input.nature === 'patrimonial') {
    if (input.operationalClassification !== null) {
      return 'Contas analíticas patrimoniais não possuem classificação operacional de DRE.'
    }
  } else if (
    !input.operationalClassification ||
    !allowedClassifications.includes(input.operationalClassification)
  ) {
    return input.nature === 'revenue'
      ? 'Contas analíticas de receita exigem classificação Recorrente ou Eventual.'
      : 'Contas analíticas de custo, despesa ou resultado financeiro exigem classificação Fixa ou Variável.'
  }

  const eligibleParents = getEligibleParentAccounts(existingAccounts, input.nature)
  if (input.parentAccountId) {
    const parent = existingAccounts.find(account => account.id === input.parentAccountId)
    if (!parent) {
      return 'Conta pai estrutural não encontrada no plano em rascunho.'
    }
    if ((parent.row_type !== 'group' && parent.row_type !== 'section') || !parent.active) {
      return 'A conta pai deve ser um grupo ou seção estrutural ativa (não analítica).'
    }
    if (parent.nature !== input.nature) {
      return 'A natureza contábil deve ser compatível com a conta pai selecionada.'
    }
    if (!code.startsWith(`${parent.code}.`)) {
      return `O código da conta deve iniciar com "${parent.code}." para respeitar a hierarquia.`
    }
  } else if (eligibleParents.length > 0) {
    return 'Selecione uma conta pai estrutural compatível com a natureza escolhida.'
  }

  if (existingAccounts.some(account => account.code.trim() === code)) {
    return 'Já existe uma conta contábil com este código neste plano. Informe um código único.'
  }

  return null
}

export function buildCreateDraftAccountArgs(input: DraftAccountInput): Record<string, unknown> {
  return {
    p_organization_id: input.organizationId,
    p_accounting_plan_id: input.planId,
    p_parent_account_id: input.parentAccountId || null,
    p_code: input.code.trim(),
    p_description: input.description.trim(),
    p_nature: input.nature,
    p_operational_classification:
      input.nature === 'patrimonial' ? null : (input.operationalClassification ?? null),
    p_reason: input.reason.trim(),
    p_idempotency_key: input.idempotencyKey,
  }
}

export type DraftConfigurationPendencies = {
  activeCategoryCount: number
  unmappedActiveCategories: Source[]
  activeFinancialAccountCount: number
  unmappedActiveFinancialAccounts: Source[]
  activePatrimonialAnalyticAccounts: Account[]
  missingRoleCodes: AccountingRoleCode[]
  missingPatrimonialRoleCodes: AccountingRoleCode[]
  hasBlockingPendencies: boolean
  needsAdditionalPatrimonialGuidance: boolean
}

export function computeDraftConfigurationPendencies(params: {
  accounts: Account[]
  categories: Source[]
  cash: Source[]
  categoryMappings: Mapping[]
  cashMappings: Mapping[]
  roleMappings: AccountingPlanRoleMapping[]
}): DraftConfigurationPendencies {
  const activeAccountsById = new Map(
    params.accounts
      .filter(account => account.active && account.row_type === 'analytic')
      .map(account => [account.id, account]),
  )

  const activeCategories = params.categories.filter(category => category.active)
  const unmappedActiveCategories = activeCategories.filter(category => {
    const mapping = params.categoryMappings.find(m => m.category_id === category.id)
    if (!mapping) return true
    const account = activeAccountsById.get(mapping.accounting_account_id)
    if (!account) return true
    if (category.domain === 'member_receivable' || category.domain === 'institutional_revenue') {
      return account.nature !== 'revenue'
    }
    if (category.domain === 'institutional_expense') {
      return !['cost', 'expense', 'financial_result'].includes(account.nature)
    }
    return true
  })

  const activeFinancialAccounts = params.cash.filter(account => account.active)
  const unmappedActiveFinancialAccounts = activeFinancialAccounts.filter(finAccount => {
    const mapping = params.cashMappings.find(m => m.financial_account_id === finAccount.id)
    if (!mapping) return true
    const account = activeAccountsById.get(mapping.accounting_account_id)
    return !account || account.nature !== 'patrimonial'
  })

  const activePatrimonialAnalyticAccounts = params.accounts.filter(
    account => account.active && account.row_type === 'analytic' && account.nature === 'patrimonial',
  )

  const mappedRoleCodes = new Set(
    params.roleMappings
      .filter(mapping => activeAccountsById.has(mapping.accounting_account_id))
      .map(mapping => mapping.role_code),
  )

  const missingRoleCodes = ALL_STRUCTURAL_ROLES.filter(role => !mappedRoleCodes.has(role))
  const missingPatrimonialRoleCodes = PATRIMONIAL_STRUCTURAL_ROLES.filter(
    role => !mappedRoleCodes.has(role),
  )

  const hasBlockingPendencies =
    unmappedActiveCategories.length > 0 ||
    unmappedActiveFinancialAccounts.length > 0 ||
    missingRoleCodes.length > 0

  const needsAdditionalPatrimonialGuidance =
    unmappedActiveFinancialAccounts.length > 0 || missingPatrimonialRoleCodes.length > 0

  return {
    activeCategoryCount: activeCategories.length,
    unmappedActiveCategories,
    activeFinancialAccountCount: activeFinancialAccounts.length,
    unmappedActiveFinancialAccounts,
    activePatrimonialAnalyticAccounts,
    missingRoleCodes,
    missingPatrimonialRoleCodes,
    hasBlockingPendencies,
    needsAdditionalPatrimonialGuidance,
  }
}

function scoped<T extends { organization_id: string }>(
  result: { data: T[] | null; error: unknown },
  org: string,
): T[] {
  if (result.error) throw result.error
  if ((result.data ?? []).some(r => r.organization_id !== org)) {
    throw new Error('Foreign tenant data returned')
  }
  return result.data ?? []
}

export async function loadAccountingCatalog(
  client: SupabaseClient,
  org: string,
  signal: AbortSignal,
): Promise<Catalog> {
  const [plans, templates, categories, cash] = await Promise.all([
    client
      .from('accounting_plans')
      .select('id,organization_id,name,status,valid_from,valid_to')
      .eq('organization_id', org)
      .order('valid_from', { ascending: false })
      .limit(100)
      .abortSignal(signal),
    client
      .from('accounting_plan_templates')
      .select('id,name,version,active')
      .eq('active', true)
      .order('name')
      .limit(100)
      .abortSignal(signal),
    client
      .from('financial_categories')
      .select('id,organization_id,name,domain,active')
      .eq('organization_id', org)
      .order('name')
      .limit(200)
      .abortSignal(signal),
    client
      .from('financial_accounts')
      .select('id,organization_id,name,active')
      .eq('organization_id', org)
      .order('name')
      .limit(200)
      .abortSignal(signal),
  ])
  if (templates.error || templates.data?.some(t => t.active !== true)) {
    throw templates.error ?? new Error('Inactive template returned')
  }
  return {
    plans: scoped(plans, org) as Plan[],
    templates: templates.data ?? [],
    categories: scoped(categories, org) as Source[],
    cash: scoped(cash, org) as Source[],
  }
}

export async function loadAccountingDetail(
  client: SupabaseClient,
  org: string,
  plan: string,
  signal: AbortSignal,
): Promise<Detail> {
  const [accounts, categories, cash] = await Promise.all([
    client
      .from('accounting_accounts')
      .select(
        'id,organization_id,accounting_plan_id,code,description,nature,row_type,operational_classification,active,parent_account_id',
      )
      .eq('organization_id', org)
      .eq('accounting_plan_id', plan)
      .order('code')
      .limit(300)
      .abortSignal(signal),
    client
      .from('financial_category_account_mappings')
      .select('id,organization_id,accounting_plan_id,category_id,accounting_account_id')
      .eq('organization_id', org)
      .eq('accounting_plan_id', plan)
      .limit(300)
      .abortSignal(signal),
    client
      .from('financial_account_accounting_mappings')
      .select('id,organization_id,accounting_plan_id,financial_account_id,accounting_account_id')
      .eq('organization_id', org)
      .eq('accounting_plan_id', plan)
      .limit(300)
      .abortSignal(signal),
  ])
  const result = {
    accounts: scoped(accounts, org) as Account[],
    categoryMappings: scoped(categories, org) as Mapping[],
    cashMappings: scoped(cash, org) as Mapping[],
  }
  if (
    [...result.accounts, ...result.categoryMappings, ...result.cashMappings].some(
      row => row.accounting_plan_id !== plan,
    )
  ) {
    throw new Error('Foreign plan data returned')
  }
  return result
}

export function endOfMonth(month: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Competência inválida')
  const [y, m] = month.split('-').map(Number)
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
}

export type BootstrapBlockingReason =
  | 'published_plan_exists'
  | 'financial_facts_exist'
  | 'opening_entries_exist'
  | 'legacy_records_exist'

export const BOOTSTRAP_BLOCKING_REASON_LABELS: Record<BootstrapBlockingReason, string> = {
  published_plan_exists: 'Já existe plano contábil publicado nesta Loja (use plano sucessor em competência futura).',
  financial_facts_exist: 'Já existem fatos financeiros ou períodos encerrados nesta Loja.',
  opening_entries_exist: 'Já existe saldo de abertura registrado nesta Loja.',
  legacy_records_exist: 'Existem registros financeiros legados impeditivos nesta Loja.',
}

export type AccountingBootstrapEligibility = {
  organization_id: string
  eligible: boolean
  current_competence: string
  next_future_competence: string
  published_plan_count: number
  has_financial_facts: boolean
  has_opening_entries: boolean
  has_legacy_records: boolean
  blocking_reasons: BootstrapBlockingReason[]
}

const ISO_MONTH_START_REGEX = /^\d{4}-(0[1-9]|1[0-2])-01$/

export function parseAccountingBootstrapEligibility(
  value: unknown,
  organizationId: string,
): AccountingBootstrapEligibility {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Resposta de elegibilidade de implantação contábil inválida.')
  }
  const row = value as Record<string, unknown>
  if (
    row.organization_id !== organizationId ||
    typeof row.eligible !== 'boolean' ||
    typeof row.current_competence !== 'string' ||
    !ISO_MONTH_START_REGEX.test(row.current_competence) ||
    typeof row.next_future_competence !== 'string' ||
    !ISO_MONTH_START_REGEX.test(row.next_future_competence) ||
    row.next_future_competence <= row.current_competence ||
    !Number.isSafeInteger(row.published_plan_count) ||
    (row.published_plan_count as number) < 0 ||
    typeof row.has_financial_facts !== 'boolean' ||
    typeof row.has_opening_entries !== 'boolean' ||
    typeof row.has_legacy_records !== 'boolean' ||
    !Array.isArray(row.blocking_reasons) ||
    !row.blocking_reasons.every(
      reason => typeof reason === 'string' && Object.hasOwn(BOOTSTRAP_BLOCKING_REASON_LABELS, reason),
    )
  ) {
    throw new Error('A verificação de elegibilidade retornou um resultado inconsistente.')
  }

  const expectedEligible =
    (row.published_plan_count as number) === 0 &&
    !row.has_financial_facts &&
    !row.has_opening_entries &&
    !row.has_legacy_records &&
    row.blocking_reasons.length === 0

  if (row.eligible !== expectedEligible) {
    throw new Error('A verificação de elegibilidade retornou um resultado contraditório.')
  }

  return row as AccountingBootstrapEligibility
}

export async function loadAccountingBootstrapEligibility(
  client: SupabaseClient,
  organizationId: string,
): Promise<AccountingBootstrapEligibility> {
  const { data, error } = await client.rpc('read_tenant_accounting_bootstrap_eligibility', {
    p_organization_id: organizationId,
  })
  if (error) throw error
  return parseAccountingBootstrapEligibility(data, organizationId)
}

