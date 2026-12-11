import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { vi } from 'vitest'
import { AccountingPlans } from './AccountingPlans'
import { endOfMonth } from '../lib/accounting-plans'
const uuid='faaf76e4-d796-430f-929f-71df5beaf832'
const plan='a752dda8-4ef0-4c58-9d3b-b8fee14ec624'
const cat='dc24feaf-e897-483b-9c47-3b242289a40f'
const revenue='24162417-2416-4416-8416-241624162416'
function mock(mode:'draft'|'published'|'none'|'foreign'='draft'){
 const rows:Record<string,unknown[]>={
  accounting_plans:mode==='none'?[]:[{id:plan,organization_id:mode==='foreign'?'foreign':'org',name:'Plano 2032',status:mode==='published'?'published':'draft',valid_from:'2032-01-01',valid_to:'2032-12-31'}],
  accounting_plan_templates:[{id:uuid,name:'Plano padrão Corsys',version:1,active:true}],
  financial_categories:[{id:cat,organization_id:'org',name:'Mensalidade',domain:'member_receivable',active:true}],
  financial_accounts:[{id:uuid,organization_id:'org',name:'Banco',active:true}],
  accounting_accounts:[{id:revenue,organization_id:'org',accounting_plan_id:plan,code:'1.1',description:'Receita mensalidade',row_type:'analytic',nature:'revenue',active:true,parent_account_id:null}],
  financial_category_account_mappings:[],financial_account_accounting_mappings:[],
 }
 const from=vi.fn((table:string)=>{
  const chain={select:()=>chain,eq:()=>chain,order:()=>chain,limit:()=>chain,abortSignal:()=>Promise.resolve({data:rows[table],error:null})}
  return chain
 })
 const rpc=vi.fn().mockResolvedValue({data:uuid,error:null})
 return {client:{from,rpc} as unknown as SupabaseClient,rpc,from}
}
describe('Accounting plan draft UI',()=>{
 it('calculates February end in leap and ordinary years',()=>{
  expect(endOfMonth('2032-02')).toBe('2032-02-29')
  expect(endOfMonth('2031-02')).toBe('2031-02-28')
  expect(()=>endOfMonth('2032-13')).toThrow()
 })
 it('creates only a draft from the 91-account template with first/last dates',async()=>{
  const {client,rpc}=mock()
  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByLabelText('Nome do plano')
  fireEvent.change(screen.getByLabelText('Nome do plano'),{target:{value:'Plano 2033'}})
  fireEvent.change(screen.getByLabelText('Mês inicial futuro'),{target:{value:'2033-01'}})
  fireEvent.change(screen.getByLabelText('Mês final'),{target:{value:'2033-12'}})
  fireEvent.change(screen.getByLabelText('Modelo contábil'),{target:{value:uuid}})
  fireEvent.change(screen.getByLabelText('Motivo do rascunho'),{target:{value:'Novo plano anual'}})
  fireEvent.submit(screen.getByRole('form',{name:'Criar rascunho contábil'}))
  await screen.findByText('Plano ou vínculo salvo. Histórico atualizado.')
  expect(rpc).toHaveBeenCalledWith('create_tenant_accounting_draft',expect.objectContaining({
   p_organization_id:'org',p_source_kind:'template',p_source_id:uuid,
   p_valid_from:'2033-01-01',p_valid_to:'2033-12-31',
  }))
  expect(rpc).not.toHaveBeenCalledWith('publish_accounting_plan',expect.anything())
 })
 it('creates a category mapping with no existing account expected',async()=>{
  const {client,rpc}=mock()
  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByLabelText('Cadastro da Loja')
  fireEvent.change(screen.getByLabelText('Cadastro da Loja'),{target:{value:cat}})
  fireEvent.change(screen.getByLabelText('Conta contábil analítica compatível'),{target:{value:revenue}})
  fireEvent.change(screen.getByLabelText('Motivo do vínculo'),{target:{value:'Classificar mensalidade'}})
  fireEvent.submit(screen.getByRole('form',{name:'Configurar vínculo contábil'}))
  await screen.findByText('Plano ou vínculo salvo. Histórico atualizado.')
  expect(rpc).toHaveBeenCalledWith('set_draft_accounting_mapping',expect.objectContaining({
   p_organization_id:'org',p_accounting_plan_id:plan,p_kind:'category',
   p_source_id:cat,p_accounting_account_id:revenue,p_expected_account_id:null,
  }))
 })
 it('keeps published plans strictly read only',async()=>{
  const {client,rpc}=mock('published')
  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByText(/Plano publicado — somente leitura/)
  expect(screen.queryByRole('form',{name:'Configurar vínculo contábil'})).not.toBeInTheDocument()
  expect(rpc).not.toHaveBeenCalled()
 })
 it('rejects a foreign plan even if the API returns it',async()=>{
  const {client,rpc}=mock('foreign')
  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByText('Não foi possível carregar planos e catálogos contábeis.')
  expect(screen.queryByLabelText('Cadastro da Loja')).not.toBeInTheDocument()
  expect(rpc).not.toHaveBeenCalled()
 })
 it('resends uncertain draft creation using the same key and payload',async()=>{
  const {client,rpc}=mock('none')
  rpc.mockRejectedValueOnce(new Error('network'))
  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByLabelText('Nome do plano')
  fireEvent.change(screen.getByLabelText('Nome do plano'),{target:{value:'Plano 2033'}})
  fireEvent.change(screen.getByLabelText('Mês inicial futuro'),{target:{value:'2033-01'}})
  fireEvent.change(screen.getByLabelText('Mês final'),{target:{value:'2033-12'}})
  fireEvent.change(screen.getByLabelText('Modelo contábil'),{target:{value:uuid}})
  fireEvent.change(screen.getByLabelText('Motivo do rascunho'),{target:{value:'Plano anual'}})
  fireEvent.submit(screen.getByRole('form',{name:'Criar rascunho contábil'}))
  await screen.findByRole('button',{name:'Verificar envio'})
  expect(screen.getByRole('button',{name:'Criar rascunho'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'Verificar envio'}))
  await waitFor(()=>expect(rpc).toHaveBeenCalledTimes(2))
  expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0])
 })
 it('blocks stale mapping and requires refresh before further edits',async()=>{
  const {client,rpc}=mock()
  rpc.mockResolvedValueOnce({data:null,error:{code:'40001'}})
  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByLabelText('Cadastro da Loja')
  fireEvent.change(screen.getByLabelText('Cadastro da Loja'),{target:{value:cat}})
  fireEvent.change(screen.getByLabelText('Conta contábil analítica compatível'),{target:{value:revenue}})
  fireEvent.change(screen.getByLabelText('Motivo do vínculo'),{target:{value:'Mudança contábil'}})
  fireEvent.submit(screen.getByRole('form',{name:'Configurar vínculo contábil'}))
  await screen.findByText('O vínculo mudou. Atualize os planos antes de tentar novamente.')
  expect(screen.getByRole('button',{name:'Salvar vínculo'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'Atualizar planos'}))
  await waitFor(()=>expect(screen.getByRole('button',{name:'Criar rascunho'})).not.toBeDisabled())
 })

 it('displays pre-publication pendencies and patrimonial governance guidance on draft plans',async()=>{
  const {client}=mock()
  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByRole('heading',{name:'Pendências de configuração antes da publicação'})
  expect(screen.getByText(/1 de 1 categorias financeiras ativas/i)).toBeInTheDocument()
  expect(screen.getByText(/1 de 1 contas financeiras ativas/i)).toBeInTheDocument()
  expect(screen.getByText(/8 de 8 papéis estruturais \(Anexo III\)/i)).toBeInTheDocument()
  expect(screen.getByText(/não mapeie caixa ou bancos em contas de bens ou tributos/i)).toBeInTheDocument()
 })

 it('hides draft analytic account creation and pendency panel on published plans',async()=>{
  const {client}=mock('published')
  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByText(/Plano publicado — somente leitura/)
  expect(screen.queryByRole('form',{name:'Cadastrar conta analítica no rascunho'})).not.toBeInTheDocument()
  expect(screen.queryByRole('heading',{name:'Pendências de configuração antes da publicação'})).not.toBeInTheDocument()
 })

 it('registers a patrimonial analytic account in draft and allows mapping a financial account right after',async()=>{
  const groupPatrimonial='55555555-5555-4555-8555-555555555555'
  const createdBankAccount='66666666-6666-4666-8666-666666666666'
  const mappingId='77777777-7777-4777-8777-777777777777'
  const accounts:Record<string,unknown>[]=[
   {id:revenue,organization_id:'org',accounting_plan_id:plan,code:'1.1',description:'Receita mensalidade',row_type:'analytic',nature:'revenue',operational_classification:'recurring',active:true,parent_account_id:null},
   {id:groupPatrimonial,organization_id:'org',accounting_plan_id:plan,code:'5',description:'CONTAS PATRIMONIAIS / FORA DO DRE',row_type:'group',nature:'patrimonial',operational_classification:null,active:true,parent_account_id:null},
  ]
  const cashMappings:Record<string,unknown>[]=[]
  const rows:Record<string,unknown[]>={
   accounting_plans:[{id:plan,organization_id:'org',name:'Plano 2032',status:'draft',valid_from:'2032-01-01',valid_to:'2032-12-31'}],
   accounting_plan_templates:[{id:uuid,name:'Plano padrão Corsys',version:1,active:true}],
   financial_categories:[{id:cat,organization_id:'org',name:'Mensalidade',domain:'member_receivable',active:true}],
   financial_accounts:[{id:uuid,organization_id:'org',name:'Banco Principal',active:true}],
   accounting_accounts:accounts,
   financial_category_account_mappings:[],
   financial_account_accounting_mappings:cashMappings,
   accounting_plan_role_mappings:[],
  }
  const from=vi.fn((table:string)=>{
   const chain={select:()=>chain,eq:()=>chain,order:()=>chain,limit:()=>chain,abortSignal:()=>Promise.resolve({data:[...(rows[table]??[])],error:null})}
   return chain
  })
  const rpc=vi.fn(async(name:string,args:Record<string,unknown>)=>{
   if(name==='create_draft_accounting_account_idempotent'){
    accounts.push({
     id:createdBankAccount,organization_id:'org',accounting_plan_id:plan,
     code:args.p_code,description:args.p_description,nature:args.p_nature,
     row_type:'analytic',operational_classification:args.p_operational_classification,
     active:true,parent_account_id:args.p_parent_account_id,
    })
    return {data:createdBankAccount,error:null}
   }
   if(name==='set_draft_accounting_mapping'){
    cashMappings.push({id:mappingId,organization_id:'org',accounting_plan_id:plan,financial_account_id:args.p_source_id,accounting_account_id:args.p_accounting_account_id})
    return {data:mappingId,error:null}
   }
   return {data:uuid,error:null}
  })
  const client={from,rpc} as unknown as SupabaseClient

  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByRole('form',{name:'Cadastrar conta analítica no rascunho'})

  fireEvent.change(screen.getByLabelText('Conta pai estrutural'),{target:{value:groupPatrimonial}})
  fireEvent.change(screen.getByLabelText('Código da conta analítica'),{target:{value:'5.03.001'}})
  fireEvent.change(screen.getByLabelText('Descrição da conta'),{target:{value:'Banco Conta Movimento'}})
  fireEvent.change(screen.getByLabelText('Justificativa do cadastro'),{target:{value:'Conta patrimonial própria para conta bancária'}})
  fireEvent.submit(screen.getByRole('form',{name:'Cadastrar conta analítica no rascunho'}))

  await screen.findByText('Conta analítica cadastrada no rascunho. Histórico atualizado.')
  expect(rpc).toHaveBeenCalledWith('create_draft_accounting_account_idempotent',expect.objectContaining({
   p_organization_id:'org',
   p_accounting_plan_id:plan,
   p_parent_account_id:groupPatrimonial,
   p_code:'5.03.001',
   p_description:'Banco Conta Movimento',
   p_nature:'patrimonial',
   p_operational_classification:null,
   p_reason:'Conta patrimonial própria para conta bancária',
   p_idempotency_key:expect.any(String),
  }))

  // Now map Banco Principal to the newly registered patrimonial account
  await screen.findByText('5.03.001')
  fireEvent.change(screen.getByLabelText('Tipo de origem'),{target:{value:'financial_account'}})
  fireEvent.change(screen.getByLabelText('Cadastro da Loja'),{target:{value:uuid}})
  fireEvent.change(screen.getByLabelText('Conta contábil analítica compatível'),{target:{value:createdBankAccount}})
  fireEvent.change(screen.getByLabelText('Motivo do vínculo'),{target:{value:'Vincular conta bancária à conta patrimonial própria'}})
  fireEvent.submit(screen.getByRole('form',{name:'Configurar vínculo contábil'}))

  await screen.findByText('Plano ou vínculo salvo. Histórico atualizado.')
  expect(rpc).toHaveBeenCalledWith('set_draft_accounting_mapping',expect.objectContaining({
   p_organization_id:'org',
   p_accounting_plan_id:plan,
   p_kind:'financial_account',
   p_source_id:uuid,
   p_accounting_account_id:createdBankAccount,
   p_expected_account_id:null,
  }))
 })

 it('blocks incompatible hierarchy client-side and surfaces duplicate code, permission, and published errors',async()=>{
  const groupPatrimonial='55555555-5555-4555-8555-555555555555'
  const rows:Record<string,unknown[]>={
   accounting_plans:[{id:plan,organization_id:'org',name:'Plano 2032',status:'draft',valid_from:'2032-01-01',valid_to:'2032-12-31'}],
   accounting_plan_templates:[{id:uuid,name:'Plano padrão Corsys',version:1,active:true}],
   financial_categories:[{id:cat,organization_id:'org',name:'Mensalidade',domain:'member_receivable',active:true}],
   financial_accounts:[{id:uuid,organization_id:'org',name:'Banco',active:true}],
   accounting_accounts:[
    {id:groupPatrimonial,organization_id:'org',accounting_plan_id:plan,code:'5',description:'CONTAS PATRIMONIAIS',row_type:'group',nature:'patrimonial',operational_classification:null,active:true,parent_account_id:null},
   ],
   financial_category_account_mappings:[],
   financial_account_accounting_mappings:[],
   accounting_plan_role_mappings:[],
  }
  const from=vi.fn((table:string)=>{
   const chain={select:()=>chain,eq:()=>chain,order:()=>chain,limit:()=>chain,abortSignal:()=>Promise.resolve({data:rows[table],error:null})}
   return chain
  })
  const rpc=vi.fn()
   .mockResolvedValueOnce({data:null,error:{code:'23505'}})
   .mockResolvedValueOnce({data:null,error:{code:'42501'}})
   .mockResolvedValueOnce({data:null,error:{code:'55000'}})
   .mockResolvedValueOnce({data:null,error:{code:'PT409'}})
  const client={from,rpc} as unknown as SupabaseClient

  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByRole('form',{name:'Cadastrar conta analítica no rascunho'})

  // Invalid prefix relative to parent '5'
  fireEvent.change(screen.getByLabelText('Conta pai estrutural'),{target:{value:groupPatrimonial}})
  fireEvent.change(screen.getByLabelText('Código da conta analítica'),{target:{value:'1.03.001'}})
  fireEvent.change(screen.getByLabelText('Descrição da conta'),{target:{value:'Prefixo errado'}})
  fireEvent.change(screen.getByLabelText('Justificativa do cadastro'),{target:{value:'Teste de hierarquia'}})
  fireEvent.submit(screen.getByRole('form',{name:'Cadastrar conta analítica no rascunho'}))
  await screen.findByText(/O código da conta deve iniciar com "5\."/)
  expect(rpc).not.toHaveBeenCalled()

  // Server 23505 duplicate code
  fireEvent.change(screen.getByLabelText('Código da conta analítica'),{target:{value:'5.03.001'}})
  fireEvent.submit(screen.getByRole('form',{name:'Cadastrar conta analítica no rascunho'}))
  await screen.findByText('Já existe uma conta contábil com este código neste plano. Informe um código único.')

  // Server 42501 permission denied
  fireEvent.submit(screen.getByRole('form',{name:'Cadastrar conta analítica no rascunho'}))
  await screen.findByText('Acesso negado para alterar o plano contábil.')

  // Server 55000 published plan immutability
  fireEvent.submit(screen.getByRole('form',{name:'Cadastrar conta analítica no rascunho'}))
  await screen.findByText('O plano publicado é imutável. Crie um sucessor.')

  // Server PT409 concurrency conflict locks form until refresh
  fireEvent.submit(screen.getByRole('form',{name:'Cadastrar conta analítica no rascunho'}))
  await screen.findByText('Conflito concorrente ao cadastrar a conta. Atualize os planos antes de tentar novamente.')
  expect(screen.getByRole('button',{name:'Cadastrar conta analítica'})).toBeDisabled()
 })

 it('reconciles uncertain draft account registration with identical idempotency key',async()=>{
  const {client,rpc}=mock()
  rpc.mockRejectedValueOnce(new Error('network'))
  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByRole('form',{name:'Cadastrar conta analítica no rascunho'})

  // Plan has no patrimonial structural parent in default mock, so root patrimonial account is allowed
  fireEvent.change(screen.getByLabelText('Código da conta analítica'),{target:{value:'5.03.001'}})
  fireEvent.change(screen.getByLabelText('Descrição da conta'),{target:{value:'Caixa Geral'}})
  fireEvent.change(screen.getByLabelText('Justificativa do cadastro'),{target:{value:'Cadastro para caixa'}})
  fireEvent.submit(screen.getByRole('form',{name:'Cadastrar conta analítica no rascunho'}))

  await screen.findByRole('button',{name:'Verificar envio'})
  expect(screen.getByRole('button',{name:'Cadastrar conta analítica'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'Verificar envio'}))
  await waitFor(()=>expect(rpc).toHaveBeenCalledTimes(2))
  expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0])
  expect(rpc.mock.calls[0][0]).toBe('create_draft_accounting_account_idempotent')
  await screen.findByText('Conta analítica cadastrada no rascunho. Histórico atualizado.')
 })

 it('verifies initial bootstrap eligibility on demand and allows creating a draft in the current competence',async()=>{
  const {client,rpc}=mock('none')
  rpc
   .mockResolvedValueOnce({
    data:{
     organization_id:'org',
     eligible:true,
     current_competence:'2026-12-01',
     next_future_competence:'2027-01-01',
     published_plan_count:0,
     has_financial_facts:false,
     has_opening_entries:false,
     has_legacy_records:false,
     blocking_reasons:[],
    },
    error:null,
   })
   .mockResolvedValueOnce({data:uuid,error:null})

  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByRole('heading',{name:'Implantação contábil inicial'})
  fireEvent.click(screen.getByRole('button',{name:'Verificar elegibilidade da competência atual'}))

  await screen.findByText(/Elegível para implantação inicial na competência atual \(2026-12\)/)
  expect(rpc).toHaveBeenNthCalledWith(1,'read_tenant_accounting_bootstrap_eligibility',{
   p_organization_id:'org',
  })

  fireEvent.click(screen.getByRole('button',{name:'Usar competência atual (2026-12)'}))
  expect(screen.getByLabelText('Mês inicial (competência atual ou futura)')).toHaveValue('2026-12')
  expect(screen.getByLabelText('Mês final')).toHaveValue('2026-12')

  fireEvent.change(screen.getByLabelText('Nome do plano'),{target:{value:'Plano Inicial 2026'}})
  fireEvent.change(screen.getByLabelText('Modelo contábil'),{target:{value:uuid}})
  fireEvent.change(screen.getByLabelText('Motivo do rascunho'),{target:{value:'Implantação contábil inicial da Loja'}})
  fireEvent.submit(screen.getByRole('form',{name:'Criar rascunho contábil'}))

  await screen.findByText('Plano ou vínculo salvo. Histórico atualizado.')
  expect(rpc).toHaveBeenNthCalledWith(2,'create_tenant_accounting_draft',expect.objectContaining({
   p_organization_id:'org',
   p_valid_from:'2026-12-01',
   p_valid_to:'2026-12-31',
   p_source_kind:'template',
   p_source_id:uuid,
  }))
 })

 it('surfaces server blocking reasons when initial bootstrap is ineligible and distinguishes successor mode for published tenants',async()=>{
  const {client,rpc}=mock('none')
  rpc.mockResolvedValueOnce({
   data:{
    organization_id:'org',
    eligible:false,
    current_competence:'2026-12-01',
    next_future_competence:'2027-01-01',
    published_plan_count:0,
    has_financial_facts:true,
    has_opening_entries:true,
    has_legacy_records:false,
    blocking_reasons:['financial_facts_exist','opening_entries_exist'],
   },
   error:null,
  })

  const {unmount}=render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByRole('heading',{name:'Implantação contábil inicial'})
  fireEvent.click(screen.getByRole('button',{name:'Verificar elegibilidade da competência atual'}))

  await screen.findByText(/Competência atual indisponível: informe vigência a partir de 2027-01/)
  expect(screen.getByText(/Já existem fatos financeiros ou períodos encerrados/)).toBeInTheDocument()
  expect(screen.getByText(/Já existe saldo de abertura registrado/)).toBeInTheDocument()
  expect(screen.queryByRole('button',{name:/Usar competência atual/})).not.toBeInTheDocument()
  unmount()

  const pub=mock('published')
  render(<AccountingPlans client={pub.client} organizationId="org"/>)
  await screen.findByRole('heading',{name:'Plano sucessor — vigência futura obrigatória'})
  expect(screen.queryByRole('button',{name:'Verificar elegibilidade da competência atual'})).not.toBeInTheDocument()
  expect(pub.rpc).not.toHaveBeenCalled()
 })

 it('fails closed when eligibility check returns permission denied or draft rejects non-eligible current month',async()=>{
  const {client,rpc}=mock('none')
  rpc
   .mockResolvedValueOnce({data:null,error:{code:'42501'}})
   .mockResolvedValueOnce({data:null,error:{code:'22023'}})

  render(<AccountingPlans client={client} organizationId="org"/>)
  await screen.findByRole('button',{name:'Verificar elegibilidade da competência atual'})
  fireEvent.click(screen.getByRole('button',{name:'Verificar elegibilidade da competência atual'}))
  await screen.findByText('Seu perfil ou a assinatura da Loja não autoriza verificar a implantação contábil inicial.')

  fireEvent.change(screen.getByLabelText('Nome do plano'),{target:{value:'Plano Atual Bloqueado'}})
  fireEvent.change(screen.getByLabelText('Mês inicial futuro'),{target:{value:'2026-12'}})
  fireEvent.change(screen.getByLabelText('Mês final'),{target:{value:'2026-12'}})
  fireEvent.change(screen.getByLabelText('Modelo contábil'),{target:{value:uuid}})
  fireEvent.change(screen.getByLabelText('Motivo do rascunho'),{target:{value:'Teste bloqueio'}})
  fireEvent.submit(screen.getByRole('form',{name:'Criar rascunho contábil'}))

  await screen.findByText(/a competência atual só é permitida na implantação inicial sem plano publicado e sem histórico financeiro/)
 })
})
