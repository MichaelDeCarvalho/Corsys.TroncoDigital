import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  allowedOperationalClassifications,
  buildCreateDraftAccountArgs,
  computeDraftConfigurationPendencies,
  endOfMonth,
  getEligibleParentAccounts,
  isValidAccountCode,
  loadAccountingBootstrapEligibility,
  parseAccountingBootstrapEligibility,
  validateDraftAccountInput,
  type Account,
} from './accounting-plans'

const orgId = '11111111-1111-4111-8111-111111111111'
const planId = '22222222-2222-4222-8222-222222222222'
const groupPatrimonialId = '33333333-3333-4333-8333-333333333331'
const sectionInvestmentsId = '33333333-3333-4333-8333-333333333332'
const analyticAutoId = '33333333-3333-4333-8333-333333333333'
const groupRevenueId = '33333333-3333-4333-8333-333333333334'
const sectionAnnuitiesId = '33333333-3333-4333-8333-333333333335'
const analyticRevenueId = '33333333-3333-4333-8333-333333333336'
const sectionExpenseId = '33333333-3333-4333-8333-333333333337'
const inactiveSectionId = '33333333-3333-4333-8333-333333333338'

const sampleAccounts: Account[] = [
  {
    id: groupPatrimonialId,
    organization_id: orgId,
    accounting_plan_id: planId,
    code: '5',
    description: 'CONTAS PATRIMONIAIS / FORA DO DRE',
    nature: 'patrimonial',
    row_type: 'group',
    operational_classification: null,
    active: true,
    parent_account_id: null,
  },
  {
    id: sectionInvestmentsId,
    organization_id: orgId,
    accounting_plan_id: planId,
    code: '5.01',
    description: 'INVESTIMENTOS',
    nature: 'patrimonial',
    row_type: 'section',
    operational_classification: null,
    active: true,
    parent_account_id: groupPatrimonialId,
  },
  {
    id: analyticAutoId,
    organization_id: orgId,
    accounting_plan_id: planId,
    code: '5.01.001',
    description: 'Aquisição de bens móveis - automóveis',
    nature: 'patrimonial',
    row_type: 'analytic',
    operational_classification: null,
    active: true,
    parent_account_id: sectionInvestmentsId,
  },
  {
    id: groupRevenueId,
    organization_id: orgId,
    accounting_plan_id: planId,
    code: '1',
    description: 'RECEITAS',
    nature: 'revenue',
    row_type: 'group',
    operational_classification: null,
    active: true,
    parent_account_id: null,
  },
  {
    id: sectionAnnuitiesId,
    organization_id: orgId,
    accounting_plan_id: planId,
    code: '1.01',
    description: 'RECEITAS DE ANUIDADES',
    nature: 'revenue',
    row_type: 'section',
    operational_classification: null,
    active: true,
    parent_account_id: groupRevenueId,
  },
  {
    id: analyticRevenueId,
    organization_id: orgId,
    accounting_plan_id: planId,
    code: '1.01.001',
    description: 'Capitação dos Obreiros',
    nature: 'revenue',
    row_type: 'analytic',
    operational_classification: 'recurring',
    active: true,
    parent_account_id: sectionAnnuitiesId,
  },
  {
    id: sectionExpenseId,
    organization_id: orgId,
    accounting_plan_id: planId,
    code: '3.04',
    description: 'DESPESAS DE EXPEDIENTE',
    nature: 'expense',
    row_type: 'section',
    operational_classification: null,
    active: true,
    parent_account_id: null,
  },
  {
    id: inactiveSectionId,
    organization_id: orgId,
    accounting_plan_id: planId,
    code: '5.99',
    description: 'SEÇÃO INATIVA',
    nature: 'patrimonial',
    row_type: 'section',
    operational_classification: null,
    active: false,
    parent_account_id: groupPatrimonialId,
  },
]

describe('accounting-plans draft account rules and pendencies', () => {
  it('validates account codes and operational classifications per nature', () => {
    expect(isValidAccountCode('5.03.001')).toBe(true)
    expect(isValidAccountCode('1')).toBe(true)
    expect(isValidAccountCode('5.03.')).toBe(false)
    expect(isValidAccountCode('.5.03')).toBe(false)
    expect(isValidAccountCode('5..03')).toBe(false)
    expect(isValidAccountCode('5.03.A')).toBe(false)
    expect(isValidAccountCode('')).toBe(false)

    expect(allowedOperationalClassifications('patrimonial')).toEqual([])
    expect(allowedOperationalClassifications('revenue')).toEqual(['recurring', 'ad_hoc'])
    expect(allowedOperationalClassifications('cost')).toEqual(['fixed', 'variable'])
    expect(allowedOperationalClassifications('expense')).toEqual(['fixed', 'variable'])
    expect(allowedOperationalClassifications('financial_result')).toEqual(['fixed', 'variable'])
    expect(endOfMonth('2036-02')).toBe('2036-02-29')
  })

  it('filters eligible parent accounts to active structural accounts of the same nature', () => {
    const parents = getEligibleParentAccounts(sampleAccounts, 'patrimonial')
    expect(parents.map(p => p.code)).toEqual(['5', '5.01'])
  })

  it('accepts valid patrimonial, revenue, and expense analytic accounts and builds RPC payload', () => {
    expect(
      validateDraftAccountInput(
        {
          parentAccountId: groupPatrimonialId,
          code: '5.03.001',
          description: 'Banco Conta Movimento',
          nature: 'patrimonial',
          operationalClassification: null,
          reason: 'Cadastro de conta patrimonial para conta bancária',
        },
        sampleAccounts,
      ),
    ).toBeNull()

    expect(
      validateDraftAccountInput(
        {
          parentAccountId: sectionAnnuitiesId,
          code: '1.01.002',
          description: 'Taxa Extraordinária',
          nature: 'revenue',
          operationalClassification: 'ad_hoc',
          reason: 'Receita eventual aprovada',
        },
        sampleAccounts,
      ),
    ).toBeNull()

    expect(
      validateDraftAccountInput(
        {
          parentAccountId: sectionExpenseId,
          code: '3.04.050',
          description: 'Serviços Digitais',
          nature: 'expense',
          operationalClassification: 'fixed',
          reason: 'Despesa operacional recorrente',
        },
        sampleAccounts,
      ),
    ).toBeNull()

    expect(
      validateDraftAccountInput(
        {
          parentAccountId: null,
          code: '5.03.001',
          description: 'Caixa Geral',
          nature: 'patrimonial',
          operationalClassification: null,
          reason: 'Plano em branco sem grupos iniciais',
        },
        [],
      ),
    ).toBeNull()

    expect(
      buildCreateDraftAccountArgs({
        organizationId: orgId,
        planId,
        parentAccountId: groupPatrimonialId,
        code: ' 5.03.001 ',
        description: ' Banco Conta Movimento ',
        nature: 'patrimonial',
        operationalClassification: 'fixed',
        reason: ' Conta bancária ',
        idempotencyKey: 'idem-1',
      }),
    ).toEqual({
      p_organization_id: orgId,
      p_accounting_plan_id: planId,
      p_parent_account_id: groupPatrimonialId,
      p_code: '5.03.001',
      p_description: 'Banco Conta Movimento',
      p_nature: 'patrimonial',
      p_operational_classification: null,
      p_reason: 'Conta bancária',
      p_idempotency_key: 'idem-1',
    })
  })

  it('rejects incompatible hierarchy, nature, classification, and duplicate codes', () => {
    // Missing parent when structural parent exists for patrimonial
    expect(
      validateDraftAccountInput(
        {
          parentAccountId: null,
          code: '5.03.001',
          description: 'Caixa Geral',
          nature: 'patrimonial',
          operationalClassification: null,
          reason: 'Sem pai estrutural',
        },
        sampleAccounts,
      ),
    ).toMatch(/conta pai estrutural/i)

    // Analytic account used as parent
    expect(
      validateDraftAccountInput(
        {
          parentAccountId: analyticAutoId,
          code: '5.01.001.01',
          description: 'Subconta inválida',
          nature: 'patrimonial',
          operationalClassification: null,
          reason: 'Tentativa sob analítica',
        },
        sampleAccounts,
      ),
    ).toMatch(/não analítica/i)

    // Inactive parent
    expect(
      validateDraftAccountInput(
        {
          parentAccountId: inactiveSectionId,
          code: '5.99.001',
          description: 'Conta sob inativa',
          nature: 'patrimonial',
          operationalClassification: null,
          reason: 'Seção inativa',
        },
        sampleAccounts,
      ),
    ).toMatch(/ativa/i)

    // Parent nature mismatch
    expect(
      validateDraftAccountInput(
        {
          parentAccountId: groupRevenueId,
          code: '1.09.001',
          description: 'Banco sob receita',
          nature: 'patrimonial',
          operationalClassification: null,
          reason: 'Natureza divergente',
        },
        sampleAccounts,
      ),
    ).toMatch(/natureza contábil deve ser compatível/i)

    // Code prefix mismatch
    expect(
      validateDraftAccountInput(
        {
          parentAccountId: sectionInvestmentsId,
          code: '5.03.001',
          description: 'Banco fora da seção 5.01',
          nature: 'patrimonial',
          operationalClassification: null,
          reason: 'Prefixo incorreto',
        },
        sampleAccounts,
      ),
    ).toMatch(/5\.01\./)

    // Duplicate code
    expect(
      validateDraftAccountInput(
        {
          parentAccountId: sectionInvestmentsId,
          code: '5.01.001',
          description: 'Código repetido',
          nature: 'patrimonial',
          operationalClassification: null,
          reason: 'Duplicidade',
        },
        sampleAccounts,
      ),
    ).toMatch(/Já existe uma conta contábil/i)

    // Incompatible operational classification
    expect(
      validateDraftAccountInput(
        {
          parentAccountId: groupPatrimonialId,
          code: '5.03.001',
          description: 'Banco com classificação DRE',
          nature: 'patrimonial',
          operationalClassification: 'fixed',
          reason: 'Classificação indevida',
        },
        sampleAccounts,
      ),
    ).toMatch(/não possuem classificação operacional/i)

    expect(
      validateDraftAccountInput(
        {
          parentAccountId: sectionAnnuitiesId,
          code: '1.01.002',
          description: 'Receita com classificação fixa',
          nature: 'revenue',
          operationalClassification: 'fixed',
          reason: 'Classificação indevida',
        },
        sampleAccounts,
      ),
    ).toMatch(/Recorrente ou Eventual/i)

    expect(
      validateDraftAccountInput(
        {
          parentAccountId: sectionExpenseId,
          code: '3.04.050',
          description: 'Despesa sem classificação',
          nature: 'expense',
          operationalClassification: null,
          reason: 'Classificação ausente',
        },
        sampleAccounts,
      ),
    ).toMatch(/Fixa ou Variável/i)
  })

  it('computes pre-publication configuration pendencies across categories, cash accounts, and Anexo III roles', () => {
    const pendencies = computeDraftConfigurationPendencies({
      accounts: sampleAccounts,
      categories: [
        {
          id: 'cat-1',
          organization_id: orgId,
          name: 'Mensalidade',
          domain: 'member_receivable',
          active: true,
        },
        {
          id: 'cat-2',
          organization_id: orgId,
          name: 'Energia',
          domain: 'institutional_expense',
          active: true,
        },
        {
          id: 'cat-inactive',
          organization_id: orgId,
          name: 'Antiga',
          domain: 'institutional_expense',
          active: false,
        },
      ],
      cash: [
        { id: 'cash-1', organization_id: orgId, name: 'Banco Principal', active: true },
        { id: 'cash-2', organization_id: orgId, name: 'Caixa Geral', active: true },
      ],
      categoryMappings: [
        {
          id: 'm1',
          organization_id: orgId,
          accounting_plan_id: planId,
          category_id: 'cat-1',
          accounting_account_id: analyticRevenueId,
        },
      ],
      cashMappings: [],
      roleMappings: [],
    })

    expect(pendencies.activeCategoryCount).toBe(2)
    expect(pendencies.unmappedActiveCategories.map(c => c.name)).toEqual(['Energia'])
    expect(pendencies.activeFinancialAccountCount).toBe(2)
    expect(pendencies.unmappedActiveFinancialAccounts.map(c => c.name)).toEqual([
      'Banco Principal',
      'Caixa Geral',
    ])
    expect(pendencies.activePatrimonialAnalyticAccounts).toHaveLength(1)
    expect(pendencies.missingRoleCodes).toHaveLength(8)
    expect(pendencies.missingPatrimonialRoleCodes).toHaveLength(6)
    expect(pendencies.hasBlockingPendencies).toBe(true)
    expect(pendencies.needsAdditionalPatrimonialGuidance).toBe(true)
  })

  it('validates initial accounting bootstrap eligibility payloads fail-closed and loads via authorized RPC', async () => {
    const validEligible = {
      organization_id: orgId,
      eligible: true,
      current_competence: '2026-12-01',
      next_future_competence: '2027-01-01',
      published_plan_count: 0,
      has_financial_facts: false,
      has_opening_entries: false,
      has_legacy_records: false,
      blocking_reasons: [],
    }
    const validBlocked = {
      organization_id: orgId,
      eligible: false,
      current_competence: '2026-12-01',
      next_future_competence: '2027-01-01',
      published_plan_count: 1,
      has_financial_facts: false,
      has_opening_entries: false,
      has_legacy_records: false,
      blocking_reasons: ['published_plan_exists'],
    }

    expect(parseAccountingBootstrapEligibility(validEligible, orgId)).toEqual(validEligible)
    expect(parseAccountingBootstrapEligibility(validBlocked, orgId)).toEqual(validBlocked)

    // Foreign organization rejected
    expect(() =>
      parseAccountingBootstrapEligibility({ ...validEligible, organization_id: 'other-org' }, orgId),
    ).toThrow()

    // Contradictory eligible=true with financial facts rejected
    expect(() =>
      parseAccountingBootstrapEligibility({ ...validEligible, has_financial_facts: true }, orgId),
    ).toThrow()

    // Contradictory eligible=true with published_plan_count > 0 rejected
    expect(() =>
      parseAccountingBootstrapEligibility({ ...validEligible, published_plan_count: 1 }, orgId),
    ).toThrow()

    // Unknown blocking reason rejected
    expect(() =>
      parseAccountingBootstrapEligibility(
        { ...validBlocked, blocking_reasons: ['unknown_reason'] },
        orgId,
      ),
    ).toThrow()

    // Invalid competence date format or non-future next competence rejected
    expect(() =>
      parseAccountingBootstrapEligibility({ ...validEligible, current_competence: '2026-12-15' }, orgId),
    ).toThrow()
    expect(() =>
      parseAccountingBootstrapEligibility({ ...validEligible, next_future_competence: '2026-12-01' }, orgId),
    ).toThrow()

    const rpc = vi.fn().mockResolvedValueOnce({ data: validEligible, error: null })
    const client = { rpc } as unknown as SupabaseClient
    const loaded = await loadAccountingBootstrapEligibility(client, orgId)
    expect(loaded).toEqual(validEligible)
    expect(rpc).toHaveBeenCalledWith('read_tenant_accounting_bootstrap_eligibility', {
      p_organization_id: orgId,
    })

    rpc.mockResolvedValueOnce({ data: null, error: { code: '42501' } })
    await expect(loadAccountingBootstrapEligibility(client, orgId)).rejects.toEqual({ code: '42501' })
  })
})
