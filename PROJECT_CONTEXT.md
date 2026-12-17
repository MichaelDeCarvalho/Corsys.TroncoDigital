## Estado vigente — ADR-0058 no DEV (17/12/2026)

Implementação SEC-V35-MFA-ENROLL-001 integrada em main funcional `7c32c8be`. CI 50052950310 4/4, 784/784 testes. Migration DEV `20261217153533` e Edge MFA ACTIVE v1 com JWT obrigatório. Cloudflare Workers Builds DEV SUCCESS, login público acessível. Os dois MASTER existentes seguem enrolled com sessões AAL2 vinculadas, H02 histórico permanece inelegível, nenhum fator ou usuário existente removido. Homologação Auth/HTTP real, CORS, tráfego exato e triagem npm (1 crítico, 4 altos, 1 moderado) pendentes; não declarar M05 encerrada nem autorizar Beta/PROD. Ver SESSION_HANDOFF.md e reconciliação DEV.

---

## Checkpoint Chat — PR #97, regressão de revogação (17/12/2026)

- HEAD `4027653c566348e3b8b80c61b0ee3ddb1365a95e`: backup/restore PG17 49968233479 PASS; static/frontend/onboarding PASS. Foundation 49968235401, job 154019886776, executou T21, T22 e o teste de incidente subsequente até a revogação de acesso. O RPC histórico de revogação falhou com 22023 porque o novo trigger exigia finalidade de recuperação para um registro terminal de revogação. Regressão real de compatibilidade, não falha de asserção.
- Correção candidata: classificação server-side `security_revocation` exclusivamente para `compromised_revocation / revoked_access`, sem depender de texto. A guarda ADR-0057 de ator, autorização e imutabilidade permanece intacta; a finalidade não pode ser usada no RPC de registro de recuperação nem habilitar recadastramento. Testes adicionais de negativa VIEWER/AAL1, replay, imutabilidade, supressão da elegibilidade e preservação dos fatos. Nenhum registro histórico é alterado.
- CI do novo candidato pendente. Sem merge, migration aplicada, deploy, Auth hospedado, Gemini/Work ou PROD.

---

## MFA — checkpoint de integração PR #97 (16/12/2026)

SEC-V35-MFA-ENROLL-001 permanece requisito obrigatório da V35. Candidato R2 em branch de revisão; CI identificou duas incompatibilidades nos testes descartáveis. Ajustes delimitados ao contrato SQLSTATE T17, fixture de backup PG17 e controles residuais de finalidade/lease. Sem expansão de escopo e sem produção. Novo CI pendente.

---

## M05 — Cadastramento Inicial e Recadastramento Autorizado de MFA pela Interface (`SEC-V35-MFA-ENROLL-001` / `R2`, `ADR-0058`, 16/12/2026)

Sobre `b5e87a191e8d39d6ecd32e76dd59a8ceb3abd622` (`main`, CI 738 testes / 4/4 gates), consolidada no patch incremental revisável (`sec-v35-mfa-enroll-001.patch`) a implementação completa e as remediações `R1` (`MFA-01` a `MFA-08`) e `R2` (`R1-01` a `R1-05`) do cadastramento inicial (`initial_provisioning`) e recadastramento autorizado após recuperação com dupla aprovação (`authorized_recovery`) de MFA TOTP pela interface, preservando integralmente `ADR-0037`, `ADR-0057`, as 21 telas piloto, os fatores `MASTER` existentes no DEV e o registro QA `eb360b7e-13ea-4c2b-b6c0-53342723d65e` intacto (sem UUID hardcoded e sem `UPDATE`/`DELETE` em registros históricos). A migration aditiva `supabase/migrations/20261216120000_v35_m05_mfa_enrollment_governance.sql` utiliza CTE PostgreSQL válida (`R1-01`) na reconciliação de contas `platform_staff` existentes contra `auth.mfa_factors` reais mantendo default seguro `'pending_initial_enrollment'` (`MFA-01`), vincula identidade, `mfa_authorized_factor_id` e sessão `AAL2` ativa (`MFA-02`/`MFA-03`), registra snapshot imutável `expected_old_factor_ids` restringindo exclusões na Edge Function `mfa-recovery-reset` e em `finish_mfa_recovery_factor_reset` (`MFA-04`/`R1-02`), adiciona `claim_id` com lease de 2 min, revalidação `verify_mfa_recovery_factor_reset_claim` pré-exclusão e reconciliação auditada `reconcile_mfa_recovery_factor_reset_idempotent` somente leitura sobre `auth.*` (`R1-03`), aplica contenção global da identidade em `recovery_pending_reenroll` sem mutar RBAC de outras organizações e bloqueia `tenant_admin` multi-org/staff + exige papel canônico `ADMIN` (`MFA-05`/`R1-04`), expõe provisionamento/autorização inicial em **Equipe e Segurança** (`MFA-06`), aplica limpeza escopada e revalidada em `MfaGate.tsx` (`MFA-07`) e introduz `operational_purpose` com default `'legacy_unclassified'`, imutabilidade estrita e atribuição server-side determinística na criação (`MFA-08`/`R1-05`). Testes Vitest (`784` testes em `100` arquivos), Node Edge Functions (`13/13`, sendo `9/9` em `mfa-recovery-reset`), `typecheck`, lint, build, preservação e `--self-test-extract` `VERIFICADO` localmente; `check_sql.py` (`pglast`), execução live `postgres:17` (`T01–T22`, sabendo-se que expiração de `auth.sessions` em PG17 não prova revogação real no Supabase Auth), aplicação exclusiva em DEV e homologação Auth/JWT real permanecem `NÃO AVALIADO`. Sem Sync/Push, deploy ou acesso DEV/PROD.

---

## M05 — Security Hotfix `SEC-V35-B4-001` (`ADR-0057`, 15/12/2026)

Sobre `3d965814e5f9bb101d4171108f7335b7971b4a00` (`main`, PR #95 integrado), corrigido em patch revisável (`sec-v35-b4-001-privileged-recovery-dual-approval.patch`) o defeito de dupla autorização na recuperação privilegiada (`register_privileged_recovery_decision_idempotent`). A migration aditiva `supabase/migrations/20261215120000_v35_m05_privileged_recovery_dual_approval.sql` bloqueia aprovação unilateral e auto-declaração de UUID do 2º operador, introduz `public.review_privileged_recovery_request_idempotent` e a tabela imutável `public.saas_access_recovery_approvals` exigindo dois operadores `MASTER` ativos distintos em sessões `AAL2` independentes, preserva registros históricos sem marcá-los automaticamente como aprovados (`dual_approval_verified = false`, `legacy_unverified_approval = true`), e adapta o painel `MasterPrivacyOpsPanel` e o gate descartável `scripts/check_privacy_recovery_pg.py` (`T01–T14`). Vitest, `typecheck`, build, preservação e `--self-test-extract` verificados localmente; `check_sql.py` (`pglast`), execução live `postgres:17` no CI, aplicação DEV e homologação com sessões reais permanecem `NÃO AVALIADO`. Escopo funcional V35 mantido congelado; sem acesso DEV/PROD.

---

## M01/M03 — Implantação Contábil Inicial na Competência Corrente (`ADR-0056`, Issue `#92`, 07/12/2026)

Sobre `b8e6c65a0c77e138874f87d1a35439abeba33a13` (`main`, PR #91 integrado), implementada em patch incremental isolado (`m01-m03-initial-accounting-bootstrap.patch`, decisão aprovada `AC-V35-20261207-01`) a implantação contábil inicial para Lojas recém-provisionadas na competência civil corrente (`ADR-0048`). A migration aditiva `supabase/migrations/20261207150000_v35_m01_m03_initial_accounting_bootstrap.sql` restringe o início na competência corrente exclusivamente ao primeiro plano de organizações com zero planos publicados, zero fatos financeiros/períodos fechados, zero saldos iniciais e zero registros legados impeditivos, sob lock `organizations FOR UPDATE` linearizado contra triggers `FOR SHARE` em fatos financeiros raiz, mantendo `publish_accounting_plan` revogada e regra estrita de mês futuro para planos sucessores. Frontend (`AccountingPlans`, `AccountingPrepublication`, `FinancialStructure`), `ADR-0056` e gate descartável `scripts/check_initial_accounting_bootstrap_pg.py` (integrado em `.github/workflows/foundation-checks.yml`) entregues. Execução `postgres:17`, `pglast` (`check_sql.py`), aplicação DEV e homologação DEV permanecem `NÃO AVALIADO` localmente; nenhum acesso DEV/PROD ou alteração histórica realizada.

---

## M05.01 — Hardening LGPD integrado e publicado no Supabase DEV (27/11/2026)

PR #81 integrado em `4396c406e6c7fb181e7c251d9ad925a8fa0c5952`; CI 45934795100 (4/4 jobs, 700/700 Vitest em 98 arquivos, PostgreSQL 17 e dry-run DEV PASS) e 45934794953 (backup/restore descartável PASS). Migration Git `20261126190000_v35_m0501_privacy_request_hardening.sql` → DEV `20261127033450` aplicada e relida. Frontend publicado na revisão correspondente e homologação autenticada ainda NOT EVALUATED. Referência operacional: `docs/V35_SESSION_CURSOR.md` (checkpoint 27/11/2026). M05.01 EM_EXECUCAO; PROD não autorizado.

---

## M04 — Operação Master SaaS: Ciclo Comercial, Faturamento Manual, Inadimplência e Suporte (`ADR-0054`, 26/11/2026)

Sobre `83e362d246c65a118967931c39b87ffae1e4a8f4` (`main`, PR #75), implementadas em pacote isolado (`m04-operacao-master-saas.patch`) as entregas **M04.01–M04.04** (`C01–C07` / `D01`): controle de assentos ativos (`3` / `10` excluindo `MASTER`/`SUPPORT`), contratação expressa e troca prospectiva de plano a partir do dia 1º do mês seguinte com preservação de `saas_subscription_price_terms`, faturamento manual SaaS completo (pagamentos, alocações, estornos compensatórios, anulação bloqueada sob alocação ativa, ajustes, acordos sem encargos automáticos, documentos fiscais externos e `Resumo SaaS` segregado), tolerância de 7 dias e suspensão manual preservando leitura/exportações/suporte + janela `D01` de 90 dias, notas internas RLS, triagem/atribuição, SLA comercial (Seg–Sex 09:00–18:00 `America/Sao_Paulo`), resumo sanitizado de Jobs e aviso tenant de sessão `read_only` ativa. Testes frontend Vitest, `typecheck`, build, preservação e `--self-test-extract` PASS locais; execução `postgres:17`, `pglast`, aplicação DEV e homologação autenticada DEV permanecem `NOT EVALUATED`. **`M02.03` segue `EM_EXECUCAO`** com `m0203-fechamento.patch` preservado intacto e **`M06.02` preservada `CONCLUIDO`**.

## M03 — Contabilidade, DRE Gerencial B01 e Exportações Integrais (`ADR-0053`, 26/11/2026)

Sobre `83e362d246c65a118967931c39b87ffae1e4a8f4`, implementadas em pacote isolado (`m03-contabilidade-relatorios.patch`) as entregas **M03.02 / M03.03 / M03.04** (papéis do Anexo III, Diário em partidas dobradas, Razão por conta com saldo inicial derivado de partidas anteriores, DRE Gerencial B01 e exportações integrais XLSX/PDF fail-closed). Testes frontend locais, `typecheck`, build, preservação e extração SQL aprovados; execução `postgres:17`, `pglast`, aplicação DEV, homologação autenticada DEV e revisão contábil da `#43` permanecem `NOT EVALUATED`. **`M02.03` segue `EM_EXECUCAO`** com `m0203-fechamento.patch` preservado intacto.

---

## M01.04 — andamento vigente (25/11/2026)

Fixture não contratual preparada no DEV e Loja fictícia provisionada com Master/MFA real. Convite ainda queued; nenhum envio. Lacuna da ação de envio corrigida em OnboardingInviteSender, com CORS restrito e bloqueio de repetição incerta; evidências, manifesto/expiração da fixture e gates de CI/deploy/envio em SESSION_HANDOFF.md. M01 segue EM_EXECUCAO. Sem migrations adicionais, mudanças em clientes existentes ou PROD. ADR-0052 registra o recorte.

---

## Estado vigente — 25/11/2026

AC-V35-20261125-v1 aprovado com as quatro ressalvas em docs/V35_CLOSURE_APPROVAL.md. DRE Gerencial e editor Master/MFA integrados nos PRs #68/#69; dados reais da prestadora somente ao final. M01.03 e editor aplicados exclusivamente DEV; nenhum cliente/termo/convite criado nem dado apagado. Macros não promovidas automaticamente. Configuração Edge/origem/redirect resolvida; evidências e jornada restante em SESSION_HANDOFF.md.

---

## Editor Master da identidade da prestadora — 25/11/2026

Implementação da ressalva A04/E03: formulário de identidade em MasterPlatformConfig e RPC save_platform_identity, somente MASTER/AAL2, allowlist de dez campos, nulos para opcionais, lock/CAS de updated_at, audit de nomes de campos sem valores pessoais, sem editar política comercial/termos/contratos. Resposta incerta exige atualização/reconciliação antes de novo envio. CNPJ numérico e alfanumérico aceitos em formato (sem afirmar consulta/validação cadastral oficial). Fonte de formato: Receita Federal, https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/acoes-e-programas/programas-e-atividades/cnpj-alfanumerico .

Migration nova 20261125210000_v35_platform_identity_master_edit.sql preparada; ainda NÃO APLICADA no DEV neste registro. Teste PostgreSQL descartável real incluído no CI (DDL rollback, negativas, allowlist, CAS, atomicidade e auditoria). TypeScript PASS; PlatformIdentityEditor/MasterPlatformConfig 18/18 PASS locais. PostgreSQL/CI do novo incremento a conferir; não são substituídos por mock. Nenhum dado de identidade existente atualizado. Rollback de UI: retirar o editor; função aditiva pode permanecer sem uso até forward-fix, sem apagar audit.

PR #68 integrado em 4031452307e771d526e9082dc2a67c59282ff486 após 3/3 PASS; aprovação com ressalvas persistida em docs/V35_CLOSURE_APPROVAL.md e ADR-0050. DRE gerencial entregue na revisão anterior; cadastro real permanece ao final. Próximo gate: CI PostgreSQL e aplicação aditiva exclusivamente DEV após preflight/read-back. PROD/limpeza continuam fora da operação corrente.

## Aprovação consolidada com ressalvas — 25/11/2026

Fonte vinculante: [V35_CLOSURE_APPROVAL.md](docs/V35_CLOSURE_APPROVAL.md). Pacote AC-V35-20261125-v1 aprovado pelo proprietário, com DRE **gerencial** (oficial pelo contador), sigilo de todo conteúdo, cadastro real da prestadora ao final em editor Master/MFA, início comercial sem fatos de homologação e conta QA isolada no DEV. Dados reais ainda ausentes não bloqueiam desenvolvimento. Diário/Razão não foram excluídos pela ressalva sobre DRE; mantêm gates próprios. Autonomia DEV aprovada; implantação PROD depende do gate final. Nenhuma limpeza/reset agora.

Lote 01: PR #67 integrado em f9e1f56cb4ecc78ba454acfff5dbe7e28c561d96 após CI 581ba2f 3/3 PASS. PR #50 fechado como SUPERSEDIDO: fixture e lockfile já idênticos à main, runner endurecido e teste presentes; sem merge do diff antigo. Preservadas evidências e estados das macros, inclusive M06.02 CONCLUIDO.

Neste incremento, identificação gerencial em navegação, telas, configurações e títulos/escopo de exportações; retirada alegação de validade fiscal pela publicação de plano. Cálculos/RPCs/segurança inalterados. TypeScript PASS; 38/38 testes focados em cinco arquivos PASS localmente. Editor de identidade ainda é lacuna a executar, não declarado pronto. Registro de aprovação inclui as minutas com sigilo reforçado; uso jurídico real continua condicionado aos gates existentes.

## Reconciliação M06.01/M06.03 — 25/11/2026

Base: `62a6ba87bd30b85bee4f6aa640b25bd3b02aae90`. Esta atualização corrige o controle de execução; não altera código, schema, permissões ou ambientes.

- **VERIFICADO nesta retomada:** main na revisão acima; CI [45686141566](https://github.com/MichaelDeCarvalho/Corsys.TroncoDigital/actions/runs/45686141566) concluído com static/onboarding/frontend SUCCESS e check Workers Builds DEV SUCCESS. Isso não constitui nova homologação do runtime.
- **VERIFICADO por leitura administrativa DEV:** histórico com 79 migrations, incluindo `20261115184137_v35_tenant_timezone_financial_dates`; presentes `private.is_valid_iana_timezone`, `private.tenant_current_date_at` e `private.tenant_current_date`. O arquivo Git permanece `20261115120000_v35_tenant_timezone_financial_dates.sql`. Não reaplicar nem renomear.
- **Evidência anterior preservada:** teste PostgreSQL transacional de timezone registrado em [reconciliação de migrations](docs/V35_MIGRATION_RECONCILIATION_DEV.md); Grupo A HTTP somente leitura 5/5 PASS fornecido pelo proprietário em 15/11, conforme [registro](docs/V35_HTTP_READONLY_GATE_20261115.md). Não reexecutados nesta retomada.
- **M06.02 permanece CONCLUIDO**, com paginação visual além da primeira página NOT EVALUATED e risco residual de deadlock `40P01` não eliminado. C01–C05 PASS em PostgreSQL descartável não equivalem a todos os cenários de concorrência/recuperação da V35.
- **M06.01/M06.03 permanecem EM_EXECUCAO.** A aplicação de timezone e o Grupo A deixam de ser pendências. Restam os aceites por requisito das 21 telas, Grupo B persistente no recorte ainda não comprovado e recuperação/regressões não cobertas pelas evidências existentes.
- Nenhum teste de produto, migration, deploy, operação financeira, convite ou acesso PROD foi executado neste incremento documental. A existência das funções não é uma nova prova comportamental.

## V35 M06.02 — Encerramento Documental da Etapa (`534eb6b4`, 25/11/2026)

A microentrega **`M06.02`** foi encerrada sob o estado oficial **`CONCLUIDO`** em `docs/V35_EXECUTION_BOARD.md` (com ressalvas registradas separadamente, pois `CONCLUIDA_COM_RESSALVAS` não integra os estados oficiais da Seção 2), mantendo a macroetapa `M06` em `EM_EXECUCAO` pelas entregas `M06.01`/`M06.03`. Sobre `534eb6b4b7ea0860288e3dfe6d6f6ec93a1c0239`, foram comprovados: CI GitHub Actions **`45529859036` 3/3 PASS** (`static`, `onboarding` com gate descartável `postgres:17` de concorrência comercial **`C01–C05` PASS** e integridade relacional/auditoria PASS, e `frontend` `625/625`), Cloudflare **Workers Builds DEV** **SUCCESS** (Build `3ca9d183-730d-4f76-868c-faca67a5054b`, Version `0f6747d8-2461-4d54-bef5-6f94725590d9`), e homologação operacional autenticada **MASTER/AAL2 PASS** no Supabase DEV (`szqkdekwhzxsoxorgvaz`, release `46499507`, ADR-0049 `20261125002909`) com eventos **39, 40, 42, 43 e 44** confirmados, catálogo restaurado sem resíduos e paginação SQL em duas páginas **PASS**. Ressalvas explícitas mantidas sem alteração de RPCs, DEV ou PROD: paginação visual além da primeira página **`NOT EVALUATED`** e risco teórico residual de deadlock `40P01` por ordenação inversa de locks em `C05` (`update_saas_plan_version_draft` × `delete_saas_plan_if_unused`) **não eliminado** (fail-closed via rollback PostgreSQL).

## V35 M06.02 — Consolidação Pós-Migration ADR-0049 no DEV (`view-master-planos`, 24/11/2026)

Migration `20261124220000_v35_commercial_draft_audit_logs.sql` (base `765a8a661f7375a22183f17c35036a297f4c1e79`) foi aplicada exclusivamente no Supabase DEV (`szqkdekwhzxsoxorgvaz`) sob versão **`20261125002909_v35_commercial_draft_audit_logs`**, com aprovação do teste transacional PostgreSQL **`COMMERCIAL_DRAFT_AUDIT_ROLLBACK_PASS`** (3 RPCs atualizadas com `SECURITY DEFINER`, `anon` sem `EXECUTE`, `MASTER + AAL2` preservado, zero mudança persistente em dados de negócio ou contagem de auditoria após `ROLLBACK`, PROD intacto). Textos informativos de `MasterPlanLifecycle.tsx` e `MasterPromotions.tsx` foram alinhados para refletir auditoria transacional em `saas_master_audit_logs` nessas operações; nova divergência de timestamp registrada em `docs/V35_MIGRATION_RECONCILIATION_DEV.md` mantendo a migration de onboarding `20261109233000` pendente. Concorrência simultânea entre duas sessões permanece `NOT EVALUATED` e homologação operacional autenticada no DEV segue pendente (`M06.02` em `EM_EXECUCAO`).

## V35 M06.02 — Migration de Auditoria Comercial Preparada para Revisão (`view-master-planos`, 24/11/2026)

Revisão final da proposta SQL de auditoria para `update_saas_plan_version_draft`, `create_saas_plan_successor_draft` e `update_saas_promotion_draft` concluída localmente sobre `dea48d9ca522e91de90dee2f307cf1249ac3be63` (`ADR-0049`, `supabase/migrations/20261124220000_v35_commercial_draft_audit_logs.sql`, `supabase/tests/test_commercial_draft_audit_rollback.sql`). Corrigidos os dois achados obrigatórios da revisão independente: preservação da ordem de locks (`saas_plan_versions -> saas_plans`, compatível com `publish_saas_plan_version`) e remoção de `coalesce(p_entitlements, '{}'::jsonb)` com rejeição `22023` antes dos locks. Textos informativos da UI (`MasterPlanLifecycle.tsx`, `MasterPromotions.tsx`) permanecem inalterados até aplicação da migration no DEV. Nenhuma migration foi executada remotamente nem houve alteração em DEV/PROD.

## V35 Fechamento Local e Matriz das 21 Telas (13/11/2026)

Ciclo **Master Execution Controller V2** concluiu no repositório local a correção de regressão em `loadDelinquencyPage`, endurecimento da Inadimplência Global (`20261113123000_v35_tenant_delinquency_buckets.sql` + UI fail-closed + exportação XLSX/PDF), integração real de `v_member_communication_status` em `Members.tsx`, modos e atalhos do Dashboard em `Workspace.tsx`/`Finance.tsx`, aba de Inadimplência em `Relatorios.tsx` e reconciliação objetiva das 21 telas em `docs/V35_SCREEN_PARITY_MATRIX.md`. Nenhuma migration remota aplicada neste ciclo; permanecem bloqueios externos na issue `#43` (M03.02–M03.04), termos oficiais (M01.03/M01.04) e regras jurídicas de retenção LGPD (M05.01).

## V35 M04.03-C — trilha de chamados preparada localmente

Base GitHub main 97f67281c9e55ac6d58271386c65f1dd690703f1, com a mesma árvore da cópia local antes das alterações. M04.03-B integrada pelo PR #48. O port local reaproveita a interface do AI Studio, limita campos em ambas as consultas e exige eventos de cliente na leitura da Loja. Gate local PostgreSQL 17.5 em memória PASS com a migration proposta, políticas versionadas e dados sintéticos. Master/SUPPORT AAL2, isolamento Loja A/B, negativos AAL1 e anônimo, projeção, ordem e escrita interna verificados. Gateway/JWT real e restauração permanecem pendentes. ADR 0047 registra o contrato. O runbook M05 descreve restauração em base descartável com dados sintéticos e aguarda evidência de execução. Sem integração ou publicação da M04.03-C.

## M01.02 — migration ativada só em DEV (09/11/2026)

Autorização específica cumprida: migration `v35_onboarding_invite_reconciliation` aplicada no Supabase DEV `szqkdekwhzxsoxorgvaz`, versão real `20261109190747`, e SQL read-back/rollback PASS; sem envio de convites, Edge redeploy ou PROD. M01.02 preserva fail-closed para resultado externo incerto, sem retry automático. A M01.03 é o próximo trabalho de código. M01.04 requer autorização para teste HTTP/JWT real e convite com destinatário controlado. Ver cursor vigente.

## M01.02 — estado em desenvolvimento (09/11/2026)

Continuação após a M01.01 implantada em DEV: branch de reconciliação fail-closed criada com três RPCs propostas, ADR-0044 e gate CI PostgreSQL. Nenhuma alteração Auth, envio de e-mail, PROD ou DEV nesta etapa. Não confundir relatório de autenticação existente com prova de entrega de convite. Validar PR, homologar com autorização específica e seguir M01.03/M01.04.

## V35 M01.01 — implantação técnica autorizada (09/11/2026)

Decisão do proprietário: fase 1, integrar PR #26 e implantar somente o consumidor de convites no DEV **sem envios**. Integração `b32692dc1b1bd94713c23d0760ff4965001a8ee0`; migration registrada no banco DEV Supabase DEV szqkdekwhzxsoxorgvaz como `20261109184607`; Edge Function `onboarding-invite` ACTIVE v1 com JWT habilitado. Ver `docs/V35_SESSION_CURSOR.md`. Próximos: M01.02 recuperação/reconciliação e M01.04 JWT/MFA + convite real **somente mediante nova autorização**. A V35 inteira e Beta não estão concluídos.

## Auditoria Master ativada somente DEV — 01/11/2026

Ativação especificamente autorizada pelo proprietário. Migration master_audit_read_model aplicada somente ao DEV szqkdekwhzxsoxorgvaz, versão real 20261102000933; arquivo alinhado sem alterar SQL aplicado. MASTER_AUDIT_READ_MODEL_SQL_PASS em transação ROLLBACK: resultado autorizado e ordenado, sem metadata, faixa inválida negada, AAL1/não-staff/anon negados, SELECT direto negado. Read-back: 5 eventos antes/depois, RLS true, SELECT authenticated false, anon EXECUTE false, authenticated EXECUTE true sujeito ao helper MASTER+AAL2, search_path vazio. São claims SQL simuladas, não HTTP/MFA real. CI412 PASS para implementação; atualização de registro/versão será checada no PR. Produção e secrets preservados.

## Auditoria Master preparada — 01/11/2026

Auditoria Master com leitura minimizada preparada (ADR-0042), ainda NÃO ativada. Nova RPC mantém MASTER+AAL2, omite metadata e não concede SELECT à tabela. PRs20/21 integrados, CI407/409 PASS. Aprovação específica para ativação da consulta administrativa cross-tenant continua necessária.

## Continuidade V35 — exportações locais — 01/11/2026

Exportações locais dos relatórios consultados implementadas para DEV (ADR-0041): XLSX sob demanda e impressão para PDF, com escopo explícito e sem serviço externo. Pendências comprovadas consolidadas em docs/V35_REMAINING_WORK.md; sistema V35 ainda não concluído.

## Estado de publicação DEV verificado — 01/11/2026

Cloudflare Workers Builds conectado à main, Worker real `corsys-tronco-digital-dev` igual ao Wrangler. Revisão `bf4a4597` publicada na versão `6af131a5` Ready/100%. Breadcrumb traduzido exibe `corsys-digital-trunk-dev`; não usar esse texto como evidência de renomeação. Configuração e secrets preservados. Detalhes e incremento de atenção operacional no Master: `SESSION_HANDOFF.md`. Nenhuma mudança de arquitetura/deploy foi necessária.

## RBAC DEV — 01/11/2026

Tenant RBAC (Cadastros > Perfis e Permissões) instalado **somente** no Supabase DEV `szqkdekwhzxsoxorgvaz` com migração `20261101181945_tenant_rbac_management.sql` (ADR-0040, PR #11 draft). Interface do Gemini já versionada; a branch corrige autorização ADMIN, integridade da auditoria, serialização de último ADMIN e reenvio idempotente. Teste SQL rollback com claims simuladas PASS; revisão navegador/HTTP com sessões reais pendente. Produção e Cloudflare não alterados nesta etapa.

## Sessões temporárias Master somente leitura (P1 preparado) — 28/10/2026

P0 funcional de suporte concluído e homologado em DEV. Lote P1 preparado sem execução remota: migration incremental 20261029000000_v35_master_readonly_support_sessions.sql com RPCs `start_master_support_session`, `get_active_master_support_session` e `end_master_support_session`. Autorização estrita MASTER + AAL2, vínculo a `auth.uid()` e Loja, motivo obrigatório (5..500 chars), validade fixa 15 minutos pelo servidor, escopo `read_only`, replay idempotente sem renovação, encerramento auditado em `saas_master_audit_logs`. Integração na UI em `MasterOperations.tsx` (aba Suporte) com seleção de Loja, contador regressivo e encerramento. Script de teste de rollback transacional `supabase/tests/test_master_support_sessions_rollback.sql` concluído. Testes unitários focados PASS. Homologação remota DEV pendente; sem SQL remoto, sem push, sem merge. ADR-0038.

## P0 suporte funcional aprovado no DEV — 28/10/2026

Frontend/MFA Master/A UI e HTTP/replay/concorrência/22023 e isolamento B UI/HTTP PASS. Read-back sem duplicação ou escrita indevida, três fixtures fechadas com histórico preservado. Timeout forçado não testado. Relatório docs/V35_P0_SUPPORT_20261028.md. Revisão para integração pendente; sem merge/PROD, V35 geral não concluída.

## P0 Master aprovado — 28/10/2026

MFA real, resposta Master UI e HTTP concorrência/replay/22023 aprovados. Chamado fictício #11 fechado, histórico preservado; dados anteriores intactos. Loja A/B pendentes; não repetir gate Master. Evidência docs/V35_P0_SUPPORT_20261028.md.

## P0 suporte e entrada MFA — 28/10/2026

Frontend 99dfd64d publicado somente DEV (61da7570); compatibilidade de suporte corrigida. Login de michael@lojamais1.com confirmado: MASTER ativo, TOTP verificado e sessão aal1. MfaGate adiciona challenge do fator existente; não altera cadastro/permissões. 30 testes focados, tipos/build PASS; código real e P0 HTTP ainda pendentes. ADR-0037.

## Continuação operacional — 21/10/2026

CI323/c6b2fd2 SUCCESS. Revalidação real B em duas abas preservou Loja/formulário; ágape UI B desktop/mobile375 sem overflow PASS, cobrança a4c4db6d cancelada/open0/integrity true. Mútuas agora têm UI com distribuição explícita, prévia da classificação/total, histórico e recuperação idempotente; seis testes focados PASS e build DEV PASS. HTTP/UI mútuas ainda a homologar. Repasse neutro continua lacuna: guard atual de member_receivable exige receita; não declarar esse tratamento pronto.

Ágapes HTTP B19/19 PASS, UI A/B pendente. Corrigida perda de formulário em revalidação da mesma identidade (regressão antes/depois,23 testes App/recuperação PASS), sem ignorar Auth/RLS/MFA. Backend mútuas migration66 DEV, SQL A/B36 negativas rollback PASS nas faixas documentadas; UI/HTTP a concluir. ADR-0035/0036. Agrupar testes de A após aproveitar sessão B.

Ágapes com participantes/cobranças implementados, migration65 DEV, SQL A/B26 negativas rollback e8 testes focados PASS; homologação real pendente. Histórico de aprovações B com voto existente e mobile PASS, CI321/2bd3391 SUCCESS. ADR-0034 e evidências de21/out.

Anuidade/correção A/B e negociação/parcelamento HTTP/UI desktop/mobile A/B aprovados; cleanup confirmado. Cobertura HTTP legada11/13 A/B. CI320/7afea27 SUCCESS; migration64 DEV ajusta compatibilidade de locks/FIFO. Multiaprovação SQL com dois atores A/B e rollback PASS; histórico de votos implementado, homologação browser ainda parcial. Estado/evidências: docs/V35_EXECUTION_20261021.md. Etapa2 aberta; não repetir gates aprovados.

## Continuação operacional — 19/10/2026

Lote HTTP A/B ampliado aprovado: cobertura10/13 legadas A e11/13 B após anuidade/correção B (35 chamadas/35 requisições). Anuidade A aguarda login. Negociação/parcelamento implementados com migrations62/63 DEV, SQL A/B30 negativas rollback PASS e UI testada localmente; HTTP/UI real pendentes. CI317/e1076df SUCCESS. Evidências em docs/V35_EXECUTION_20261019_CONTINUED.md. Não encerrar Etapa2 nem repetir os gates já aprovados.

## Execução Work — 19/10/2026

Identidade SQL rollback e HTTP real A/B de identidade/catálogo PASS. Reajuste institucional futuro implementado e migration60 aplicada somente DEV; SQL A/B rollback PASS. Etapa2 aberta: cobertura HTTP legada e homologação completa não concluídas. Evidências e limites em docs/V35_EXECUTION_20261019.md.

## Mensal institucional UI A/B e HTTP A PASS — 2026-10-16

Estado autoritativo: migrations57/20261016215748 e58/20261016220039 aplicadas DEV.
Commitae1d4a618c79a1ac299cba41b9e91c4ad48c1758; preview6959e115-e1da-4a6a-a082-1ad43a0fac19.
Alias v35-finance, sem deploy de tráfego/PROD. HTML/app/QA HTTP200 iguais ao build.
App app-teNnx2Xh.js SHA25686b975c388329de3ded64b56fdf142ae64a203bc28614607047b97839d11ea33;
QA qa-TpmFiPTa.js c842be044b1b9ebc515bd54413f0a4e1fa6a16e98ad40f2bbe8e081b99b1adb3.
UI cadastro/prévia/emissão/cancelamento/desativação A/B já concluída.
HTTP A real:4 tabelas estrangeiras ocultas, escopo42501/ID23503, replay simultâneo
mesmoUUID, payload divergente22023 e disputa chaves distintas umUUID+PT409/HTTP409,
sem timeout. Uma obrigação/auditoria por regra/competência; após cancelar,23514
nega nova emissão. Despesa/receita em Jul/Ago2027; RESULT PASS, cleanup confirmado.
SQL final: regrasA inativas, quatro obrigações canceladas/integrity_ok/aberto0,
saldo10. Deadlocks2 cumulativos, sem aumento após57 (não é garantia absoluta).
IDs despesaJul05ba3bc7-ea9c-4671-9765-feaa21f60c3b/Ago180cba1d-a03b-4e0f-b616-d85cdd5c9115;
receitaJuld116ea09-e81d-44ad-96ae-60cfb458d876/Ago1a08be97-6183-4a46-9799-7ed4bb9aad5e.
Gate é execução única: NÃO repetir A; histórico bloqueia reemissão. B Jul/Ago
vazios e inativa conforme UI anterior; login B solicitado para mesmo novo gate.
SessãoA Edge4 aba1875274888 /dev-qa. Antes de login entrar na raiz, depois/dev-qa.
294 testes/tipos/build PASS +25 focados com nova regressãoPT409/cleanup PASS;
SQL4positivos/56negativos rollback após58 PASS, preservação58 PASS.
Read-back segurança quatroRPCs SECURITY DEFINER/search_pathvazio/anonsemexecute,
sem40001 mensal; permissões/RLS conservadas. CI298/run38973320275 em execução;
CI296/297 success. Billing resolvido, não pedir de novo.
Auditoria read-only localizou13 funções públicas históricas ainda com40001;
revisar conflitos de negócio no próximo lote, sem concluir que todos os usos são
iguais. Lista em docs/V35_HTTP_CONFLICT_AUDIT.md. Etapa2 ainda aberta.

## Regressão concorrente mensal em correção — 2026-10-16

UI mensal A/B concluída e cleanup SQL saldo10/canceladas/regras inativas.
CI296 e297 SUCCESS: billing resolvido. Novo gate HTTP A falhou em chaves distintas:
replay mesma chave passou, um fato/auditoria por competência, mas outro pedido
timeout15s; não registrar PASS. TentativasA somente despesaNov2026–Jun2027
canceladas; sem recebimento/pagamento e saldo10. Deadlocks observados2.
Migration57/20261016215748 aplica NO KEY UPDATE na organização (3comandos);
58/20261016220039 usa PT409 para conflito de negócio, evitando retry infinito
PostgREST com40001 conforme fonte oficial. Não editar56/57 após aplicadas.
Helper cleanup agora usa chave única por execução e verifica regra inativa,
obrigação cancelada/integrity_ok/aberto0 e saldo10. Corrigido replay antigo de
cleanup que deixara regraA ativa; UI desativou e SQL confirmou inativa.
Gate final usa Jul/Ago2027, vazio preflight A/B, R$1 por operação. Próximo publicar
e executar com A atual. B depois depende login. Não repetirmeses comhistórico.
SQL rollback4positivos/56negativos PASS após58;294 testes/tipos/build PASS,
mais regressão PT409 e cleanup em25 testes focados PASS; preservação58 PASS.
Outros40001 históricos precisam auditoria antes de fechar Etapa2. ADR0030.

## Mensal institucional UI A/B concluída — HTTP em preparo — 2026-10-16

UI A concluiu cadastro/prévia/emissãoR$1/cancelamento/desativação para despesa e
receita. Read-back: saldo10, ambas canceladas/integrity_ok/aberto0, regras inativas.
A despesa regra a4dec375-abec-4f42-bdf7-23597e2376b3, obrigação05499b17-bfdc-45df-9555-53f242207c32;
A receita regra33f6406e-b8db-4528-8a1f-dd3d6a3792d0, obrigação22de6cf9-e146-44fe-9271-4453b386fe72.
B já concluída; não repetir. CI296/run38971046250 reexecutada e SUCCESS após
usuário regularizar billing. Bloqueio anterior resolvido; não pedir regularização.
Novo helper opcional dev-qa-monthly usa somente quatro regras QA fixas existentes,
ativa temporariamente e emite atéR$1 em novembro/dezembro2026 para replay/chaves
distintas, isolamento e histórico cancelado. Preflight exige ausência nas duas
competências antes de escrever, saldo10 e regras inativas. Cleanup recupera IDs
da regra/meses, cancela, desativa e verifica saldo. É gate de execução única:
não repetir cegamente após persistência, pois histórico bloqueia reemissão.
Sem nova migration/grants/tokens. HTTP mensal ainda NÃO executado. Sessão A
Edge4 aba1875274888 no alias v35-finance; publicar QA após checks e testar A.

## Recorrência mensal B homologada; A pendente — 2026-10-16

Commit41f4ead0d9fcbd1aba25de051d29a0edbaecca6a enviado ao PR4.
Preview53304611-1bb5-44ee-b5dd-6d82186301f0 no alias v35-finance; sem mudar tráfego.
HTTP200 e bytes iguais: index SHA256 bc60dbc159138767802a4c059740eb46910e046ed204187c06dd11c93c9df246;
app-C2dtEIhP.js 8579ffba8fd44ff663fefd3de99906e3211fc9094862e24aab1ceaa06eb4f47a;
CSS0093a8ed83ea769e899c4d5f058f245129a9761a3c70633c091fbaf4722ce172.
UI real B: cadastro de despesa/receitaR$1, prévia, emissão, cancelamento e
regra desativada PASS; prévia bloqueia repetição inclusive após cancelamento.
Regra despesa1d792556-5a99-4454-8b7f-57cb92d346de;
obrigação abf5b027-c9e9-4f4d-8d60-c684824858e5.
Regra receita79578aa9-20c7-4ade-9b65-ee98b57f03fe;
obrigação49afaf80-2542-44fa-8794-c8f5f0e3d96c.
Read-back SQL: ambas inativas, obrigações canceladas/integrity_ok/aberto0,
nenhuma obrigação institucional aberta B e saldoR$10.
Desktop1912/client1897 sem overflow; mobile390/client375/scroll375 e prévia
visualmente legível. Viewport restaurado. Não comprova paridade das21 telas.
292 testes/tipos/build,12 gates DEV, gramática SQL e preservação PASS.
CI295/run38970341421 NÃO EXECUTOU jobs: GitHub informa pagamento pendente ou
limite de gastos atingido. Logs404 e stepsvazios confirmados; anotação lida na UI.
Não alterar billing nem declarar CI PASS. Usuário informado para regularizar.
Login A solicitado somente para NOVA recorrência; sessão B ainda no Edge4,
aba1875274888. Não repetir HTTP/UI estornos anteriores. HTTP concorrente mensal
não avaliado; SQL com claims simuladas4positivos/56negativos PASS rollback.
Etapa2/anual/especial/reajuste/negociação/multiaprovadores/21telas abertos.

## Estado vigente — recorrência mensal institucional — 2026-10-16

Estorno institucional UI e HTTP A/B concluído; limpeza SQL confirmou saldo R$10
por Loja e nenhuma obrigação aberta. Novo incremento: migration56 aplicada DEV,
cadastro/ativação de regra mensal, prévia e geração única por competência.
292 testes, tipos e build PASS; gate SQL A/B com 4 positivos e 56 rejeições PASS
com rollback, incluindo política de aprovação. Homologação UI deste novo incremento
pendente. Anual/especial/reajuste, demais fluxos e 21 telas continuam abertos.
Sem merge ou produção.

# PROJECT CONTEXT — Corsys.TroncoDigital

## Estado atual — institucional A/B UI e HTTP A — 2026-10-16

UI A/B do estorno institucional concluída e limpeza confirmada por SQL; saldoR$10
por Loja. Gate HTTP real A passou isolamento, replay concorrente, payload divergente
e disputa de estorno/uma auditoria. Cleanup/DRE PASS. Commitca98d22,270 testes/
tipos/build PASS, versãoe1785942 no alias v35-finance com QA opcional.
Login B solicitado somente para novo HTTP B→A; etapas anteriores não precisam
repetir. Outros requisitos da Etapa2 e21 telas continuam abertos. Sem merge/PROD.

## Marco atual — estorno institucional B — 2026-10-16

Conexão administrativa restaurada, migration55 e estorno institucional implementado.
Commit f0ac5ec:269 testes/tipos/build PASS, CI #290 success. Preview841a8aa5 no
alias v35-finance. Jornada B completa pela UI (despesa/receitaR$1, liquidação,
estorno, reabertura e cancelamento), read-back SQL saldoR$10/abertos0/auditorias2.
Login A solicitado para concluir o mesmo novo escopo. IDs/hashes no handoff.
Etapa2 aberta; sem merge/PROD e sem repetir jornadas básicas anteriores.

## Estado vigente — conexão Supabase restaurada — 2026-10-15

Ferramentas agora permitem escolher conta; TroncoDigital DEV acessível por SQL.
Read-back administrativo QA FINANCE A/B: saldoR$10 e nenhuma cobrança/obrigação
aberta, coerente com UI anterior. Migration55/20261016003940 aplicada somente DEV:
estorno institucional e bloqueio de conciliar fato institucional estornado.
Gate SQL A/B:4 positivos/44 negações esperadas PASS rollback, claims simuladas.
Interface preparada com histórico/confirmar/replay; homologação DEV ainda pendente.
ADR-0028 registra locks, limites de obrigação cancelada e conciliação ativa.
Sem merge/PROD; Etapa2 e21 telas ainda abertas. Estados de acesso negado abaixo
são histórico resolvido; não solicitar novas reconexões.

## Estado vigente — 2026-10-15 — QA FINANCE A/B

Jornadas autorizadas A e B concluídas no preview v35-finance/c7008f47: mensalidade
com prevenção de nova emissão, pagamento/alocação/estorno, cancelamentos,
correção de despesa/receita e fechamento/bloqueio/reabertura. Read-back UI A/B:
origem R$10, destino sem movimentos, DRE outubro2026/março2027 zerada. Não repetir
seed nem solicitar login B. Detalhes e IDs no handoff e relatório da Etapa 2.
252 testes/tipos/build PASS, CI #286 success; auditoria de dependências zero.
Nenhuma liquidação institucional criada. Próximo: estorno institucional conforme
plano específico, ainda sem implementação/migration. Integração administrativa
continua sem permissão no DEV correto; leitura SQL atual não foi validada.
Sem merge/produção. Etapa 2 e 21 telas não concluídas.

## Fixtures autorizadas e jornada A — 2026-10-15

QA FINANCE A/B aprovadas e persistidas; aprovação anterior bloqueada está resolvida.
IDs e roteiro em V35_STAGE_2_IMPLEMENTATION.md. Sessão A no alias v35-finance passou
mensalidade R$1, nova emissão bloqueada, pagamento/alocação/estorno, cancelamento
mensal/avulso e fechamento/bloqueio/reabertura de outubro. Despesa criada/corrigida/
cancelada pela UI, assim como receita corrigida/cancelada. Caixa final R$10 e DRE
outubro2026/março2027 zerada; login B solicitado para a mesma jornada. Nova proteção de integridade de leituras
institucionais: regressões falharam antes/passaram após; 252 testes/tipos/build PASS.
Supabase administrativo perdeu acesso; reconexões declaradas pelo proprietário
ainda não liberaram consulta direta no projeto correto. Não pedir aprovação das
fixtures novamente nem presumir dados administrativos conferidos após a perda.

## Continuação autorizada — 2026-10-15

Proprietário autorizou sequência 1–5 sem pausas rotineiras, exceto dependência de
validação humana. Passo 1 consolidado em V35_VERTICAL_DELIVERIES.md. Passo 2:
oito gates SQL rollback e nova matriz 60 negações A/B PASS; corrigido bloqueio da
prévia mensal após atualizar regras (teste falhou antes/passou após), 243 testes,
tipos/build/gramática/preservação/12 guardas PASS. Detalhes e limites atuais em
V35_STAGE_2_IMPLEMENTATION.md. Nova fixture financeira passou preflight rollback,
mas persistência bloqueada pela revisão automática por escopo da autorização
anterior. Aguardar aprovação específica; sem registros novos, sem bypass.

## Fechamento de jornadas DEV — 2026-10-14

Atualização de execução: B concluiu transferência/estorno pela UI com confirmação
corrigida e CSV persistido completo até conciliar/desfazer. HTTP real B passou
isolamento por escopo/IDs, replay simultâneo, payload divergente e disputa de saldo
de transferências; conciliação passou replay simultâneo e disputa de capacidade.
Read-back: saldo QA B 10/0, zero transferências ativas, zero vínculo ativo nas
fixtures de disputa, zero faturas SaaS QA; originais 17 cobranças/16 pagamentos.
Versão fixa de homologação `962f7b1b`, sem trocar tráfego do endpoint principal
após detectar publicação concorrente. CI #281 success. Em 2026-10-15, sessão A
concluiu transferência/estorno UI, OFX persistido completo e HTTP A→B/replay/disputa
de saldo, todos PASS observados. Read-back conjunto: A/B 10/0, zero transferências
sem estorno e valores conciliados ativos, zero faturas QA, originais 17/16.
Este escopo está homologado; Etapa 2 completa e 21 telas continuam abertas.

Duas Lojas QA isoladas A/B persistidas após aprovação específica, cada uma com
duas contas mapeadas e R$10 fictícios; originais intactas. Transferência B revelou
regex UUID incorreta no frontend: lançamento real confirmado no banco, feedback
incerto sem duplicação. Correção mínima e regressões de confirmação preparadas.
Página QA opcional permite testes HTTP sob sessão browser existente, sem tokens
no chat/arquivos. Ver docs/V35_SIGNED_BROWSER_QA.md antes de declarar novo aceite.

## Conciliação DEV — 2026-10-14

Migration #54 aplicada: staging/validação, vínculo manual e desfazimento auditável,
sem ledger. Interface OFX/CSV implementada; 239 testes/tipos/build e SQL A/B com
rollback PASS. Transferência/estorno positivos e ambas as pontas conciliadas passaram
em Lojas descartáveis revertidas. Não equivale a jornada browser de transferência.
Dois extratos de concorrência B persistidos com aprovação específica. Tentativa
via conector foi sequencial; não alegar concorrência real. Teste HTTP pronto,
credenciais locais A/B pendentes. Ver docs/V35_BANK_RECONCILIATION.md e ADR-0027.
Atualização: publicado DEV `485cc0a0`/commit `19c9c32`, hashes remotos conferidos.
Edge B em duas abas: um vínculo aceito e outro rejeitado; único ativo conferido e
desfeito pela tela. QA 1440/390 após correção mobile PASS. HTTP anon quatro PASS.
Proprietário optou por sessões browser; HTTP A/B completo continua não avaliado.

## Orçamento operacional DEV — 2026-10-14

Publicação concluída: versão DEV `23727d71` do commit `0a3ed4e`, hash do bundle
conferido e CI #274 success. Jornada autenticada A draft → linha → remoção/reinclusão
→ publicação imutável → realizado passou. Edge 1440/390 verificado; quatro negativas
HTTP anon PASS. Orçamento fictício `DEV QA ORCAMENTO 0a3ed4e` permanece publicado
no DEV como evidência, sem ledger alterado. Sessão B também criou linha e publicou
seu próprio ciclo, sem visualizar o ciclo A. HTTP cross-tenant e concorrência
independente do novo fluxo pendentes; não é encerramento da Etapa 2.

Financeiro > Planejar orçamento implementa criar draft, editar/remover linhas e
publicar conteúdo revisado com confirmação. Migration #53 aplicada somente DEV;
RPCs budgets.manage/finance.read, auditoria, idempotência, lock/revisão otimista e
imutabilidade publicada. Sem alterar ledger/RLS/grants diretos. 224 testes/tipos/build
e gate SQL A/B com rollback PASS. Ver `docs/V35_BUDGET_LIFECYCLE.md` e ADR-0006.
Publicação/QA real têm escopo e limites registrados no relatório; não encerrar Etapa 2.

## Retomada auditada — 2026-10-14

QA positivo autenticado de orçamento concluído após aprovação específica: preview
A exibiu 250/500/-250 e 200% acima do orçamento; fixture temporária removida e
ausência conferida. Sem alteração no ledger. Esse bloqueio está resolvido; permanecem
os demais limites do relatório e a Etapa 2 aberta.

Atualização: OAuth Cloudflare resolvido; versão DEV existente `4d47c0cf` corresponde
ao build funcional `be967cf` por SHA256 JS/CSS. Sem novo upload. CI #271 success.
Login A e orçamento vazio observados. QA positivo de orçamento aguarda aprovação
específica do fixture temporário após bloqueio automático; desktop/mobile ainda
não homologados. Evidência detalhada no relatório de entregas.

Branch/PR #4 confirmados em `210a039b`; 52 migrations e 138 tabelas no DEV.
Ver `docs/V35_VERTICAL_DELIVERIES.md` para evidências atuais e as 21 telas em seis
lotes com gate DEV. Etapa 2 permanece em execução. Lote 0 acrescenta execução visual
e validações de duplicatas/moeda/centavos ao orçamento consultivo, e atualiza
Wrangler 4.151.0 para corrigir cadeia de três alertas high. 217 testes/tipos/build,
12 guardas locais, preservação e SQL rollback A/B PASS no escopo registrado.
Sem nova migration ou escrita persistida. Publicação/aceite do build novo dependem
de OAuth Cloudflare e QA; login real do proprietário na Loja A observado.
Cadastro/publicação de orçamento, conciliação OFX/CSV e transferência positiva pendentes.

## Incremento 29 — consulta filtrada Master com MFA (2026-10-10)

Diretório de clientes Master permite buscar no servidor por nome, número, cidade, contato, status comercial e plano, limitado/paginado, com gate MASTER/AAL2 no PostgreSQL. Migração DEV #52, SQL com rollback `DEV_MASTER_TENANT_SEARCH_ROLLBACK_PASS`. A tela não transfere todo cadastro para filtragem no navegador. Campo de plano ainda é busca textual; select de planos e paridade completa do piloto pendentes. Etapa 2 ainda em progresso.


## Etapa 2 — fluxo de caixa consolidado (2026-10-10)

Incluída aba `Financeiro > Fluxo de caixa` com realizado por dia e projeção de recebíveis/obrigações separados, sem contar transferências internas como receita/despesa e sem somar páginas limitadas. Migração DEV #51, teste SQL de reconciliação nas duas Lojas com rollback `DEV_DAILY_CASH_FLOW_ROLLBACK_PASS`. Ainda faltam gráficos, visão de caixa inicial/projetado, filtros do piloto, JWT HTTP real e visual mobile/desktop. Não representa aceite integral da tela V35.


## Etapa 2 — exportação privada de inadimplência (2026-10-10)

Relatório de inadimplência agora permite CSV compatível com Excel, por ação explícita: consulta paginada da mesma RPC com permissão tenant `finance.read`, limite de 1.000 registros, nenhuma planilha parcial se falhar, e sanitização anti-injeção de fórmula. Exclui CPF/e-mail/telefone. Não representa XLSX/PDF nem fotografia transacional única; QA real de navegador ainda pendente. Nenhum deploy produção.


## Etapa 2 — transferências internas e estornos em DEV, 2026-10-10

Comandos de movimentação entre contas e estorno append-only agora disponíveis em Financeiro > Transferências, migration #50. Exigem contas ativas da mesma Loja, saldo contabilizado, competência aberta, permissão institucional, motivo, auditoria e replay idempotente. O banco mantém DRE e transferências distintos. Teste negativo A/B de isolamento/cancelamento SQL passou com ROLLBACK, mas **ciclo positivo NÃO foi validado**: só há uma conta ativa em cada tenant piloto, e criação de tenant fictício temporário para fixture foi bloqueada pelas configurações de segurança. CI frontend verificar. PROD continua bloqueado.


## Master SaaS — promoção sucessora (2026-10-10)

O catálogo Master permite criar rascunho de uma promoção nova ou versão sucessora sem editar ofertas históricas. Migração DEV #49, `create_master_promotion_successor_idempotent`, controle de hash/replay, validação MASTER/MFA e serialização de série. Gate SQL com rollback passou. Não houve resgates, alterações de assinatura, faturas ou clientes.


## Etapa 2 — parametrização de aprovação de despesas (2026-10-10)

Além da fila de votos, o Financeiro possui agora cadastro e publicação de políticas de aprovação versionadas por Loja: nenhuma aprovação, todas as despesas ou limiar, mínimo 1–10 aprovadores e vigências futuras. RPCs com `approvals.manage`, auditoria, idempotência e constraint de vigência; SQL nas duas Lojas com ROLLBACK PASS. Stage2 ainda em execução.


## Master SaaS — ofertas por versão (2026-10-10)

Comandos Master DEV de rascunho e publicação de ofertas implementados com MFA/AAL2, idempotência e auditoria, integrados ao catálogo comercial. Novo número de migrations: 47. SQL rollback Master AAL2 positivo e tenant/AAL1/anon negativos passou. Promos não afetam automaticamente assinaturas e clientes existentes; futuras ofertas sucessoras, resgates e contratação ainda pendentes.


## Master SaaS — proteção de rascunho idempotente, 2026-10-10

RPC #46 `create_master_onboarding_draft_idempotent` protege mesma chave contra alteração de dados, com validação MASTER/AAL2 no servidor, e impede duplicidade de eventos ao retransmitir a mesma proposta. A interface Master usa esse wrapper. SQL AAL2 positivo e AAL1/tenant negativos com rollback. Legado ainda permitido para Master exige migração de clientes antigos antes de produção.


## Master SaaS — onboarding e panorama Cliente 360°, 2026-10-10

Além do catálogo, cobrança e suporte Master, já existe fluxo de rascunho de nova Loja e provisionamento após confirmação específica em DEV. Cria uma Loja e assinatura com tarefa de convite pendente, sem entrega externa verificada, usando RPC preexistente MASTER com MFA. Cliente360 traz status comercial, assinatura, faturas SaaS em aberto/vencidas e total de chamados; acesso exclusivo MASTER/MFA. SQL de ambos os fluxos foi executado com ROLLBACK e retentativa, sem clientes fictícios persistidos; testes frontend adicionados. Ainda não representa paridade total V35, nem autoriza produção.


## Master SaaS — resposta e acompanhamento de chamados (2026-10-10)
O Master DEV inclui agora uma fila de operação com histórico, métricas de primeira resposta e resposta ao chamado de cliente por RPC idempotente AAL2/Master. Chamados internos permanecem restritos e sem comando de resposta no frontend. SQL AAL2/RLS e React 162 testes passaram; demais telas Master e homologação por JWT HTTP real ainda pendentes.


## Etapa 2 — incremento transversal verificado 2026-10-09/10

O Financeiro DEV incorporou geração mensal idempotente (prévia, vigência e condições individuais), cobranças manuais/cancelamentos, fechamento mensal auditado, saldos de caixa/bancos, orçamento×realizado, indicadores globais da Loja e inadimplência por integrante. Operações institucionais agora incluem correção/cancelamento auditados com revisão otimista. Master SaaS recebeu área de consulta segregada por papel Master+AAL2, sem autorizar operação de contratos comerciais. SQL de regressão A/B com transações revertidas passou; os 42 arquivos migration do DEV foram versionados. **Faltam Master operacional, múltiplas telas completas e homologação de segurança, concorrência e UX. Não tratar esta base DEV como produção/homologação concluída.**


## Etapa 2 — fila de aprovação financeira (2026-10-09)

Decisões de aprovação/rejeição de despesas institucionais adicionadas ao Financeiro utilizando a view existente e o backend `approvals.review`, com wrapper idempotente DEV35. SQL teste A/B com ROLLBACK aprovado; não alterou aprovações reais. Ainda faltam a configuração de políticas, histórico, fluxo completo de múltiplos aprovadores e a paridade integral V35.


## Etapa 2 — obrigações institucionais operacionais, 2026-10-09

O Financeiro possui cadastro e liquidação parcial/total de contas a pagar e a receber, consumindo RPCs auditadas/idempotentes já existentes; não cria regras contábeis alternativas no navegador. O painel distingue obrigação de liquidação, verifica aprovação de despesas, integridade e escopo tenant. Testes SQL DEV A/B com ROLLBACK aprovados, CI 101/101 teste no último commit funcional. Etapa 2 permanece incompleta diante da paridade do piloto V35 e homologações HTTP/JWT e de concorrência.


## Etapa 2 — pagamentos de integrantes e DRE (2026-10-09)

Supabase DEV tem 34 migrations. Foram acrescentados no Financeiro os fluxos de registrar pagamento de integrante, alocar manualmente em cobrança e estornar com idempotência/auditoria, além de DRE por competência com dados efetivamente contabilizados. Os gates SQL A/B foram executados com ROLLBACK e mantiveram 17 cobranças e 16 pagamentos existentes. A Etapa 2 continua significativamente incompleta: faltam telas/integridade HTTP, módulos institucionais, relatórios/planilhas, Master SaaS e paridade V35.


## Etapa 2 — bloqueios contábeis por Loja e novas categorias (2026-10-09)

A migration DEV #32 removeu os SHARE locks globais da publicação, adicionou seis triggers de proteção das configurações por tenant e impede ativação de categoria/conta financeira sem cobertura nos planos contábeis publicados aplicáveis. Conta nova nasce inativa, permitindo planejamento de plano sucessor; categorias novas padrão inativas no formulário. SQL rollback/regressões A/B aprovados. Conexões simultâneas realmente independentes não foram validadas; produção permanece bloqueada.


## Incremento 10 — publicação de Plano Contábil DEV, 2026-10-09

A V35 possui agora fluxo de publicação explicitamente confirmada do Plano de Contas, com rechecagem atômica no Supabase DEV, idempotência e auditoria. A migração DEV31 revogou a exposição direta do endpoint legado `publish_accounting_plan`, mantendo-o apenas como etapa interna da RPC validada. Teste SQL de duas Lojas com fixtures revertidos demonstrou publicação válida, proteção contra duplicidades e erros de escopo. Exigir validação HTTP/JWT, concorrência, preview/mobile e paridade integral antes de produção; Etapa 2 ainda não encerrada.


## Etapa 2 — pré-publicação contábil, 2026-10-09

Pré-verificação de publicação do Plano de Contas integrada à tela, verificando obrigatoriedade de vínculos, natureza, hierarquia e vigência publicada. Migração DEV #30 e gate SQL A/B com ROLLBACK passaram. Ainda **não há publicação pelo frontend**, nem homologação HTTP/JWT, concorrência real ou paridade visual integral do piloto V35. Próxima etapa requer contrato de publicação atômica revalidado no servidor.


## Etapa 2 — plano contábil com 91 códigos e mapeamentos, 2026-10-08 Brasil

O template existente Corsys de 91 contas/86 pais foi reutilizado (não recriado). Planos draft futuros podem ser construídos de template, duplicata ou em branco; mapeamentos draft de categorias e contas financeiras agora têm UI e RPC auditada/idempotente. Supabase DEV alcançou 29 migrations. Plano publicado permanece somente leitura e imutável; publicação guiada e checagem integral de cobertura V35 pendentes. Gate SQL A/B com ROLLBACK passou. Não declarar Etapa 2 encerrada ou produção autorizada.


## Implementação incremental — identidade da Loja, 2026-10-08 Brasil

Parâmetros de contato, endereço/CEP/UF e chave PIX implementados em `organization_settings` com UI e RPC autorizada; 28 migrations aplicadas somente ao DEV. Persistência otimista e auditada, gatilho monotônico para proteger a revisão, sem alterações financeiras. Testes SQL A/B `ROLLBACK` aprovados, frontend/CI a conferir. Demais opções do HTML V35, logo, planos contábeis/mapeamentos e relatórios não concluídos.


## Etapa 2 — catálogos de contas/fundos/meios conectados, 2026-10-08 Brasil

Plano de Contas agora permite contas financeiras (bank/pix/cash/other), fundos e formas de pagamento com cadastro e status, autorização exclusiva `settings.manage` e histórico preservado. Dados permanecem separados por Loja; migrações25/26 aplicadas DEV. SQL A/B em ROLLBACK aprovado; frontend CI e homologação autenticada visual devem ser conferidos. Ainda não há movimentos ou saldos gerados por esses cadastros. Próximo: parâmetros da Loja e plano contábil. Etapa 2 não concluída.


## Etapa 2 — categorias/regras mensais implementadas, 2026-10-08

Cadastro de categoria por domínio/estado/recorrência/parcelamento, regra mensal com preço inicial futuro e preço sucessor conectados ao backend; migração23 aplicada DEV20261008203643. O catálogo vivo permanece com8categorias originais e nenhuma regra/preço novo persistido pelos testes. Não alterar elegibilidade existente nem semear valores de negócio sem revisão do piloto. CI anterior a301a83f/37839360346success; entrega atual conferir depois do push. Etapa2 EM EXECUÇÃO. Ver docs/V35_STAGE_2_IMPLEMENTATION.md para escopo/testes/limitações; campos/fluxos V35 pendentes permanecem obrigatórios.


## Validação final de valores individuais — 2026-10-08

Migration20261008202409 rejeita NaN/Infinity/-Infinity, valores acima de999999999999.99, negativos e precisão maior que2casas com22023 antes de qualquer persistência. Correção aditiva da RPC, sem editar migration já aplicada; mesmo catálogo/permissões/idem/audit. PostgreSQL aceita NaN em comparação não negativa; validação explícita necessária no servidor, além do formulário. Teste rollback ampliado NaN/Infinity/overflow passou antes/depois de aplicação. Nenhum valor não finito persistido pelo teste. Total22migrations alinhadas ao manifesto. Advisors permanecem40/3/1.
CI do incremento cargos/termos8a4beff0:37838896130/run46 completed success. Nenhuma publicação feita pela CI (bundle apenas validado sem upload). CI da correção de validação conferir no commit seguinte. Etapa2 em execução; HTTP real novo e paridade visual pendentes.


## Etapa 2 — cargos e termos futuros, 2026-10-08

Implementados catálogo de cargos (criação), atribuição com vigência e programação de mensalidade individual/isenta/geral. Migration CLI2.119.0 alinhada ao DEV20261008201550, duas RPCs idempotentes/auditadas com search_path vazio, require_permission antes de consultas e sem grants diretos ou alterações de RLS. settings.manage (ADMIN) para catálogo/termos; members.write (ADMIN/TREASURER) para atribuição de cargo. Motivo de programação obrigatório.
Termos começam em competência futura, cargos hoje ou depois; exclusões existentes rejeitam sobreposição. Vários cargos diferentes simultâneos continuam permitidos pelo contrato existente. Configurações não reescrevem ledger nem geram cobranças. Sucessão/encerramento de vigência aberta, ativação/desativação de catálogo e regras/preços versionados ainda pendentes.
Tela conectada lê quatro tabelas com organização/integrante explícitos, AbortSignal e rejeição de escopo inesperado. Mostra históricos, vazio real e até200registros. Falha ambígua bloqueia edição e repete mesma chave/payload até confirmação. Catálogo de regras mensais permanece vazio no DEV; fluxo mensal depende do próximo incremento de regras/categorias/preços, sem catálogo fictício persistido para aparentar funcionamento.

DEV_MEMBER_CONFIGURATION_ROLLBACK_PASS antes/depois de DDL; após aplicação também ADMIN A/B positivos, retries, sobreposição23P01, IDs estrangeiros23503, precisão/retroatividade22023, auditoria, TREASURER cargo positivo/configuração financeira negada, VIEWER e suspensão42501, anon sem EXECUTE. Claims SQL simuladas; NÃO nova prova HTTP/JWT ou corrida simultânea. Todos fixtures e mudanças de papel/assinatura/eligibilidade revertidos por ROLLBACK.
Typecheck/39 testes frontend/build PASS, chave pública placeholder só para build, sem publicação/homologação visual. CI desta entrega conferir no commit remoto. Advisors:40RPC definer autenticadas (38 anteriores +2 novas intencionais),3backend RLS sem policy e aviso preexistente de senha vazada; não declarar scanner limpo.
Próximo: categorias elegíveis e regras mensais/preços com vigência; depois sucessão de termos e estruturas financeiras. Etapa2 EM EXECUÇÃO. Paridade integral do HTML V35 continua obrigatória, inclusive campos ainda ausentes no banco. Produção e entrada em operação não autorizadas.


## Etapa 2 — cadastro/edição cadastral implementados, 2026-10-08

Novo comando public.save_member_profile usa members.write (ADMIN/TREASURER no catálogo existente), require_permission e bloqueio de assinatura. Payload permitido limitado a dados cadastrais; desconhecidos/CPF/organization_id/roles/valores financeiros rejeitados. Criação/edição transacionais por RPC, sem INSERT/UPDATE/DELETE direto para authenticated, sem alteração de RLS.
Reutiliza idempotency_begin/complete; mesmo envio retorna UUID sem novo audit, chave com payload diferente22023. Edição bloqueia a linha e compara updated_at exato, stale40001; ID estrangeiro23503, org/perfil/status não permitido42501. Trigger específico de members avança updated_at com clock_timestamp/maior que anterior, inclusive dentro da mesma transação; demais tabelas mantêm trigger original.
Audit registra ator, entidade, situação e nomes dos campos alterados; não copia contatos/observações para snapshots. Motivo livre deve evitar dados sensíveis desnecessários.
Formulário conectado ao Workspace: nome/preferencial, quatro situações, texto de grau/cargo, telefone/WhatsApp/e-mail, datas e observações; motivo obrigatório, duplicidade bloqueada, conflito pede reload. Falha ambígua mantém payload/chave e campos bloqueados até confirmação por retry; callback tardio não atualiza outra Loja.
Grau/cargo textual não substitui catálogo/cargo vigente. Mensalidade individual/isenção versionadas, criação de login, CPF, vínculos, cargos com vigência e paridade integral continuam pendentes; não concluir etapa2.

Migration gerada pela CLI2.119.0 e aplicada no DEV com versão20261008195936; fonte/hash no manifesto. Recuperação: forward-fix aditivo; se houver falha operacional, revogar EXECUTE da novaRPC e manter leituras/dados, sem apagar integrantes/ledger. Não aplicada produção.
DEV_MEMBER_PROFILE_COMMANDS_ROLLBACK_PASS antes e depois da aplicação: positivosA/B, retry, payload divergente, mass-assignment/date/name inválidos, estrangeiros, escrita direta, stale, VIEWER, suspensão e Master sem papeltenant. Claims simuladas/SQL, NÃO HTTP/JWT real novo. Zero integrantes temporários remanescentes; A/B ADMIN e assinaturasactive conferidos.
npm run check PASS: typecheck,36 testes frontend, build com chaveplaceholder; build não prova login/deploy. HTTP real novo, concorrência simultânea e homologação visual pendentes. CI do incremento de consulta880cc5a/run37834705645success; novaCI conferir após push.

Advisors pós-DDL:38 RPCs definer autenticadas (37 existentes + novaRPC intencional com require_permission),3 tabelas backend RLS sem policies e aviso preexistente de proteção contra senhas vazadas. Não declarar scanner zero nem modificar grants/RLS backend para remover avisos:
- [RPC autenticada definer](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable)
- [Tabelas backend sem policies](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy)
- [Proteção de senhas](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection)


SaaS multi-tenant de tesouraria e gestão financeira para Lojas Maçônicas. organization_id delimita tenant; obrigação não é pagamento; recebível não é caixa; fatos postados não são sobrescritos; saldos são derivados; privilégios Master exigem AAL2. Sem escrita financeira offline.

## Escopo mínimo obrigatório

Preservar no mínimo todas as funcionalidades, parâmetros e ideias documentadas na V35, backend e frontend, conforme determinação do proprietário em 2026-10-02. Consultar docs/V35_COVERAGE.md antes de implementar cada módulo. Entrega incremental não é redução de escopo. O HTML V34 operacional foi recebido separadamente: docs/V35_PILOT_PARITY.md e docs/V35_PILOT_INVENTORY.md registram 21 telas e os controles dinâmicos como mínimo obrigatório junto com a V35. Análise estática realizada; paridade visual/cliques ainda pendentes.

Fontes: docs/engineering/v35-source-manifest.json (origem histórica), v35-dev-runtime-manifest.json (19 migrations efetivamente aplicadas) e v35-preservation-baseline.json (ADRs/documentos/declarações originais). Next.js é alvo histórico; stack atual mantém React/Vite/TypeScript da branch foundation.

## Ambiente e autorização

Repo MichaelDeCarvalho/Corsys.TroncoDigital; branch feat/v35-dev-gate-20261002; PR draft #4, base feat/v35-foundation. Não fazer merge/deploy produção sem aprovação. Supabase DEV szqkdekwhzxsoxorgvaz, organização Michael - jobmcc, plano Free. DEV, dados fictícios e preview autorizados; qualquer cobrança deve ser apresentada antes. Sem upgrade ou recurso pago introduzido neste incremento.

## Estado atual

19 migrations DEV aplicadas, 138 tabelas públicas com RLS; duas Lojas fictícias e dois usuários ADMIN vinculados separadamente. Preview: https://corsys-tronco-digital-dev.corsys1.workers.dev/ . Tela pública/assets verificados. Proprietário confirmou os dois logins e visibilidade somente da própria Loja em 2026-10-02. Senhas não acessadas.

Frontend: Auth verificada por getUser, logout, seleção de Loja, integrantes com busca, abertura/listagem de chamados e consultas paginadas de cobranças/contas a pagar/receber. Consultas financeiras usam views existentes, sem escrita ou recálculo de saldos. Outros módulos V35 mantidos no backlog obrigatório em docs/V35_COVERAGE.md.

## Evidência e limites

Catálogo/invariantes SQL e isolamento com roles/claims simuladas anteriormente aprovados. Nesta etapa as três views financeiras puderam ser consultadas sob role authenticated, retornando zero registros; isso não comprova leitura positiva de fatos nem isolamento cruzado com dados existentes/JWT real. A confirmação manual do proprietário também não substitui testes negativos HTTP/JWT.

Gates restantes: JWT/RLS positivo/negativo, AAL2/MFA, suspensão, concorrência/idempotência, revisão desktop/mobile do fluxo autenticado e paridade com o HTML original. Nenhuma liberação de produção.

## Fonte V35 recebida e layout comum — 2026-10-03

O HTML V35 foi recebido e preservado separadamente do histórico V34. Consultar docs/V35_PILOT_RECONCILIATION.md e docs/V35_PILOT_V35_INVENTORY.md: 21 telas, 132 campos estáticos, três compartilhados e 301 ocorrências em 132 fragmentos. Todas as lojas usam um único layout reutilizável, conforme confirmação do proprietário; dados, identidade, papel e situação comercial variam por organização. Nove vídeos revisados; Ricardo/segunda loja e aviso de atraso agora têm amostra visual. Não exigir repetição integral das telas por cliente. Recebimento da fonte resolvido; paridade React/Supabase, mobile, comandos persistidos e autorização real permanecem pendentes. Nenhuma mudança de frontend/banco/deploy neste incremento.


## Etapa 1 iniciada — 2026-10-05 Brasil / 2026-10-06 UTC

Proprietário autorizou avançar pela sequência de oito etapas. docs/V35_DELIVERY_PLAN.md registra estado/evidência e pendências. Decisões comerciais em docs/adr/0005-commercial-launch-decisions.md e config/commercial-decisions.json: dois planos BRL 125/180 mensais, cobrança manual e futura Stripe preferencial; suporte interno/WhatsApp manual, automação futura; domínio pendente. Configuração registrada, catálogo/integrações ainda não ativados.

SQL de catálogo e isolamento reexecutado com sucesso. Novo scripts/verify_dev_subscription_and_staff.sql passou após corrigir fixture publicada sem timestamp: tolerância/suspensão/override, limites de staff/AAL e proteção do último Master; claims simuladas, helpers/triggers, rollback conferido sem dados temporários. Não equivale a HTTP/JWT/MFA reais ou comandos financeiros completos. dev-gate possui roteiro HTTP reforçado e exemplo dos UUIDs existentes, sem necessidade de chave administrativa. Oito testes locais passaram; roteiro HTTP autenticado ainda não executado por ausência das senhas em ambiente seguro. Não solicitar senhas/tokens pelo chat nem alterar credenciais existentes. Nenhuma migration, grant, schema, frontend, produção ou serviço pago alterado.


## Continuidade da etapa 1 — 2026-10-06 UTC

Ver docs/V35_STAGE_1_EVIDENCE.md. Invariantes financeiras e pós-V31 passaram. Novos roteiros verify_dev_financial_commands.sql e verify_dev_roles_and_support.sql passaram no DEV: RPCs nas duas lojas, idempotência sequencial/auditoria, leituras próprias/cruzadas, sobrealocação e IDs alheios, suspensão, perfis e suporte temporário/revogação/expiração. Claims simuladas; tudo revertido, zero fixtures temporárias conferidas. Oito testes locais PASS. Etapa 1 permanece em execução: JWT real, MFA real, matriz HTTP e concorrência simultânea ainda não comprovados. Nenhuma alteração de schema, grants, senhas, frontend, produção ou cobrança.


## Recuperação de senha DEV — 2026-10-07

Implementado Esqueci minha senha, solicitação resetPasswordForEmail com redirectTo da origem atual, tratamento PASSWORD_RECOVERY e formulário autenticado updateUser. SDK detectSessionInUrl=true; flag de recuperação é somente apresentação, identidade validada por getUser e RLS continua server-side. Formulário compara identidade antes de trocar senha, exige confirmação/12 caracteres, bloqueia duplicidade e limpa campos após tentativa; resposta de solicitação não confirma existência de conta. Recuperação mantém workspace oculto até retorno explícito ao login. Site URL/Redirect URLs DEV configurados conforme relato do proprietário, não conferidos via API. Reenvio e recuperação reais por e-mail dependem de homologação do proprietário; nenhum e-mail enviado pelo agente, nenhuma senha/token lido, nenhum grant ou schema alterado. Não declarar etapa 1 concluída. Ver docs/DEV_PASSWORD_RECOVERY.md.


## Smoke HTTP autenticado aprovado — 2026-10-07, 18:20 Brasil

Evidência: saída integral fornecida pelo proprietário, execução local Windows/Node
v24.20.0 na cópia da branch DEV. O agente não executou este comando com as credenciais;
a classificação é execução pelo proprietário com resultado PASS apresentado.
Nenhuma senha, token ou arquivo .env foi recebido.

Comando: npm run test:tenant-isolation.
Resultado:
PASS: real Auth identities, tenant reads/RPCs, tenant-to-Master denial and invalid JWT. Financial positive fixtures, MFA, suspension and concurrency remain separate gates.

Baseline HTTP aprovado: login/getUser dos dois UUIDs esperados, consultas próprias
positivas de organização/integrantes, consultas cruzadas explícitas ocultas,
views financeiras cruzadas, catálogo/configuração/staff Master ocultos,
RPC Master negada, chamado próprio criado/lido e chamado cruzado negado,
acesso anônimo restrito e JWT inválido rejeitado com HTTP 401.

Limites: views financeiras sem fatos próprios não comprovam isolamento financeiro
positivo por HTTP; os fatos SQL anteriores foram revertidos. Não aprova MFA real,
perfis/expiração/revogação/suspensão por HTTP, matriz completa de RPCs ou concorrência
simultânea. Etapa 1 continua EM EXECUÇÃO. A recuperação real por e-mail não foi
homologada: o proprietário encontrou a senha existente. Manter credenciais somente
no .env.dev privado local, sem commit/upload. Chamados legítimos do smoke permanecem
no DEV com prefixo RLS DEV TEST, conforme roteiro.


## Próximo gate preparado — 2026-10-07

Ver docs/DEV_FINANCIAL_HTTP_GATE.md. Estrutura financeira fictícia persistida nas duas lojas e plano DEV de valor zero com assinaturas active, sem cobrança, Auth/grants/schema alterados. Comandos SQL com claims simuladas despachados em paralelo: saldo disputado preservou uma alocação de 100 e crédito zero; mesma chave preservou uma cobrança/audit. Sobreposição exata não instrumentada; não equivale a HTTP real. Novo npm run test:financial-http preparado para credenciais privadas locais; 10 testes locais PASS e sintaxe PASS. Roteiro HTTP financeiro e MFA/suspensão/matriz ainda pendentes. Não apagar ledger nem repetir seed/roteiro após falha sem inspeção. Scripts antigos com precondição de zero planos/assinaturas agora bloqueiam por fixture alterada, esperado.


## Marco DEV — 2026-10-08

- Etapa 2 ganhou comando transacional e UI de sucessão/encerramento de mensalidade individual, com migração `20261008211155_member_term_transition`.
- Transição só em competência futura, com `settings.manage`, auditoria, idempotência, isolamento de tenant e sem alterações em cobranças passadas.
- Os fluxos do piloto V35 ainda não estão integralmente implementados; pagamentos/recorrência/planos/relatórios e paridade de todas as telas continuam backlog.
- Produção não autorizada; CI/HTTP real novos e homologação visual permanecem gates de aceite.

## V35 M01.01 — 09/11/2026

M01.01 prepara despacho de convite por operador Master com MFA. Vínculo, papel inicial, termos e homologação DEV continuam nas microentregas seguintes.

## V35 M01.03 — vínculo e aceite

M01.03 preparada sobre main 625a516a (PR #30). O Auth fornece o UUID ao finalizar o despacho. A RPC de aceite exige esse UUID autenticado, e-mail confirmado, perfil de sistema da própria Loja e, quando exigido, consentimento explícito à versão publicada vigente e ao hash. Vínculo, recibo, conclusão e auditoria são atômicos. Execuções antigas sem prova de identidade permanecem sem vínculo. Três testes locais do handler passaram. Gate PostgreSQL descartável incluído no CI. Ativação DEV aguarda aprovação.

---

## Lote M05 — Privacidade, Recuperação e Segurança Operacional (26/11/2026)

- Implementadas as Entregas A–F da M05 (`M05.01` a `M05.03`, decisões `D01` a `D06`, `ADR-0055`) em árvore isolada sobre a base `83e362d246c65a118967931c39b87ffae1e4a8f4`, preservando integralmente os patches `m0203-fechamento.patch`, `m03-contabilidade-relatorios.patch` e `m04-operacao-master-saas.patch`.
- M05 permanece `EM_EXECUCAO` até aplicação da migration `20261126180000_v35_m05_privacy_retention_recovery.sql` em PostgreSQL 17 descartável no CI / Supabase DEV (`szqkdekwhzxsoxorgvaz`), homologação de link real de recuperação por e-mail e medição da capacidade real de RPO/RTO na infraestrutura.

---

## Consolidação M06 — Versão Candidata V35 (M02.03 + M03 + M04 + M05 + M06.01/M06.03)

- **Ordem de consolidação aplicada sobre a base `83e362d246c65a118967931c39b87ffae1e4a8f4` (`main`, PR #75):** `1. M02.03 -> 2. M03 -> 3. M04 -> 4. M05`.
- **Artefatos individuais preservados byte a byte:** `m0203-fechamento.patch`, `m03-contabilidade-relatorios.patch`, `m04-operacao-master-saas.patch` e `m05-privacidade-recuperacao-seguranca.patch`.
- **Correções transversais de regressão entre módulos (`M06.03`):**
  1. `private.tenant_write_allowed` (`20261126120000_v35_m04_master_saas_operations.sql` + `Workspace.tsx`): corrigido para permitir escritas enquanto `status = 'past_due'` mesmo após o término da tolerância de 7 dias (`grace_until`), exigindo suspensão manual (`suspend_saas_subscription_manual_idempotent`) pelo operador Master AAL2 conforme decisão `C03`.
  2. Portabilidade integral (`20261126180000_v35_m05_privacy_retention_recovery.sql` + `TenantPrivacyPortabilityPanel.tsx`): `organization_full` ampliado para 41 datasets cobrindo M02, M03 (`accounting_plans`, `accounting_accounts`, `accounting_plan_role_mappings`), M04 (`saas_subscriptions`, `saas_subscription_price_terms`, `saas_scheduled_subscription_changes`, `saas_invoices`, `saas_payment_agreements`, `customer_support_tickets` e `customer_support_messages` restritos a `ticket_scope = 'tenant'` e `visibility = 'customer'`) e M05, com distinção explícita no manifesto (`binary_files_included = false`) entre inventário de metadados/hashes SHA-256 de anexos elegíveis e objetos binários do Storage privado.
  3. Janela pós-cancelamento `D01` de 90 dias unificada entre M04 (`read_tenant_commercial_status`) e M05 (`private.m05_retention_snapshot`) tanto para `canceled` quanto para `cancel_scheduled` após `current_period_end`.
