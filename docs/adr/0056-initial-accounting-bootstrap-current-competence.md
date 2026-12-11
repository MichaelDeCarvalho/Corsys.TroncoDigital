# ADR-0056 — Implantação Contábil Inicial na Competência Corrente (M01/M03)

- **Status:** Accepted
- **Data:** 2026-12-07
- **Decisão aprovada:** `AC-V35-20261207-01`
- **Issue relacionada:** `#92`
- **Base Git de referência:** `b8e6c65a0c77e138874f87d1a35439abeba33a13` (`main`, PR #91 integrado)
- **Migration associada:** `supabase/migrations/20261207150000_v35_m01_m03_initial_accounting_bootstrap.sql`

## Contexto

O ciclo contábil de Lojas (`ADR-0012`, `ADR-0013`, `ADR-0014`, `ADR-0015`, `ADR-0048`, `ADR-0053`) exigia incondicionalmente que qualquer novo plano de contas tivesse início em mês civil estritamente futuro (`valid_from > date_trunc('month', tenant_current_date)::date`). Essa regra protege o histórico financeiro, a imutabilidade de planos publicados e a continuidade contábil quando já existem fatos ou planos publicados.

Contudo, em uma Loja recém-provisionada no onboarding (`M01`) sem nenhum plano publicado e sem fatos financeiros ou saldos anteriores, a exigência de competência estritamente futura impedia o início imediato das operações contábeis na competência corrente, forçando espera até o dia 1º do mês civil seguinte.

## Problema

Como permitir que uma Loja nova crie, valide e publique seu **primeiro** plano de contas com início no dia 1º da competência civil corrente do tenant (`ADR-0048`), preservando integralmente:

1. a proibição de vigência retroativa ou corrente para planos sucessores;
2. a proteção contra reescrita histórica quando já existem fatos financeiros, períodos fechados, saldos iniciais ou registros legados;
3. a linearização transacional contra corridas entre gravações financeiras concorrentes e a publicação inicial;
4. o isolamento multi-tenant, as permissões `accounting.manage`, o bloqueio de assinatura suspensa/cancelada e a revogação permanente de `public.publish_accounting_plan`.

## Decisão

Adotar o modo restrito e determinístico de **implantação contábil inicial (`initial_current_competence`)**, implementado de forma aditiva em `supabase/migrations/20261207150000_v35_m01_m03_initial_accounting_bootstrap.sql`:

1. **Avaliação centralizada no servidor (`private.tenant_initial_accounting_bootstrap_status(uuid)`):**
   - Calcula a competência civil corrente do tenant usando exclusivamente `date_trunc('month', private.tenant_current_date(p_organization_id))::date` (`ADR-0048`).
   - Considera a organização elegível para implantação inicial **somente quando todas as condições abaixo forem verdadeiras simultaneamente**:
     - zero planos contábeis com `status = 'published'` na organização;
     - zero fatos financeiros canônicos e zero eventos/períodos financeiros fechados em todas as tabelas financeiras canônicas da organização (receitas, despesas, cobranças, pagamentos, estornos, acordos, transferências, conciliações, movimentações institucionais, doações/ágapes, fechamentos mensais e eventos de encerramento);
     - zero saldos iniciais em `public.account_opening_entries`;
     - zero registros legados impeditivos em `public.legacy_financial_records`.
   - Qualquer violação resulta em `initial_bootstrap_eligible = false` com lista explícita e determinística de motivos (`blocking_reasons`).

2. **Leitura governada de elegibilidade (`public.read_tenant_accounting_bootstrap_eligibility(uuid)`):**
   - Exige `private.require_permission(p_organization_id, 'accounting.manage')` e `private.tenant_write_allowed(p_organization_id)`.
   - Concedida apenas a `authenticated` (`anon`/`public` revogados).

3. **Rascunho inicial na competência corrente (`public.create_tenant_accounting_draft`):**
   - Mantém a assinatura pública e o comportamento idempotente (`idempotency_begin` antes da checagem dinâmica para preservar replay de operações já concluídas).
   - Permite `p_valid_from = v_current_month` exclusivamente quando `initial_bootstrap_eligible = true` sob lock `SELECT ... FROM public.organizations WHERE id = p_organization_id FOR UPDATE`.
   - Mantém rejeição fail-closed (`SQLSTATE 22023`) para qualquer data anterior à competência corrente ou para competência corrente quando inelegível.
   - Registra `bootstrap_mode` e `current_competence` na auditoria (`audit_logs`).

4. **Pré-publicação (`public.preview_accounting_plan_publication`):**
   - Deixa de emitir o bloqueio `nonfuture_start` para `valid_from = v_current_month` **somente** quando `initial_bootstrap_eligible = true`.
   - Preserva integralmente os bloqueios de sobreposição, contas analíticas insuficientes, papéis obrigatórios do Anexo III (`ADR-0053`), contas financeiras ativas não mapeadas, categorias ativas não mapeadas e vigência retroativa.
   - Retorna metadados adicionais retrocompatíveis (`current_competence`, `bootstrap_mode`, `initial_bootstrap_eligible`, `published_plan_count`, `has_financial_facts`, `has_opening_entries`, `has_legacy_records`, `bootstrap_blocking_reasons`).

5. **Publicação governada com barreira transacional contra concorrência (`public.publish_validated_accounting_plan` + triggers `FOR SHARE`):**
   - Mantém `public.publish_accounting_plan` permanentemente revogada de `public, anon, authenticated`.
   - Sob `SELECT ... FROM public.organizations WHERE id = p_organization_id FOR UPDATE` e lock `FOR UPDATE` no plano, revalida explicitamente `private.tenant_initial_accounting_bootstrap_status` antes da pré-publicação e da publicação, falhando fechado (`SQLSTATE 23514`) caso qualquer fato financeiro, saldo inicial, registro legado ou plano publicado tenha sido inserido entre a criação do rascunho e a publicação.
   - Triggers `BEFORE INSERT` nas tabelas-raiz de fatos financeiros (`private.guard_tenant_financial_fact_vs_accounting_bootstrap()`) adquirem `SELECT 1 FROM public.organizations WHERE id = NEW.organization_id FOR SHARE`, serializando estritamente inserções financeiras concorrentes contra o lock `FOR UPDATE` da publicação inicial, sem introduzir contenção entre escritas financeiras normais (locks `FOR SHARE` são compatíveis entre si) e sem criar inversão de ordem de locks/deadlocks.

6. **Jornada coerente no frontend (`AccountingPlans`, `AccountingPrepublication`, `FinancialStructure`):**
   - `AccountingPlans` expõe consulta sob demanda de elegibilidade da competência atual, atalho de preenchimento `YYYY-MM`, explicação explícita de motivos de inelegibilidade e checklist completo de implantação inicial (rascunho -> contas analíticas -> contas financeiras -> categorias -> papéis Anexo III -> pré-publicação -> publicação).
   - `AccountingPrepublication` interpreta e valida estritamente os metadados opcionais de bootstrap inicial, sinalizando quando a competência corrente está autorizada ou bloqueada.
   - `FinancialStructure` explicita que categorias ativas só podem ser criadas livremente antes da publicação do primeiro plano; após publicado, novas categorias exigem criação inativa vinculada a um plano sucessor futuro.

## Alternativas consideradas

1. **Manter exigência universal de mês futuro e usar plano fictício futuro ou ajuste manual de relógio:** descartado porque impede a operação real da Loja na competência de entrada e viola a política de não manipulação de relógios.
2. **Permitir vigência corrente para qualquer rascunho sem checagem de fatos ou sem barreira de concorrência:** descartado por permitir alteração retroativa/corrente sobre fatos já ocorridos e por deixar janela de corrida (TOCTOU) entre `preview`/`publish` e gravações financeiras simultâneas.
3. **Lock exclusivo (`FOR UPDATE`) na organização em toda escrita financeira:** descartado por causar contenção desnecessária entre lançamentos financeiros paralelos no mesmo tenant; `FOR SHARE` nas escritas financeiras vs `FOR UPDATE` na publicação inicial garante exclusão mútua exatamente na fronteira crítica com zero contenção no caminho quente normal.

## Consequências

- Lojas recém-provisionadas podem concluir a implantação contábil e iniciar operações financeiras completas (receitas, despesas, Diário, Razão e DRE Gerencial) já na competência civil corrente.
- Lojas com histórico (plano publicado, fatos financeiros, saldos iniciais ou registros legados) permanecem estritamente sujeitas à regra de início em mês civil futuro (`valid_from > current_month`).
- O comportamento pós-publicação de `create_tenant_financial_category` permanece intacto: antes do primeiro plano publicado, categorias iniciais podem nascer ativas e ser vinculadas ao rascunho; após publicação, novas categorias continuam exigindo fluxo governado via plano sucessor futuro.

## Trade-offs e riscos

- **Lista de tabelas de fatos financeiros no helper SQL:** toda futura tabela canônica de fatos financeiros introduzida na V35+ deve ser incluída tanto em `private.tenant_initial_accounting_bootstrap_status` quanto no conjunto de triggers `FOR SHARE` quando atuar como fato raiz, evitando lacunas de detecção.
- **Advisor Supabase `0029_authenticated_security_definer_function_executable`:** a nova RPC `public.read_tenant_accounting_bootstrap_eligibility` segue o padrão intencional `SECURITY DEFINER` com `search_path = ''`, revogação de `anon`/`public` e checagem server-side `private.require_permission` + `tenant_write_allowed`.
- **Verificação pendente de PostgreSQL 17:** o gate descartável `scripts/check_initial_accounting_bootstrap_pg.py` (incluindo corrida real em duas conexões simultâneas) foi integrado ao workflow `.github/workflows/foundation-checks.yml` e depende de execução no CI (`postgres:17`) e homologação controlada em DEV antes de qualquer promoção.

## Impacto em segurança

- Fail-closed em todas as fronteiras (backend e parser frontend).
- Nenhuma ampliação de permissões (`accounting.manage` obrigatório; `authenticated` exclusivo; `anon`/`public` revogados; `publish_accounting_plan` continua revogada).
- Isolamento estrito por `organization_id`, bloqueio de assinatura suspensa/cancelada (`tenant_write_allowed`) e auditoria explícita de `bootstrap_mode` e `current_competence`.
- Proteção determinística contra TOCTOU entre escrita financeira concorrente e publicação inicial.

## Impacto em dados e migrations

- Migration exclusivamente aditiva: `supabase/migrations/20261207150000_v35_m01_m03_initial_accounting_bootstrap.sql`.
- Nenhuma alteração em migrations anteriores, nenhum dado histórico alterado, nenhum plano publicado reaberto.
- Sem mudança destrutiva de schema; apenas funções `private`/`public` e triggers `BEFORE INSERT` leves (`FOR SHARE`).

## Rollout

1. Integração do pacote via PR revisável sobre `b8e6c65a0c77e138874f87d1a35439abeba33a13`.
2. Execução obrigatória do CI (`foundation-checks.yml`), incluindo `check_sql.py`, `check_v35_preservation.py`, Vitest, `typecheck`, build e `scripts/check_initial_accounting_bootstrap_pg.py` em PostgreSQL 17 descartável.
3. Aplicação exclusiva em Supabase DEV e homologação ponta a ponta de uma Loja nova fictícia na competência corrente (rascunho -> contas -> mapeamentos -> publicação -> receita/despesa -> Diário/Razão/DRE) + testes negativos.
4. Nenhuma ação em Beta ou PROD sem fechamento formal da V35 e autorização explícita.

## Rollback

- Como a migration é aditiva (substituição de funções, nova função de elegibilidade e triggers `FOR SHARE`), o rollback consiste em nova migration corretiva que remova os triggers `trg_guard_financial_fact_vs_accounting_bootstrap`, revogue/remova `read_tenant_accounting_bootstrap_eligibility` e `private.tenant_initial_accounting_bootstrap_status`, e restaure as definições anteriores de `create_tenant_accounting_draft`, `preview_accounting_plan_publication` e `publish_validated_accounting_plan` preservando planos eventualmente já publicados.

## PR / Commit relacionado

- Base: `b8e6c65a0c77e138874f87d1a35439abeba33a13` (`main`, PR #91)
- Issue: `#92` — Decisão aprovada `AC-V35-20261207-01`
- Patch incremental preparado: `m01-m03-initial-accounting-bootstrap.patch`
