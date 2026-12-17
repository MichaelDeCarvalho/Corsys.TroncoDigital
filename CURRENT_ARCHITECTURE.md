## ADR-0058 — Estado de implantação DEV (17/12/2026)

Migration remota `20261217153533` (Git `20261216120000`) em Supabase DEV `szqkdekwhzxsoxorgvaz` instala governança MFA aditiva, vínculo determinístico sessão/fator, autorizações únicas, RLS e funções intermediárias de reset limitadas ao service_role. Duas novas tabelas RLS ativas, sem escrita direta authenticated. Edge `mfa-recovery-reset` ACTIVE v1, verify_jwt=true, fontes relidas idênticas ao HEAD funcional `7c32c8be`; fallback de origem para ONBOARDING_APP_ORIGIN previsto no código, runtime ainda por verificar. Cloudflare build DEV SUCCESS Version `23f637df-8cba-454f-a1d4-efcf80e0b96c`; página pública acessível. Não confundir metadados reais/ACL ou teste SQL descartável com homologação operativa de Auth/JWT real. Limites ADR-0058 de expiração/reconciliação de sessões permanecem. Sem PROD.

---

## Checkpoint Chat — PR #97, regressão de revogação (17/12/2026)

- HEAD `4027653c566348e3b8b80c61b0ee3ddb1365a95e`: backup/restore PG17 49968233479 PASS; static/frontend/onboarding PASS. Foundation 49968235401, job 154019886776, executou T21, T22 e o teste de incidente subsequente até a revogação de acesso. O RPC histórico de revogação falhou com 22023 porque o novo trigger exigia finalidade de recuperação para um registro terminal de revogação. Regressão real de compatibilidade, não falha de asserção.
- Correção candidata: classificação server-side `security_revocation` exclusivamente para `compromised_revocation / revoked_access`, sem depender de texto. A guarda ADR-0057 de ator, autorização e imutabilidade permanece intacta; a finalidade não pode ser usada no RPC de registro de recuperação nem habilitar recadastramento. Testes adicionais de negativa VIEWER/AAL1, replay, imutabilidade, supressão da elegibilidade e preservação dos fatos. Nenhum registro histórico é alterado.
- CI do novo candidato pendente. Sem merge, migration aplicada, deploy, Auth hospedado, Gemini/Work ou PROD.

---

## ADR-0058 — Ajustes de integração MFA (PR #97, 16/12/2026)

Candidato ainda não integrado: novas recuperações exigem finalidade explícita validada pelo servidor e imutável, sem fallback operacional por texto; o segundo MASTER revisa a finalidade. O contrato RPC legado sem finalidade rejeita novas solicitações. A checagem e a finalização do reset exigem lease ativo de dois minutos e mesmo ator/claim. A fixture PG17 de backup representa metadados Auth sintéticos e uma sessão vinculada; não altera Auth hospedado. CI e homologação real pendentes no candidato.

---

## M05 — Cadastramento Inicial e Recadastramento Autorizado de MFA (`SEC-V35-MFA-ENROLL-001` / `R2` / `ADR-0058`, 16/12/2026)

- **Banco (migration aditiva preparada em patch, não aplicada remotamente):** `supabase/migrations/20261216120000_v35_m05_mfa_enrollment_governance.sql` adiciona colunas de ciclo de vida MFA em `public.platform_staff` com default seguro `'pending_initial_enrollment'` + reconciliação via CTE PostgreSQL válida (`R1-01`) das contas existentes contra `auth.mfa_factors` verificados reais (`mfa_authorized_factor_id`); cria `public.mfa_enrollment_authorizations` (com snapshot imutável `expected_old_factor_ids` `R1-02`, `claim_id`/lease 2 min/auditoria de reconciliação `R1-03`) e `public.tenant_privileged_mfa_states` (`ADR-0057`); endurece `private.is_platform_staff`, `private.has_active_support_session`, `public.claim_onboarding_invite`, `public.list_platform_support_staff`, `private.belongs_to_org`, `private.has_permission` e `private.is_tenant_user` via `private.has_verified_authorized_mfa_session` e contenção global da identidade em `private.tenant_user_mfa_gate_satisfied` (sem mutar RBAC de outras organizações, `R1-04`); adiciona `operational_purpose` default `'legacy_unclassified'` imutável e atribuição server-side na criação (`R1-05`), elegibilidade objetiva (`private.recovery_mfa_eligibility` exigindo papel canônico `ADMIN`, bloqueando `multi_org_identity_blocked` e `unclassified_historical_record`, sem UUID hardcoded), e RPCs `provision_platform_staff_idempotent`, `list_platform_staff_mfa_governance`, `authorize_mfa_recovery_factor_reset`, `claim_mfa_recovery_factor_reset`, `verify_mfa_recovery_factor_reset_claim`, `finish_mfa_recovery_factor_reset` e `reconcile_mfa_recovery_factor_reset_idempotent`.
- **Edge Function server-side (`supabase/functions/mfa-recovery-reset/`):** handler de privilégio mínimo com CORS restrito, autenticação `MASTER/AAL2`, validação estrita do claim (`claim_id`, `target_user_id`, `expected_old_factor_ids`), exclusão restrita exclusivamente à interseção com `expected_old_factor_ids` (`R1-02`), revalidação `verify_mfa_recovery_factor_reset_claim` antes de cada `deleteFactor` (`R1-03`) e finalização com comprovação de escopo (`42501`), 0 fatores antigos verificados e 0 sessões `AAL2` ativas.
- **Frontend (`src/lib/mfa-enrollment.ts`, `src/lib/master-operations-m05.ts`, `src/auth/MfaGate.tsx`, `src/components/MasterPrivacyOpsPanel.tsx`, `src/components/MasterOperations.tsx`, `src/styles.css`):** preserva `ADR-0037`; aplica fail-closed para sessão `AAL2` desvinculada de fator ou aguardando remoção/reconciliação server-side de fator perdido; executa limpeza escopada por `authorization_id` com reconsulta pré-`unenroll` de fatores `unverified` (nunca toca fatores `verified`); adiciona ações *"Remover fator antigo (Auth Admin)"* e *"Reconciliar reset MFA"* (`R1-03`) + gating estrito `mfa_reenroll_eligible` (com mensagens claras para `unclassified_historical_record` e `multi_org_identity_blocked`) em `MasterPrivacyOpsPanel`; integra provisionamento e autorização de `initial_provisioning` na aba existente **Equipe e Segurança** de `MasterOperations.tsx`.
- **Testes & CI:** `src/lib/mfa-enrollment.test.ts` (27), `src/auth/MfaGate.test.tsx` (22), `src/components/MasterPrivacyOpsPanel.test.tsx` (10), `src/components/MasterOperations.test.tsx` (6), `supabase/functions/mfa-recovery-reset/handler.node-check.mjs` (9/9 testes, no job `onboarding` de `.github/workflows/foundation-checks.yml`) e gate PostgreSQL 17 `scripts/check_privacy_recovery_pg.py` (`T16–T22`, cobrindo `MFA-01`..`MFA-08`, `R1-01`..`R1-05` e corrida real em duas conexões `psql`).

---

## M05 — Security Hotfix `SEC-V35-B4-001`: Dupla Aprovação Independente MASTER/AAL2 (`ADR-0057`, 15/12/2026)

- **Banco (migration aditiva preparada em patch, não aplicada remotamente):** `supabase/migrations/20261215120000_v35_m05_privileged_recovery_dual_approval.sql` adiciona colunas de rastreabilidade (`primary_verified_at`, `secondary_decision`, `secondary_verified_at`, `secondary_notes`, `secondary_auth_aal`, `dual_approval_verified`) sem mutar linhas históricas, cria a tabela imutável `public.saas_access_recovery_approvals` (`unique (recovery_request_id, approval_stage)`, `unique (recovery_request_id, approver_user_id)`, RLS `SELECT` apenas `MASTER + AAL2`), triggers `BEFORE INSERT/UPDATE/DELETE` de imutabilidade e guarda, helper `private.m05_recovery_evidence_fingerprint` e `private.is_privileged_recovery_dual_approved`.
- **Fluxo em duas etapas autenticadas:** `register_privileged_recovery_decision_idempotent` bloqueia aprovação unilateral e UUID/evidência do 2º operador; `review_privileged_recovery_request_idempotent` exige um 2º `MASTER` ativo distinto em `AAL2` (autorização antes da idempotência), serializa concorrência via `FOR UPDATE`, vincula a revisão à evidência primária e registra auditoria individual em `saas_master_audit_logs`. `list_access_recovery_requests` sinaliza registros legados com `dual_approval_verified = false` e `legacy_unverified_approval = true`.
- **Frontend & Testes:** `src/lib/master-operations-m05.ts` e `src/components/MasterPrivacyOpsPanel.tsx` removem aprovação unilateral/campo de UUID na Etapa 1 e expõem revisão inline autenticada de Etapa 2 + alerta para registros legados. Gate `scripts/check_privacy_recovery_pg.py` expandido com `T01–T14` (incluindo corrida em duas conexões `psql` e preservação de registro legado).

---

## M01/M03 — Implantação contábil inicial (Issue #92 / ADR-0056, 11/12/2026)

- Push `a9ecb69c` recebido; CI `48796332695` com 733/733 Vitest, 99 arquivos e 4/4 jobs, inclusive novo gate PG17. Migration `20261207150000_v35_m01_m03_initial_accounting_bootstrap.sql` ainda não aplicada no DEV.
- Decisão AC-V35-20261207-01: primeiro plano corrente somente sem plano publicado/fatos/saldos/legado; bloqueio transacional e competência civil da Loja. Ajuste restrito no candidato: pré-publicação corrente inicial bloqueia se os oito papéis Anexo III não estiverem mapeados para contas analíticas ativas compatíveis; mensagem UI e teste negativo PG17/Vitest. Vigência futura existente preservada. CI do ajuste pendente.
- Escopo V35 congelado após #92: não repetir aceites aprovados, não abrir melhorias opcionais. Próximos passos: integração do ajuste, CI, migration DEV e homologação de Loja nova; depois somente aceites residuais do cronograma. Sem PROD.

---

## M03 — Publicação do plano fictício 2027 no DEV (07/12/2026)

- Fixture DEV QA INTERFACE B 20261014, plano 8abfc4ca-787c-4b80-9505-47e0d37a601f, vigência 01/01 a 31/12/2027. Interface e banco confirmaram published em 07/12 às 17h07 BRT. Plano histórico 2026 preservado.
- Onze contas analíticas novas, oito papéis do Anexo III, duas contas financeiras vinculadas e zero categorias ativas na validação. Pré-publicação sem impedimentos. Auditoria confirmou 11 criações, 8 papéis e 2 vínculos. Replay com a mesma chave ainda não aferido.
- ADR-0053 preservado: complemento de estrutura somente em draft, natureza e classificação validadas, publicação governada e imutabilidade em seguida. Sem nova decisão estrutural.
- O bundle DEV index-BIT6qIcy.js apresentou o cadastro novo em operação. Login Cloudflare exigido para vincular formalmente versão e tráfego ao SHA 6556aa55.
- Competência vigente em dezembro de 2026 é anterior ao plano. Nenhum fato de 2027 foi lançado. Receita, despesa, Diário, Razão, DRE e exportações positivas aguardam competência admissível. M05 binário privado/replay/isolamento e demais aceites por perfil seguem abertos. Nenhum novo deploy, migration, CI manual, Beta ou PROD.

---

## M05.01 — Hardening LGPD integrado e publicado no Supabase DEV (27/11/2026)

A RPC `register_tenant_privacy_request_idempotent` mantém assinatura e autorização server-side, com confirmação por sessão própria no método autenticado, métodos documental/presencial restritos ao controlador, hash idempotente incluindo notas e retorno de método/estado de verificação. Painel desmarca confirmação por padrão, valida retorno, sinaliza falha parcial e reconcilia envio incerto na sessão. Migration aditiva DEV `20261127033450` (Git `20261126190000`), CI PASS; publicação frontend/aceite real não comprovados. ADR-0055 preservado; não houve mudança de arquitetura estrutural. Evidências e próximos aceites no cursor.

---

## M04 — Operação Master SaaS (`ADR-0054`, 26/11/2026)

- **Banco (migration aditiva preparada, não aplicada remotamente):** `supabase/migrations/20261126120000_v35_m04_master_saas_operations.sql` adiciona `private.tenant_write_allowed` / `private.tenant_active_seat_count` / `private.tenant_seat_limit`, enforcement `C07` em `assign_tenant_user_role` e `accept_onboarding_invite`, ciclo comercial/inadimplência/suspensão manual/D01 (`confirm_saas_subscription_hiring_idempotent`, `schedule_saas_plan_change_idempotent`, `apply_scheduled_saas_plan_change_idempotent`, `mark_saas_subscription_past_due_idempotent`, `suspend_saas_subscription_manual_idempotent`, `reactivate_saas_subscription_idempotent`, `cancel_saas_subscription_idempotent`), ledger manual SaaS (`register_saas_payment_idempotent`, `allocate_saas_payment_idempotent`, `reverse_saas_payment_allocation_idempotent`, `reverse_saas_payment_idempotent`, `void_saas_invoice_idempotent`, `apply_saas_invoice_adjustment_idempotent`, `record_saas_payment_agreement_idempotent`, `register_saas_fiscal_document_idempotent`, `read_master_saas_financial_summary`) e suporte/triagem/aviso (`add_master_support_internal_note_idempotent`, `assign_master_support_ticket_idempotent`, `create_saas_internal_ticket_idempotent`, `list_platform_support_staff`, `read_tenant_active_support_session`) + 7 status em `search_platform_master_tenants`.
- **Frontend & CI:** `src/lib/master-subscriptions.ts`, `src/lib/support-sla.ts`, `MasterSubscriptionLifecyclePanel.tsx`, modelos R$125/R$180 em `MasterPlanLifecycle.tsx`, ledger/acordos/`Resumo SaaS` em `MasterBilling.tsx`, SLA/triagem/notas internas em `MasterSupportQueue.tsx`, resumo de Jobs em `MasterOperations.tsx`, aviso `C02` em `OnboardingAcceptance.tsx`, assentos sob demanda em `Cadastros.tsx`, status comercial/D01 em `Configuracoes.tsx` e banners em `Workspace.tsx`; gate `scripts/check_master_saas_m04_pg.py` integrado em `.github/workflows/foundation-checks.yml`.

## M03 — Livros Contábeis Gerenciais, Papéis Anexo III e DRE Gerencial B01 (`ADR-0053`, 26/11/2026)

- **Banco (migration aditiva preparada, não aplicada remotamente):** `supabase/migrations/20261126000000_v35_m03_accounting_books_and_dre.sql` adiciona `public.accounting_plan_role_mappings`, `public.set_accounting_plan_role_mapping_idempotent`, a projeção `private.tenant_accounting_journal(uuid)` e as RPCs `read_tenant_accounting_diary_summary`, `read_tenant_accounting_diary`, `read_tenant_accounting_ledger` e `read_tenant_dre_gerencial` (`reports.read`), com fail-closed (`integral_ok = false`) para eventos sem mapeamento ou registros legados `non-posting`.
- **Frontend e exportação integral:** `src/lib/accounting-books.ts`, `src/lib/dre-report.ts` e `src/lib/report-export.ts` validam centavos com `BigInt`, completude de paginação, continuidade de saldo `D`/`C` e aviso não fiscal obrigatório antes de habilitar XLSX multi-aba ou impressão/PDF (`AccountingRoleMappings`, `AccountingDiary`, `AccountingLedger`, `DreGerencialPanel`).

---

## M01.04 — andamento vigente (25/11/2026)

Fixture não contratual preparada no DEV e Loja fictícia provisionada com Master/MFA real. Convite ainda queued; nenhum envio. Lacuna da ação de envio corrigida em OnboardingInviteSender, com CORS restrito e bloqueio de repetição incerta; evidências, manifesto/expiração da fixture e gates de CI/deploy/envio em SESSION_HANDOFF.md. M01 segue EM_EXECUCAO. Sem migrations adicionais, mudanças em clientes existentes ou PROD. ADR-0052 registra o recorte.

---

## Incremento vigente — 25/11/2026

RPC aditiva save_platform_identity e tabelas/RPCs de onboarding acceptance instaladas no DEV; mapeamento Git→versão remota em docs/V35_MIGRATION_RECONCILIATION_DEV.md. MASTER/AAL2 e ACLs verificados. Edge onboarding-invite ACTIVE v3, verify_jwt=true; ONBOARDING_APP_ORIGIN e callback restrito ao DEV configurados e relidos. Fontes publicadas idênticas ao Git; jornada de aceite real ainda pendente. DRE apresentada como gerencial; cálculos preservados. PROD isolado/vazio continua preparação sem deploy. Evidência e limites em SESSION_HANDOFF.md.

---

## Editor Master da identidade da prestadora — 25/11/2026

Implementação da ressalva A04/E03: formulário de identidade em MasterPlatformConfig e RPC save_platform_identity, somente MASTER/AAL2, allowlist de dez campos, nulos para opcionais, lock/CAS de updated_at, audit de nomes de campos sem valores pessoais, sem editar política comercial/termos/contratos. Resposta incerta exige atualização/reconciliação antes de novo envio. CNPJ numérico e alfanumérico aceitos em formato (sem afirmar consulta/validação cadastral oficial). Fonte de formato: Receita Federal, https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/acoes-e-programas/programas-e-atividades/cnpj-alfanumerico .

Migration nova 20261125210000_v35_platform_identity_master_edit.sql preparada; ainda NÃO APLICADA no DEV neste registro. Teste PostgreSQL descartável real incluído no CI (DDL rollback, negativas, allowlist, CAS, atomicidade e auditoria). TypeScript PASS; PlatformIdentityEditor/MasterPlatformConfig 18/18 PASS locais. PostgreSQL/CI do novo incremento a conferir; não são substituídos por mock. Nenhum dado de identidade existente atualizado. Rollback de UI: retirar o editor; função aditiva pode permanecer sem uso até forward-fix, sem apagar audit.

PR #68 integrado em 4031452307e771d526e9082dc2a67c59282ff486 após 3/3 PASS; aprovação com ressalvas persistida em docs/V35_CLOSURE_APPROVAL.md e ADR-0050. DRE gerencial entregue na revisão anterior; cadastro real permanece ao final. Próximo gate: CI PostgreSQL e aplicação aditiva exclusivamente DEV após preflight/read-back. PROD/limpeza continuam fora da operação corrente.

## Aprovação consolidada com ressalvas — 25/11/2026

Fonte vinculante: [V35_CLOSURE_APPROVAL.md](docs/V35_CLOSURE_APPROVAL.md). Pacote AC-V35-20261125-v1 aprovado pelo proprietário, com DRE **gerencial** (oficial pelo contador), sigilo de todo conteúdo, cadastro real da prestadora ao final em editor Master/MFA, início comercial sem fatos de homologação e conta QA isolada no DEV. Dados reais ainda ausentes não bloqueiam desenvolvimento. Diário/Razão não foram excluídos pela ressalva sobre DRE; mantêm gates próprios. Autonomia DEV aprovada; implantação PROD depende do gate final. Nenhuma limpeza/reset agora.

Lote 01: PR #67 integrado em f9e1f56cb4ecc78ba454acfff5dbe7e28c561d96 após CI 581ba2f 3/3 PASS. PR #50 fechado como SUPERSEDIDO: fixture e lockfile já idênticos à main, runner endurecido e teste presentes; sem merge do diff antigo. Preservadas evidências e estados das macros, inclusive M06.02 CONCLUIDO.

Neste incremento, identificação gerencial em navegação, telas, configurações e títulos/escopo de exportações; retirada alegação de validade fiscal pela publicação de plano. Cálculos/RPCs/segurança inalterados. TypeScript PASS; 38/38 testes focados em cinco arquivos PASS localmente. Editor de identidade ainda é lacuna a executar, não declarado pronto. Registro de aprovação inclui as minutas com sigilo reforçado; uso jurídico real continua condicionado aos gates existentes.

## Estado de ambiente reconciliado — 25/11/2026

Sobre `62a6ba87bd30b85bee4f6aa640b25bd3b02aae90`, a leitura do DEV confirmou a migration de timezone sob `20261115184137` e as três funções privadas canônicas presentes. O arquivo Git `20261115120000` permanece intacto. CI `45686141566` e Workers Builds DEV SUCCESS confirmados. Esta nota corrige referências antigas a aplicação pendente; não modifica arquitetura nem declara nova homologação. Ver reconciliação vigente no início de `PROJECT_CONTEXT.md` e plano de aceite em `docs/V35_SCREEN_PARITY_MATRIX.md`.

## V35 M06.02 — Encerramento Técnico e Evidência de Concorrência/CI (`534eb6b4`, 25/11/2026)

- **Gates remotos verificados sobre `534eb6b4b7ea0860288e3dfe6d6f6ec93a1c0239`:** GitHub Actions **`45529859036` 3/3 PASS** (`static` PASS, `onboarding` PASS com `Commercial concurrency PostgreSQL gate` **`C01–C05` PASS** e integridade relacional/auditoria de `saas_plan_version_entitlements`, `saas_plan_versions` e `saas_master_audit_logs` PASS em `postgres:17` descartável, e `frontend` PASS com `625/625` testes + `wrangler deploy --config wrangler.dev.jsonc --dry-run`) e Cloudflare **Workers Builds DEV** **SUCCESS** (Build ID `3ca9d183-730d-4f76-868c-faca67a5054b`, Version ID `0f6747d8-2461-4d54-bef5-6f94725590d9`).
- **Homologação operacional DEV (`szqkdekwhzxsoxorgvaz`, Cloudflare DEV `46499507`):** ADR-0049 (`20261125002909_v35_commercial_draft_audit_logs`) validada com homologação autenticada **MASTER/AAL2 PASS**, eventos comerciais **39, 40 e 42** + exclusões controladas **43 e 44** em `saas_master_audit_logs`, catálogo restaurado sem resíduos comerciais observados e paginação SQL em duas páginas **PASS** (`M06.02` marcada como `CONCLUIDO` com ressalvas no quadro de execução; macro `M06` segue `EM_EXECUCAO`).
- **Limitações/ressalvas mantidas sem alteração das RPCs:** paginação visual além da primeira página permanece **`NOT EVALUATED`**; permanece **não eliminado** o risco teórico residual de deadlock (`40P01`) por ordenação inversa de locks entre `update_saas_plan_version_draft` (`saas_plan_versions -> saas_plans` em plano sem versão publicada) e `delete_saas_plan_if_unused` (`saas_plans -> saas_plan_versions`), mitigado por rollback determinístico fail-closed do PostgreSQL sem corrupção.

## V35 M06.02 — Consolidação Pós-Migration ADR-0049 no DEV e Alinhamento da UI (24/11/2026)

- **Ativação confirmada exclusivamente no Supabase DEV (`szqkdekwhzxsoxorgvaz`, sem alterações em PROD):**
  - Arquivo versionado em `765a8a661f7375a22183f17c35036a297f4c1e79`: `supabase/migrations/20261124220000_v35_commercial_draft_audit_logs.sql`.
  - Versão aplicada remotamente no DEV: **`20261125002909_v35_commercial_draft_audit_logs`** (divergência de timestamp registrada em `docs/V35_MIGRATION_RECONCILIATION_DEV.md`, preservando o nome do arquivo no Git e os oito registros históricos anteriores).
  - Validação PostgreSQL no DEV: aplicação `SUCCESS`; três RPCs atualizadas (`update_saas_plan_version_draft`, `create_saas_plan_successor_draft`, `update_saas_promotion_draft`) presentes no catálogo com `SECURITY DEFINER`, `anon` sem permissão de execução e controle `MASTER + AAL2` preservado; teste transacional `test_commercial_draft_audit_rollback.sql` aprovado com **`COMMERCIAL_DRAFT_AUDIT_ROLLBACK_PASS`**, mantendo dados de negócio e contagem de auditoria preservados após `ROLLBACK`.
- **Alinhamento pós-ativação da interface (`src/components/MasterPlanLifecycle.tsx`, `src/components/MasterPromotions.tsx`):** atualizados exclusivamente os textos informativos descritivos para refletir auditoria transacional em `saas_master_audit_logs` também na edição de rascunho de plano, criação de versão sucessora de plano e edição de rascunho promocional, preservando formulários, RPCs, contratos, validações e layout.
- **Pendências explícitas:** concorrência simultânea real entre duas sessões permanece **`NOT EVALUATED`**, e a homologação operacional autenticada no navegador DEV (`Work`) permanece pendente (`M06.02` segue `EM_EXECUCAO`).

## V35 M06.02 — Auditoria Transacional e Validação Estrita do Ciclo de Vida Comercial (`ADR-0049`, 24/11/2026 — preparado, sem aplicação remota)

- **Escopo preparado sobre a base `dea48d9ca522e91de90dee2f307cf1249ac3be63`:** migration aditiva `supabase/migrations/20261124220000_v35_commercial_draft_audit_logs.sql` e teste transacional `ROLLBACK` `supabase/tests/test_commercial_draft_audit_rollback.sql` fechando a lacuna de auditoria em `public.saas_master_audit_logs` para `public.update_saas_plan_version_draft` (`saas_plan_version.draft_updated`), `public.create_saas_plan_successor_draft` (`saas_plan_version.successor_draft`) e `public.update_saas_promotion_draft` (`saas_promotion.draft_updated`), mantendo todas as 66 migrations do manifesto baseline inalteradas.
- **Ordem de locks preservada (`F1`):** `public.update_saas_plan_version_draft` mantém estritamente o lock inicial em `public.saas_plan_versions ... FOR UPDATE` seguido da atualização condicional de `public.saas_plans` somente quando não existe versão publicada — preservando ordem compatível com `public.publish_saas_plan_version` e eliminando risco de inversão de lock (`40P01`).
- **Guarda fail-closed de entitlements (`F2`) e validações alinhadas (`F3`):** `update_saas_plan_version_draft` e `create_saas_plan_successor_draft` removem `coalesce(p_entitlements, '{}'::jsonb)` e rejeitam `p_entitlements IS NULL`, JSONB não-objeto ou payload `> 16000` bytes (`SQLSTATE 22023`) antes de adquirir locks ou invocar `private.replace_plan_version_entitlements`, preservando `'{}'::jsonb` quando explícito. Demais limites espelham `create_master_plan_draft_idempotent`, `create_master_promotion_draft_idempotent` e o frontend (`MasterPlanLifecycle.tsx`, `MasterPromotions.tsx`), sem impor `p_valid_from > now()` em edição de rascunho promocional.
- **Execução remota e PostgreSQL runtime:** nenhuma migration foi aplicada em DEV/PROD; execução real em PostgreSQL da `test_commercial_draft_audit_rollback.sql` e contenção paralela multi-sessão permanecem `NÃO AVALIADOS` até aplicação controlada no DEV.

## V35 Fechamento dos Gates M02.03 / M04.03 / M06 — Roteiro HTTP Read-Only, Master Mobile 320 px e Regra de Data Civil por Fuso da Loja (15/11/2026)

- **ENTREGA 1 — Roteiro HTTP Real Separado em Somente Leitura vs Persistente (`dev-gate/`):**
  - `dev-gate/tests/negative-http-authorization.mjs` foi dividido em dois grupos independentes:
    - **Grupo A (Somente Leitura — padrão em `npm run test:negative-auth:readonly --prefix dev-gate` e `npm run test:negative-auth --prefix dev-gate`):** executa apenas leituras e RPCs `READ` com sessões JWT reais do Supabase Auth (`signInWithPassword` + `getUser`): leituras positivas próprias de Loja A e Loja B, bloqueio bidirecional Loja A ↔ Loja B (`42501` em RPCs, `0` linhas em views/tabelas), usuário sem `finance.read` negado (`42501`), Master AAL1 bloqueado em `read_platform_master_overview`, `list_platform_master_tenants`, `list_master_audit_events` e `saas_jobs` (sem chamar RPCs de escrita), e Master AAL2 autorizado nas consultas de leitura.
    - **Grupo B (Persistente — bloqueado por padrão):** exige simultaneamente `--include-persistent` e `ALLOW_DEV_PERSISTENT_AUTH_TESTS=true`, usando a assinatura canônica de 11 parâmetros de `create_institutional_payable` (`p_accounting_period` incluído).
  - `dev-gate/tools/isolation-assertions.mjs` endurecido: `assertPermissionDenied` rejeita explicitamente `PGRST202`, `42883` e `22023` para eliminar falsos `PASS` por erro de assinatura ou parâmetro; adicionada `assertAuthorizedRpcSuccess`.
- **ENTREGA 2 — Correção Cirúrgica da Navegação Master Mobile (`320 px`):**
  - Diagnóstico da divergência entre clique por coordenada e tecla `Enter` no botão `"Operação e suporte"` em `320 px`: em `@media (max-width: 960px)`, o drawer `.sidebar` (`position: fixed; z-index: 100; transition: transform .22s ease; display: flex !important`) não definia `pointer-events: none` quando fechado/recolhendo, interceptando cliques na coordenada vertical do 8º item de `.side-nav` (`DRE Contábil`, `id: 'dre'`).
  - Correção aplicada em `src/styles.css` (`pointer-events: none; box-shadow: none;` em `.sidebar` fechado e `pointer-events: auto;` em `.sidebar.open` no media query `<= 960px`) e `type="button"` explícito nos 8 botões de seção de `src/components/MasterConsole.tsx`, com regressão coberta em `src/components/ResponsiveLayout.test.tsx`.
- **ENTREGA 4 — Data Civil Financeira e de Inadimplência por Fuso Horário da Loja (`ADR-0048`):**
  - Migration aditiva `supabase/migrations/20261115120000_v35_tenant_timezone_financial_dates.sql` implementa `private.is_valid_iana_timezone(text)`, constraint/trigger `validate_organization_settings_timezone` (`22023`), `private.tenant_current_date_at(uuid, timestamptz)` e `private.tenant_current_date(uuid)` com base em `public.organization_settings.timezone` (default `'America/Sao_Paulo'`).
  - Aplica `private.tenant_current_date(p_organization_id)` de forma uniforme em `read_tenant_financial_dashboard`, `read_tenant_delinquency`, `read_tenant_delinquency_bucket_summary`, `read_tenant_delinquency_filtered` e 16 funções/triggers financeiras e contábeis por Loja, mantendo auditorias em `timestamptz` (UTC) e preservando intactas todas as migrations históricas do manifesto.

## V35 Fechamento Pós-Homologação Work — DEV Sync, Responsividade P2 e Análise P1 Timezone (13/11/2026)

- **Convergência de Migrations no Supabase DEV (`szqkdekwhzxsoxorgvaz`):** Em `2026-11-13`, o Supabase DEV recebeu as três migrations que constavam como pendentes na rodada anterior:
  - `20261110220000_v35_cash_flow_detail.sql` → aplicada em DEV sob versão **`20261113230306`** (`read_tenant_cash_flow_detail`, M02.02-D);
  - `20261111220000_v35_jobs_read_aal2.sql` → aplicada em DEV sob versão **`20261113230344`** (leitura de `saas_jobs` com `MASTER` + `AAL2`, M04.03-B);
  - `20261113123000_v35_tenant_delinquency_buckets.sql` → aplicada em DEV sob versão **`20261113230430`** (`read_tenant_delinquency_bucket_summary` e `read_tenant_delinquency_filtered`, M06.01).
  - Plano seguro de reconciliação para as **78** migrations do repositório vs **77** registradas no DEV (incluindo as **7** divergências de timestamp e preservação estrita dos **66** arquivos baseline em `docs/engineering/v35-dev-runtime-manifest.json`) documentado em `docs/V35_MIGRATION_RECONCILIATION_DEV.md` (nenhum comando remoto executado).
- **Arquitetura de Layout Responsivo (`320 px` / `390 px` / `768 px` / `1440 px`):**
  - `src/components/AppShell.tsx`: barra fixa `.mobile-nav` limitada a **5 atalhos** (`Início`, `Integrantes`, `Financeiro`, `Inadimplência`, `Menu` com `aria-expanded` e `aria-controls="sidebar"`), preservando todas as 15/16 rotas no drawer `.sidebar`.
  - `src/styles.css` e componentes (`MasterBilling.tsx`, `DailyCashFlow.tsx`, `DelinquencyReport.tsx`, `Workspace.tsx`, `Cadastros.tsx`, `DreConfig.tsx`, `Configuracoes.tsx`, `CashFlowMovementDetail.tsx`, `Chamados.tsx`, `MasterOperations.tsx`, `MasterPlatformConfig.tsx`): recolhimento da barra lateral em `@media (max-width: 960px)` (eliminando aperto no tablet `768 px`), trilhas `minmax(0, 1fr)` / `minmax(min(100%, ...), 1fr)`, truncamento do cabeçalho `.topbar`, colapso de `.metric-grid` em `<= 640 px`, controles de filtro adaptáveis (`min-width: 0`) e encapsulamento obrigatório de tabelas em `.finance-table` / `.table-wrap` / `overflow-x-auto max-w-full min-w-0` — **sem** `overflow-x: hidden` global em `html, body`.
- **Análise P1 — Data/Timezone (`UTC` vs `BRT`):** Documentada em `docs/V35_DATE_TIMEZONE_DECISION.md`. O servidor DEV opera em `UTC`, causando antecipação de `current_date` entre `21:00` e `23:59` BRT (`2026-11-13` às `21:11 BRT` → `2026-11-14`). Nenhuma migration SQL foi aplicada silenciosamente; frontend preserva dependência estrita da data do servidor (sem fallback ao relógio do navegador). Recomendação técnica: **Opção B** (`private.tenant_current_date(p_organization_id)` via `organization_settings.timezone`) vs **Opção C** (`'America/Sao_Paulo'` fixo), sujeita à aprovação de ADR.
- **Roteiro HTTP Negativo / RBAC / AAL2 Preparado:** `dev-gate/tests/negative-http-authorization.mjs` (`npm run test:negative-auth --prefix dev-gate`) cobre isolamento bidirecional Loja A ↔ Loja B, usuário sem `finance.read`, Master AAL1 bloqueado, Master AAL2 autorizado e rejeição de escrita em sessão de suporte `read_only`, preparado sem secrets ou execução remota.

## V35 Inadimplência Global e Paridade Operacional (13/11/2026)

Migration `20261113123000_v35_tenant_delinquency_buckets.sql` (posteriormente aplicada em DEV em `13/11/2026` sob versão `20261113230430`) define `read_tenant_delinquency_bucket_summary` (4 faixas canônicas determinísticas + `current_date` + validação de `v_member_financial_position.integrity_ok`) e `read_tenant_delinquency_filtered` (`SECURITY DEFINER` com `search_path=''`, `private.require_permission(p_organization_id,'finance.read')`, `EXECUTE` revogado de `PUBLIC`/`anon` e concedido somente a `authenticated`, e isolamento por `organization_id`). `DelinquencyReport.tsx`/`delinquency-report.ts` tratam `42883`/`PGRST202` sem fallback client-side ilegal, mantêm `loadDelinquencyPage` compatível com `delinquency-export.ts` e suportam exportação CSV/XLSX/PDF. `Members.tsx` passa a consultar `public.v_member_communication_status` sob RLS; `Workspace.tsx`, `Finance.tsx` e `Relatorios.tsx` conectam modos do dashboard, atalhos e aba de inadimplência.

## V35 M04.03-C — trilha de chamados preparada localmente

Base GitHub main 97f67281c9e55ac6d58271386c65f1dd690703f1, com a mesma árvore da cópia local antes das alterações. M04.03-B integrada pelo PR #48. O port local reaproveita a interface do AI Studio, limita campos em ambas as consultas e exige eventos de cliente na leitura da Loja. Gate local PostgreSQL 17.5 em memória PASS com a migration proposta, políticas versionadas e dados sintéticos. Master/SUPPORT AAL2, isolamento Loja A/B, negativos AAL1 e anônimo, projeção, ordem e escrita interna verificados. Gateway/JWT real e restauração permanecem pendentes. ADR 0047 registra o contrato. O runbook M05 descreve restauração em base descartável com dados sintéticos e aguarda evidência de execução. Sem integração ou publicação da M04.03-C.

## V35 M01.02 — RPCs de reconciliação no DEV (09/11/2026)

No projeto `szqkdekwhzxsoxorgvaz`, migration `v35_onboarding_invite_reconciliation` registrada na versão `20261109190747` ativou 3 RPCs de consulta/expiração/observação, restritas à verificação Master+AAL2 no servidor, além de EXECUTE restrito a authenticated. A expiração marca `failed/invite_outcome_unknown` sem zerar tentativas ou liberar destinatário. Observações não acionam retry/Auth. SQL rollback DEV PASS para autorização, expiração e idempotência; nenhuma mudança de estado persistente fora da implantação. JWT HTTP real e entrega não homologados. Ver ADR-0044, cursor e handoff.

## M01.02 — extensão proposta de reconciliação (09/11/2026)

Migration proposta `20261109220000_v35_onboarding_invite_reconciliation.sql` adiciona RPCs Master/AAL2 read-only para monitoramento de convites, expiração controlada por row-lock/skip-locked (sem reenvio e preservando attempts/reserva), e observação auditável por idempotency key. A inspeção de `auth.users` devolve apenas um booleano e não prova entrega; nenhum retry é autorizado. Nenhuma migration/deploy M01.02 aplicada em DEV ou PROD. Ver ADR-0044.

## V35 M01.01 — implantação DEV (09/11/2026)

Consumer server-side `onboarding-invite` implantado exclusivamente no Supabase DEV szqkdekwhzxsoxorgvaz (ACTIVE v1; `verify_jwt=true`), derivado do PR #26 integrado em `b32692dc1b1bd94713c23d0760ff4965001a8ee0`. A migration `v35_onboarding_invite_consumer` foi aplicada e registrada em `20261109184607`; contrato RPC: autenticação/autorização do Master AAL2 pela função `authorize_onboarding_invite_dispatch` (EXECUTE authenticated) e claim/finalização sob service_role. Comportamento Auth real/JWT/entrega **não** homologado; apenas a existência do deploy e os grants foram confirmados. Nenhuma produção/secret afetado nem convite enviado. M01.02 cobre reconciliação; M01.04 é o gate funcional com destinatário autorizado.

## Auditoria Master ativada somente DEV — 01/11/2026

Ativação especificamente autorizada pelo proprietário. Migration master_audit_read_model aplicada somente ao DEV szqkdekwhzxsoxorgvaz, versão real 20261102000933; arquivo alinhado sem alterar SQL aplicado. MASTER_AUDIT_READ_MODEL_SQL_PASS em transação ROLLBACK: resultado autorizado e ordenado, sem metadata, faixa inválida negada, AAL1/não-staff/anon negados, SELECT direto negado. Read-back: 5 eventos antes/depois, RLS true, SELECT authenticated false, anon EXECUTE false, authenticated EXECUTE true sujeito ao helper MASTER+AAL2, search_path vazio. São claims SQL simuladas, não HTTP/MFA real. CI412 PASS para implementação; atualização de registro/versão será checada no PR. Produção e secrets preservados.

## Auditoria Master preparada — 01/11/2026

Modelo proposto list_master_audit_events: RPC read-only em SECURITY DEFINER com private.require_platform_staff(MASTER), search_path vazio, EXECUTE somente authenticated; retorna 7 colunas sem metadata. Filtros UTC/ação/Loja e cursor bigint textual. Tabela/RLS/grants existentes preservados. Código e migration preparados, NÃO aplicados. ADR-0042.

## Continuidade V35 — exportações locais — 01/11/2026

Relatorios gera XLSX local via write-excel-file 4.1.1 (carregamento sob demanda) e documento isolado para impressão/PDF. Exporta somente dados consultados sob os controles existentes; invalida gerações após troca de contexto. ADR-0041. Não cria backend de exportação integral.

## Estado de publicação DEV verificado — 01/11/2026

Cloudflare Workers Builds conectado à main, Worker real `corsys-tronco-digital-dev` igual ao Wrangler. Revisão `bf4a4597` publicada na versão `6af131a5` Ready/100%. Breadcrumb traduzido exibe `corsys-digital-trunk-dev`; não usar esse texto como evidência de renomeação. Configuração e secrets preservados. Detalhes e incremento de atenção operacional no Master: `SESSION_HANDOFF.md`. Nenhuma mudança de arquitetura/deploy foi necessária.

## Tenant RBAC — Perfis e Permissões DEV (01/11/2026)

A migração `20261101181945_tenant_rbac_management.sql` (registro Supabase `tenant_rbac_management`) foi aplicada ao projeto DEV `szqkdekwhzxsoxorgvaz`. Publica `assign_tenant_user_role` e `revoke_tenant_user_role` em `SECURITY DEFINER` com `private.require_permission(organization_id,'users.manage')`, validação estrita de tenant/vínculo, chave idempotente, log `audit_logs` e serialização `organizations FOR UPDATE`. Alterações do perfil ADMIN exigem que o próprio ator também seja ADMIN da Loja; o último ADMIN não pode ser revogado. `user_profiles_select_org` permite leitura de perfis vinculados à Loja gerenciada, com RLS. Grants EXECUTE apenas authenticated e autorização checada no servidor. QA SQL rollback e read-back DEV PASS; HTTP com sessões reais e concorrência ainda pendentes. PR #11 em draft, produção sem alterações. ADR-0040.

## Cobrança SaaS Master — Emissão manual de faturas (29/10/2026)

Migração incremental `20261029030000_v35_master_manual_invoice.sql` (ordenada após `20261029021140_v35_master_readonly_support_sessions`) preparada com RPCs `preview_saas_manual_invoice` e `issue_saas_manual_invoice`. Operações restritas a operadores `MASTER` com MFA `aal2` (`private.require_platform_staff('MASTER')`). Preço unitário e total derivados estritamente do contrato ativo em `saas_subscription_price_terms`, sem fallback para catálogo de planos ou versões de plano; exige termo unívoco cobrindo todo o mês de competência sem sobreposições ou lacunas (`55000`); proíbe qualquer envio de preços arbitrários pelo cliente e rejeita assinaturas em `trialing` (`55000`). Valida normalização da competência ao primeiro dia do mês (`extract(day from competence) = 1`), prestação de serviço mensal e vencimento >= competência. Verificação atômica de faturas ativas preexistentes bloqueia duplicidade de faturamento para o mesmo período. Idempotência server-side com hash de payload (incluindo descrição normalizada) via `private.idempotency_begin`/`complete`, serialização transacional com lock da Loja (`for update`), numeração sequencial por `saas_invoice_seq` com prefixo da plataforma e registro de auditoria em `saas_master_audit_logs`. Interface `MasterBilling` integrada com consulta prévia detalhada (somente leitura), invalidação imediata de prévia na alteração de parâmetros, descarte de respostas assíncronas concorrentes, bloqueio visual diante de faturas já emitidas, preservação de chave de idempotência em erros de rede incertos e atualização reativa da listagem. Script dry-run `supabase/tests/test_master_manual_invoice_rollback.sql` com rollback transacional completo e conformidade de schemas/FKs. Banco DEV e produção NÃO alterados. ADR-0039.

## Monitoramento de exceções e ErrorBoundary (App.tsx) — 29/10/2026

Serviço `src/lib/error-monitor.ts` e componente `ErrorBoundary` em `src/App.tsx`. Captura falhas de renderização da árvore de componentes React com component stack e categoria `render_error`, renderizando tela de contingência resiliente sem expor stack traces ou dados sensíveis (Clean UI). Captura eventos e erros do ciclo de vida de autenticação (`session_authenticated`, `session_anonymous`, `auth_error`, `auth_retry_requested`) e falhas de inicialização de configuração (`config_error`). Higienização fail-closed via `sanitizeContext` com mascaramento automático de credenciais, senhas, tokens, JWTs e chaves. Sem dependências externas ou telemetria intrusiva.

## Sessões temporárias Master somente leitura (P1) — 28/10/2026


Migração incremental 20261029000000_v35_master_readonly_support_sessions.sql preparada: RPCs `start_master_support_session`, `get_active_master_support_session` e `end_master_support_session`. Exigem operador MASTER com garantia MFA AAL2 (`private.require_platform_staff('MASTER')`), vinculação rígida a `auth.uid()` e à Loja (`organization_id`), motivo obrigatório (5..500 caracteres) e escopo estritamente `read_only`. Validade determinística no servidor de 15 minutos (`clock_timestamp() + interval '15 minutes'`), replay sem duplicação ou renovação de sessão expirada, bloqueio de sessão ativa concorrente para o mesmo operador/Loja e encerramento idempotente auditado em `saas_master_audit_logs`. Integração em `MasterOperations.tsx` (aba Suporte) com seleção de Loja, contador regressivo, encerramento sob demanda e bloqueio fail-closed em caso de erro da RPC. Script dry-run `supabase/tests/test_master_support_sessions_rollback.sql` com rollback transacional completo. P0 de suporte homologado em DEV; P1 preparado no código/testes locais, SQL remoto NÃO aplicado. ADR-0038.

## Ferramenta de homologação suporte DEV — 28/10/2026

Build opcional VITE_SUPPORT_QA_ENABLED=true inclui support-qa.html com alvos DEV/atores/fixtures fixos; SDK conserva credenciais no navegador e exibe somente status HTTP/SQLSTATE/IDs de teste. Nenhuma autorização adicional; RPCs/RLS seguem fronteira confiável. Sessão real Master AAL2 validada. Relatório docs/V35_P0_SUPPORT_20261028.md.

## Entrada com MFA existente — 28/10/2026

ConnectedApp valida identidade e MfaGate verifica assurance antes do Workspace. TOTP existente usa challengeAndVerify e requer confirmação aal2. Sem enrollment, novo backend ou migration; RPCs mantêm autorização Master/AAL2. Recuperação de senha preservada. ADR-0037.

## Continuidade e mútuas — 21/10/2026

Finance→Mútuas por faixa usa RPCs66 e leitura RLS de mutual_batches/assignments/balances. Distribuição por número ou atribuição explícita de toda a faixa; alterar faixa invalida distribuição/prévia. Prévia verifica tenant, soma em centavos, vínculos e natureza/código reais, exige GERAR. Envio incerto conserva comando/chave; rejeição definitiva desbloqueia. Histórico paginado20, detalhes conferem cada cobrança. Sem pagamento ou alteração de classificação. Natureza neutra/repasse ainda depende de evolução contábil específica.

Auth preserva Workspace apenas na revalidação da mesma identidade validada; inert durante getUser/escopo, sem pular verificação ou manter acesso inválido. Lojas/Master são relidos sem desmontar seleção ainda autorizada. ADR-0035. Backend mútuas reutiliza lote/vínculos/charges com atribuições explícitas, classe contábil existente e fingerprint/idempotência, migration66 DEV, SQL A/B PASS; UI/HTTP pendentes. ADR-0036.

## Ágapes — 21/10/2026

Prévia/comando usam events/event_participants e charges(source_kind=event), categoria/classificação publicada, participantes ativos do tenant, locks compatíveis, fingerprint e idempotência. Gratuidade não cria dívida; cobranças canceladas conservam vínculos. UI consulta histórico e situação de participantes. Migration65 DEV, ADR-0034, SQL A/B rollback PASS; HTTP/UI reais pendentes.

## Revisão e histórico — 21/10/2026

Migration64 DEV conserva KEY SHARE de FKs com NO KEY UPDATE do integrante e ordena locks de cobranças como FIFO. SQL A/B PASS; probe paralelo do conector inconclusivo. ApprovalHistory consulta snapshots/decisões existentes por tenant, com paginação e validação de atores únicos; nenhuma escrita ou nova permissão. Multiaprovação com dois atores SQL rollback PASS; homologação browser não equivale a esse teste. Negociação HTTP/UI A/B aprovada. Ver docs/V35_EXECUTION_20261021.md.

## Negociação de débitos — 19/10/2026

Prévia/comando reutilizam tabelas de acordos existentes, cobranças replacement e ajustes imutáveis; somente saldo aberto é transferido, preservando pagamentos e caixa. Exigem charges.create+charges.adjust, locks, fingerprint e idempotência. Categoria/plano conservados; até24 parcelas com centavos exatos e datas ancoradas. UI com confirmação e recuperação de envio incerto, histórico e parcelas. ADR-0033; migrations62/63 DEV; SQL A/B rollback PASS. Homologação HTTP/UI real pendente.

## Recorrência institucional anual — 19/10/2026

Quatro RPCs anuais aditivas usam as tabelas institucionais existentes; funções mensais preservadas. O mês da primeira versão de preço fixa o aniversário, incluído no fingerprint, sem deslocamento por reajuste. Interface escolhe RPC por frequência e valida o mês anual. Mesmos controles de autorização, período, idempotência, aprovação e caixa. ADR-0032; migration61 DEV. SQL A/B rollback PASS, homologação real pendente. Evidências em docs/V35_EXECUTION_20261019_CONTINUED.md.

## Reajuste institucional futuro — 19/10/2026

RPC schedule_institutional_recurring_price versiona preços existentes com settings.manage, idempotência, locks e PT409. Bloqueia vigência com obrigações emitidas, sem reescrever fatos. UI exige prévia/REAJUSTAR e conserva chave em transporte incerto. ADR-0031; migration60 DEV. Evidências/limites em docs/V35_EXECUTION_20261019.md.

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

## Recorrência institucional mensal — 2026-10-16

InstitutionalMonthly reutiliza regras/versionamento institucionais existentes.
Migration56 adiciona quatro RPCs de cadastro, situação, prévia e geração.
Settings.manage controla cadastro/situação; institutional.manage controla emissão,
com identidade/assinatura aptas. Prévia determinística inclui fingerprint e data
ajustada ao último dia do mês. Geração trava organização/período/regra, confere
fingerprint e chave única regra/competência, cria obrigação e aprovação quando
exigida, sem movimentar caixa. Cancelamento não permite reemissão do mesmo mês.
Sem novas tabelas ou ampliação de grants/RLS. ADR-0029; somente DEV.

# CURRENT ARCHITECTURE

## Estorno institucional — 2026-10-15

InstitutionalOperations abre InstitutionalReversals, que consulta fatos/reversões
existentes sob RLS e chama reverse_tenant_institutional_movement. Comando exige
institutional.manage, identidade ativa e assinatura apta; transação/idempotência,
período travado, obrigações em ordem antes do fato, eventos append-only e auditoria.
Recusa conciliação ativa e alocação em obrigação cancelada. Guard adicional impede
conciliar fato institucional estornado, serializado pelo lock do fato. Migration55,
ADR-0028. Sem novas tabelas/grants de tabela/RLS; UI assinada em homologação.

## Homologação assinada opcional — 2026-10-14

Entrada Vite dev-qa.html incluída somente com VITE_DEV_QA_ENABLED=true e projeto
DEV exato; build normal permanece somente aplicação. Reutiliza cliente/auth SDK
existentes para gates HTTP sob sessão real, sem extração de credenciais, novos
grants ou migration. Fixtures QA isoladas autorizadas por proprietário; não muda
planos publicados das Lojas originais. Ver docs/V35_SIGNED_BROWSER_QA.md.

## Conciliação bancária DEV — 2026-10-14

BankReconciliation → parser local UTF-8 OFX/CSV → stage_tenant_bank_statement →
validate_tenant_bank_statement → match_tenant_bank_statement / reverse_tenant_bank_match.
Migration #54 reutiliza tabelas/RLS e triggers históricos; quatro comandos exigem
reconciliation.manage e usam replay/auditoria existentes. Ordem de lock: import,
linha, fato. Limite de transferência é separado por conta bancária. Nenhuma nova
tabela ou escrita de ledger. Consultas incompletas recusadas; arquivo bruto não
é enviado. ADR-0027 e relatório descrevem formatos, limites e evidências.

## Ciclo de orçamento por Loja — 2026-10-14

`BudgetManagement` → create_tenant_budget_draft / read_tenant_budget_detail /
set_tenant_budget_line / publish_tenant_budget (migration #53). Escrita exige
budgets.manage, leitura finance.read, server-side. Cada comando de edição/publicação
serializa pela linha budget_cycles e compara fingerprint do snapshot revisado;
replay usa idempotency_begin/complete e audit_logs existentes. Publicação revalida
fontes sob SHARE e aproveita triggers de imutabilidade histórica. Não adiciona
escrita direta, RLS, tabela ou cálculo de realizado. Orçamento × realizado continua
nas views existentes. Detalhes e recuperação em ADR-0006 e V35_BUDGET_LIFECYCLE.md.

## Consulta orçamentária — 2026-10-14

`BudgetReport` mantém views `security_invoker` e escopo Loja/ciclo/competência.
`budget-report.ts` recusa duplicatas, moeda não BRL e diferenças de centavos antes
dos totais. Percentual/barra representam somente itens consultados; ultrapassagem
de 100% é explícita e base zero não produz percentual. Nenhuma escrita orçamentária,
auth, grant ou RLS alterados. Wrangler fixado em 4.151.0 para corrigir dependência
transitiva de desenvolvimento. Evidências em `docs/V35_VERTICAL_DELIVERIES.md`.

## Busca autorizada do diretório Master — DEV 2026-10-10

`MasterConsole` envia filtros opcionais para `loadMasterTenants` (`master-console.ts`). Sem filtros preserva `list_platform_master_tenants`; com filtros chama `search_platform_master_tenants` migração #52, RPC SECURITY DEFINER/search_path vazio e `private.require_platform_staff('MASTER')`. Banco aplica a pesquisa e paginação determinística, restringe `status` a all/active/past_due, limita consulta textual e não retorna e-mail/telefone de contato (embora possa consultá-los para localizar a Loja). O diretório permanece separado da tesouraria da Loja; selecionar um cliente nunca autoriza impersonação ou escreve dados.


## Fluxo de caixa diário por tenant — DEV 2026-10-10

`DailyCashFlow` consome RPC `read_tenant_daily_cash_flow` (#51), exposta apenas a authenticated e protegida por `private.require_permission(org,'finance.read')`. A função `SECURITY DEFINER` com `search_path=''` agrupa em uma consulta do PostgreSQL os eventos operacionais reais do livro de contas, deixando de fora transferências internas e saldos de abertura, e calcula separadamente obrigações ainda abertas por vencimento (integrantes, receitas e despesas institucionais). O retorno tem 1 a 93 dias completos; frontend valida calendário, continuidade e invariantes de somas antes de exibir. Realizado não equivale a lucro contábil nem saldo de banco, e valores a receber por vencimento não equivalem a probabilidade de arrecadação.


## CSV de inadimplência — DEV 2026-10-10

`DelinquencyReport` dispara `loadDelinquencyExport` somente após clique e leitura tenant-scoped permitida. A rotina reusa a RPC `read_tenant_delinquency`, agrega até 1.000 linhas com validação e duplicata bloqueada, revalida o tenant para impedir download tardio depois de troca de Loja ou desmontagem. Serialização `createDelinquencyCsv` em memória no browser neutraliza prefixos perigosos de células, preserva decimal BRL em formato CSV pt-BR (`;` e vírgula) e limita campos a nome, situação, vencimento, saldos e créditos. Não há endpoint privilegiado ou banco novo; não há snapshot servidor para consistência entre múltiplas páginas. O arquivo fica sob responsabilidade de quem solicitou o download.


## Transferências entre contas financeiras — DEV 2026-10-10

`AccountTransfers` em Financeiro consome `loadTreasuryAccounts`, `loadAccountTransferPage` (lista tenant-scoped paginada), e RPCs #50 `register_tenant_account_transfer_idempotent`/`reverse_tenant_account_transfer_idempotent`. A autorização de escrita é `private.require_permission(organization_id,'institutional.manage')` + tenant habilitado. A operação grava dois lados simétricos via `financial_account_transfers` no ledger `v_financial_account_movements`, com reversões em `financial_account_transfer_reversals`; **não** grava receitas/despesas ou edita movimentos históricos. Saldo é derivado do banco e não de soma de páginas; controles de saldo, conta, competência, data, arredondamento e tenant estão no servidor. Bloqueio ordenado das duas contas serializa transferências entre contas, mas outros fluxos financeiros que não compartilham o lock e simultaneidade independente ainda precisam de teste/hardening antes de PROD.


## Master promoção com versão sucessora — DEV 2026-10-10

`MasterPromotions` seleciona série nova ou `latest_promotion_id` de uma série já publicada. A sucessão por `create_master_promotion_successor_idempotent` (migração #49) exige MASTER/MFA, valor/validade futura, serializa criação por `promotion_series_id`, bloqueia origem anterior obsoleta e preserva versão publicada. O rascunho sucessor não muda benefício/contrato já vigente. A publicação posterior pela RPC idempotente delega a `publish_saas_promotion_version` para encerrar a vigência antiga na fronteira correta, sem recalcular faturas.


## Parametrização de aprovação de despesas (DEV 2026-10-10)

`ApprovalPolicies` consulta `expense_approval_policies` exclusivamente por `organization_id` sob RLS `finance.read`. Escrita por RPCs #48 exige `approvals.manage` no PostgreSQL, chave idempotente e trilha em `audit_logs`. Política nova é draft, publication separada por confirmação `PUBLICAR`; ranges de políticas publicadas não podem se sobrepor (constraint no banco). `PayableApprovals` continua responsável pelos votos imutáveis de despesas e não é substituído pela parametrização. A configuração não reabre decisões passadas nem recalcula ledger.


## Master SaaS — publicação de ofertas (DEV 2026-10-10)

A plataforma usa `MasterPromotions` dentro de `MasterCommercialCatalog`, separado do ledger da Loja. Backend #47: RPCs `create_master_promotion_draft_idempotent`/`publish_master_promotion_draft_idempotent` exigem Master com MFA/AAL2, validam campos e status, bloqueiam repetição de key com hash diferente em `private.master_idempotency_keys`, delegam ao fluxo de versões `saas_promotions` preexistente e registram auditoria de plataforma. Publicação não resgata promoções nem altera invoices/subscriptions. Janelas de datas ISO convertidas a timestamptz; elegibilidade efetiva permanece regra do backend V35.


## Idempotência estrita dos novos rascunhos Master — DEV 2026-10-10

`MasterOnboarding` utiliza `create_master_onboarding_draft_idempotent(key,payload)` (migration #46) em vez da RPC legada diretamente. O wrapper exige MASTER/AAL2, valida campos no servidor, serializa `key` em transação, retorna ID salvo quando payload é exatamente igual e falha `22023` se key for reaproveitada com parâmetros divergentes ou draft saiu de estado editável. Ao chamar `save_saas_onboarding_draft` somente quando key é nova, evita evento de etapa duplicado em retries. A RPC legada permanece para compatibilidade e exige revisão de consumidores antes de release.


## Onboarding e panorama Cliente 360° Master — DEV 2026-10-10

`MasterConsole` inclui `MasterOnboarding` e `MasterClient360`, renderizados somente após a validação de `read_platform_master_overview`. O banco reforça limite MASTER/AAL2 independentemente de UI: `save_saas_onboarding_draft` e `provision_saas_onboarding_database` existentes; `read_master_client_360` novo (SQL #45) exige `private.require_platform_staff('MASTER')` e lê apenas agregados comerciais/faturamento SaaS/suporte do cliente indicado. Onboarding é duas ações separadas: salvar draft não provoca efeitos externos; provisionar exige draft completo, confirmação explícita e cria organização, assinatura e job de convite, **não envia nem confirma entrega do convite por si**. Evitar interpretação de fila de job como e-mail enviado; etapa assíncrona/consentimento ainda em aberto. Report AAL2-only, anon sem EXECUTE, consulta nunca inclui finanças privadas da Loja nem autenticação como cliente.


## Suporte Master com respostas autorizadas — 2026-10-10
`MasterSupportQueue` consome `v_saas_support_ticket_metrics` como view `security_invoker=true` e `saas_support_ticket_messages` com RLS, respeitando visibilidade customer/internal. Consulta Master requer perfil de plataforma + AAL2. A escrita em chamados tenant é feita exclusivamente por `reply_master_tenant_support_idempotent` (MFA Master, ID tenant, validação, idempotência), que reutiliza `reply_saas_support_ticket` e respectivos eventos de status. Ticket interno não pode receber resposta usando endpoint tenant. A navegação/ocultação de formulário não é controle de autorização; PostgreSQL verifica todos os pedidos. O restante do catálogo Master e diretório continua somente leitura.


## Etapa 2: recorrência, fluxo financeiro e Master read-only — 2026-10-09/10

**Cobrança recorrente:** `private.monthly_charge_candidates` resolve, por competência, preço versionado e `recurring_member_terms` (padrão, isenção, valor individual). `preview_monthly_charge_generation` calcula quantidade e fingerprint/condições antes de emitir; `generate_monthly_member_charges` exige `charges.create`, idempotência, bloqueio da Loja/regra/integrantes, mapping contábil publicado, período aberto e fingerprint idêntico. Lote `charge_batches` + fatos `charges` imutáveis, chaves únicas em banco. A tela `MonthlyChargeGeneration` não gera automaticamente.

**Correções/cancelamentos e períodos:** `ManualCharges` usa `create_manual_charge` e wrapper idempotente de cancelamento, preservando eventos `charge_cancellations` e reversões originais. `FinancialPeriods` consome estado derivado de `period_events` e wrappers idempotentes de `close_financial_period`/`reopen_financial_period`. `InstitutionalOperations` consome novas RPCs wrappers para cancelar saldo em aberto e corrigir obrigação mantendo a linha original e `institutional_..._corrections`. Correção verifica um snapshot JSONB exato do effective view **após bloquear o registro base**, retornando `40001` se desatualizado.

**Consultas:** `read_tenant_financial_dashboard` calcula 6 KPIs a partir de `v_charge_balances`, `v_institutional_*_effective` e `v_financial_account_movements`; `read_tenant_delinquency` separa atrasos e créditos não alocados com paginação servidor. `TreasuryBalances` mostra saldos derivados por conta e paginação; `BudgetReport` consulta exclusivamente orçamento vs realizado de linhas realmente cadastradas, não apresenta caixa projetado como fato. Consultas comerciais Master não recalculam saldos das Lojas.

**Master:** novos RPCs exclusivamente READ requerem `private.require_platform_staff('MASTER')`, que verifica usuário de plataforma ativo e AAL2/MFA. `Workspace` mostra link `Master SaaS` somente após uma validação positiva, mas o link **não concede acesso**; todo endpoint/ view valida no servidor. `MasterConsole` e `MasterCommercialCatalog` exibem diretório, KPIs e versões/ promoções históricas; ainda não há comandos operacionais de Master, sessão de suporte ou impersonação. Sem mudanças em auth.users/roles, RLS de tabelas, produção ou cobrança de provedores.


## Aprovação de despesas — fila e decisão idempotente (2026-10-09)

O frontend `PayableApprovals` consulta `v_payable_approval_state` tenant-scoped para itens pendentes e chama exclusivamente `decide_payable_approval_idempotent`; o servidor exige `approvals.review`, chave idempotente e motivo, delegando ao comando já auditado que registra o voto imutável por usuário. A situação agregada continua calculada no banco, separada da liquidação institucional. Limite fail-closed 150, ainda sem paginação/rotina Master. Migration DEV35.


## Ciclo institucional de obrigações e liquidação — 2026-10-09

O frontend `InstitutionalOperations` opera em abas contas a pagar e contas a receber por `organizationId` autenticado. A leitura usa as views financeiras efetivas `v_institutional_payable_effective` e `v_institutional_receivable_effective`, validando integridade e isolação de tenant; nenhuma consulta parcial é somada como saldo de caixa. Registros de obrigação são criados pelas RPCs existentes `create_institutional_payable`/`create_institutional_receivable` (idempotentes, com snapshot contábil), e liquidações por `register_institutional_payable_payment`/`register_institutional_receipt` (evento financeiro separado com alocação). A UI exige aprovação prévia para despesas `approved` ou `not_required`, além da autorização final do servidor. O valor alocado neste incremento é igual ao recebido/pago, permitindo pagamento parcial por evento; excessos permanecem bloqueados. Nenhum schema/migration novo nem alteração de fatos históricos.


## Pagamentos operacionais e DRE por competência — 2026-10-09

`Finance` inclui `MemberPayments` e `DreReport`. O frontend não executa UPDATE/DELETE de fatos; chama RPCs de pagamentos/alocações (idempotentes) e `reverse_member_payment_idempotent` (migração #33), que reaproveita os eventos de estorno existentes com permissão `payments.reverse`, reenvio idempotente e razão auditada. Leitura de saldo do integrante vem de `v_charge_balances`/`v_payment_balances`, com validação `integrity_ok`, escopo Loja/integrante e limites fail-closed para não tratar consulta parcial como completa. Pagamentos de integrantes e receitas institucionais não são equivalentes.

`read_tenant_dre` (migração #34) exige `reports.read` no servidor e retorna somente fatos de resultado contábil `v_dre_entries` agrupados por conta histórica e competência, sem considerar recebimento como nova receita. A UI apresenta valores assinados, até 12 competências e bloqueia dataset acima de 1500 linhas. Não implementa ainda orçamento vs realizado, DRE completa do piloto V35 nem classificação neutra/repasse. Nenhuma alteração de integridade contábil pré-existente.


## Coordenação de publicação por Loja (2026-10-09)

Migration DEV #32 define `private.guard_tenant_accounting_change()`, SECURITY DEFINER em schema não exposto e EXECUTE revogado aos roles web. Triggers `BEFORE INSERT/UPDATE/DELETE` em `financial_categories`, `financial_accounts`, `accounting_accounts`, `financial_category_account_mappings`, `financial_account_accounting_mappings` e `accounting_plans` obtêm `SELECT FOR UPDATE` na linha `organizations` da própria Loja antes da mutação. A publicação `publish_validated_accounting_plan` usa a mesma linha e o rascunho, revalida todas as condições e dispensa os cinco bloqueios de tabela `SHARE`. A RPC `set_draft_accounting_mapping` recebe ordem determinística Loja→plano. Nenhuma nova concessão de escrita nas tabelas, RLS mantida.

Categorias ativas só são introduzidas/ativadas (ou têm domínio alterado) quando todas as vigências publicadas cujo `valid_to` alcança a competência atual têm mapeamento analítico ativo e compatível. Contas financeiras seguem regra análoga para patrimonial; novas contas nascem inativas no backend e precisam de plano sucessor quando um publicado já não admite vínculo. As funções de mutação de contas/mapeamentos rejeitam destino publicado mesmo se `accounting_plan_id` mudar. Triggers estão presentes em seis tabelas. Histórico financeiro intocado. Mudanças pós-publicação exigem planejamento de novo ciclo, incluindo a janela temporal entre planos.

**Limite da evidência:** os cinco gates SQL com claims simuladas retornaram `ROLLBACK_PASS`. Tentativa de concorrência através do executor Supabase não assegurou sessões independentes e não comprovou bloqueio por tenant. Teste DB paralelo real e JWT HTTP precisam ser executados antes de produção.


## Publicação transacional contábil — 2026-10-09

A RPC `publish_validated_accounting_plan` confere `accounting.manage` e assinatura, recupera/chaveia a solicitação idempotente, trava organização e rascunho, valida vigência informada, protege transitoriamente 5 tabelas de categorias, contas e mapeamentos com SHARE lock e executa a pré-validação completa dentro da mesma transação. Quando pronta, utiliza a função interna V35 `publish_accounting_plan`, respeitando triggers de imutabilidade e constraint EXCLUDE contra sobreposição, e audita motivo e resultado. A UI exige confirmação explícita; readiness anterior nunca substitui validação servidor. EXECUTE de `publish_accounting_plan` foi revogado para authenticated, anon e PUBLIC. Migration31 só DEV. Locks SHARE são globais aos tenants e requerem teste de concorrência/latência; novos catálogos depois da publicação exigem controle separado de sucessão.

## Pré-publicação contábil em diagnóstico, 2026-10-09

O frontend `AccountingPrepublication` consulta `public.preview_accounting_plan_publication` somente por RPC; servidor exige `accounting.manage`, escopo e assinatura. Retorna snapshot JSON de impeditivos e contagens; painel exibe avisos, mas não habilita publicação. Inclui detecção recursiva de ciclos, naturezas/hierarquias indevidas e vigências sobrepostas aos planos publicados. RPC usa `SECURITY DEFINER` com search_path vazio, grants apenas authenticated, sem novos grants em tabelas nem mudanças RLS. Um resultado `ready=true` exige rechecagem sob lock no futuro comando de publicação; preview pode ficar obsoleto imediatamente após consulta. Banco DEV migration30, nenhuma postagem financeira nem atualização em published.


## Plano contábil V35 — rascunhos e mapeamentos (2026-10-08 Brasil)

`AccountingPlans.tsx` faz SELECT tenant-scoped via `accounting-plans.ts` de planos, modelo público ativo, contas e mapeamentos; valida organização/plano também no client como defesa em profundidade. RPC `create_tenant_accounting_draft` delega ao construtor V35 `create_accounting_plan` para gerar 91 códigos e hierarquia ou duplicar/blank, com idempotency wrapper, mês futuro e `accounting.manage`. RPC `set_draft_accounting_mapping` serializa no plano draft e verifica `expected_account_id`; exige natureza contábil adequada e trilha de auditoria. O esquema antigo impõe bloqueio de mudança no published e exclusão de vigências published sobrepostas, inclusive fora da UI. Não expor `publish_accounting_plan` na UI antes da cobertura de mapeamentos, revisão de 91 códigos e testes HTTP reais. Nenhuma atualização de ledger ou das tabelas históricas.


## Identidade da Loja versionada — 2026-10-08 Brasil

`TenantIdentity.tsx` consulta `organization_settings` por Loja com SELECT/RLS e expõe edição limitada por RPC `save_tenant_identity`; `settings.manage` antes de consultas e sem escrita direta do frontend. Atualização otimista por `updated_at`, inicialização serializada por lock em `organizations`, retry idempotente. Trigger próprio `private.bump_tenant_settings_updated_at` impede revisões com timestamp repetido em uma transação sem modificar o helper global; apenas informações cadastrais, sem valor financeiro. Auditoria não copia PII/PIX. Migrations27/28 DEV; sem deploy de produção.


## Catálogos de tesouraria — 2026-10-08 Brasil

`src/components/TreasuryCatalogs.tsx` integra a área Plano de Contas, usando `src/lib/treasury-catalogs.ts` para SELECT/RLS escopado em financial_accounts, funds e payment_methods. Mutação exclusivamente por RPCs SECURITY DEFINER `create_treasury_catalog_item` e `set_treasury_catalog_status`; require_permission(settings.manage), idempotência, auditoria, lock, validação/escopo, suspensão fail-closed, grants EXECUTE só authenticated. Estado inativo preserva referências e dados existentes; não atualiza ledger, não gera movimentação nem saldo. 26 migrations no DEV; produção inalterada. Limite UI 200 por catálogo e sem paginação global. `scripts/verify_dev_treasury_catalog.sql` é teste SQL com ROLLBACK, não HTTP real.


## Categorias e regras mensais — 2026-10-08

FinancialStructure.tsx conecta a área Plano de Contas → categorias/regras mensais. financial-structure.ts consulta categorias/regras por organization_id e preços somente dos IDs dessas regras, com abort/rejeição de escopo. Novas RPCs create_tenant_financial_category, create_tenant_monthly_rule e schedule_tenant_monthly_price usam settings.manage, idempotência/audit e search_path vazio, sem escrita direta/RLS alterada. Preço sucessor bloqueia regra, compara último UUID e encerra sua vigência em competência anterior; nunca altera unit_amount anterior ou charges/payments. Ver docs/V35_STAGE_2_IMPLEMENTATION.md e ADR0008.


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


React 19 + Vite 6 + TypeScript, cliente supabase-js com chave publicável. Supabase PostgreSQL/Auth DEV. Cloudflare Worker corsys-tronco-digital-dev serve assets estáticos; não há servidor HTTP próprio ou segredo administrativo no browser. Consultas passam pela Data API/RLS; chamado usa RPC autorizada.

## Componentes

- src/auth: login, getUser, descarte de respostas antigas de identidade e logout local.
- src/lib/tenant-data.ts: organizações, até 200 integrantes, até 100 chamados, RPC create_saas_support_ticket.
- src/components/Workspace.tsx: seleção de Loja; recriação do painel por tenant.
- src/lib/finance-data.ts e components/Finance.tsx: consultas independentes a v_charge_balances, v_institutional_payable_effective e v_institutional_receivable_effective. Ordem por vencimento e ID, páginas de 25 com um registro adicional para detectar próxima página. Dados efetivos/em aberto vêm do backend; sem totais de página apresentados como saldo global. Retorno de tenant inesperado, integrity_ok inválido ou valor monetário inválido provoca erro explícito. Abort/recriação descartam resposta atrasada ao trocar tenant/tipo de consulta.
- src/styles.css: layout adaptativo; navegação móvel e tabela com scroll interno/foco por teclado. Celular real ainda não revisado.

## Fronteiras

RLS/RPCs são autorização; filtros no browser são defesa adicional. Nenhuma alteração de schema/permissão neste incremento. Nenhuma escrita financeira, Storage, billing provider, chamada IA ou e-mail integrada. Consulta vazia não demonstra total global; RLS pode restringir registros conforme o papel.

SDK persiste a sessão; getUser valida identidade. Chave sb_publishable é pública. Build exige URL HTTPS e configuração pública válidas; secrets, .env.local e .wrangler não versionados. CSP só autoriza conexão com o Supabase DEV. wrangler.dev.jsonc é exclusivo DEV.

## Validação e continuidade

CI foundation-checks: jobs static e frontend, permissions contents:read, actions por SHA, sem deploy/secrets pelo GitHub Actions. Cloudflare tem integração de build da branch DEV configurada pelo proprietário. Gate adicional scripts/check_v35_preservation.py verifica hashes/presença dos artefatos históricos; não avalia semântica SQL ou UI.

Requisitos canônicos e módulos pendentes: docs/V35_COVERAGE.md e os 29 ADRs originais. Estado/evidência de entrega: SESSION_HANDOFF.md. Produção depende de autorização posterior.

## Referência do piloto

HTML V34 operacional recebido em 2026-10-03. docs/V35_PILOT_PARITY.md reconcilia o mínimo do HTML com a V35; docs/V35_PILOT_INVENTORY.md lista todos os controles extraídos por DOM/AST. A referência em docs/pilot/ mantém código de produto e linhas originais, removendo somente tags externas de antivírus; não é servida no app. Gate verifica hashes/21 telas, sem provar runtime. Master/duas lojas/Cliente 360º devem ser homologados visualmente e por cliques; abertura local foi bloqueada no navegador desta revisão.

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


## Incremento DEV 2026-10-08 — configuração individual versionada

`recurring_member_terms` registra `effective_from`, `effective_to` inclusivo, `term_type` e `override_amount`. A nova RPC autenticada `public.transition_member_term` exige `settings.manage` e assinatura elegível, fecha uma linha aberta com lock e opcionalmente cria sucessor em única transação. Também suporta apenas encerrar o termo, retornando à regra geral. Preserva lançamentos existentes. O frontend `MemberConfiguration` chama a RPC com idempotency key e não recebe grants de escrita direta. Alteração apenas DEV, migração `20261008211155`. Segurança exercitada via SQL/claims simuladas A/B; HTTP/JWT real permanece obrigatório antes de homologar.

## V35 M01.01 — 09/11/2026

M01.01 prepara uma Edge Function manual com autorização Master/AAL2, reserva transacional em saas_jobs e chamada Auth Admin server-side. O resultado registrado é aceite do Auth. Ver ADR 0043.

## V35 M01.03 — vínculo e aceite

M01.03 preparada sobre main 625a516a (PR #30). O Auth fornece o UUID ao finalizar o despacho. A RPC de aceite exige esse UUID autenticado, e-mail confirmado, perfil de sistema da própria Loja e, quando exigido, consentimento explícito à versão publicada vigente e ao hash. Vínculo, recibo, conclusão e auditoria são atômicos. Execuções antigas sem prova de identidade permanecem sem vínculo. Três testes locais do handler passaram. Gate PostgreSQL descartável incluído no CI. Ativação DEV aguarda aprovação.

## V35 M02.02-D — Fluxo de Caixa

M02.02-D sobre main 698dd1b. read_tenant_cash_flow_detail exige finance.read e produz uma fotografia por chamada: detalhe de 25 linhas, ranking líquido das 10 categorias positivas e saldos históricos completos. Saldo inclui abertura, transferências e estornos; conciliação e DRE seguem contratos próprios. Ranking usa alocações existentes no registro do pagamento e correções anteriores àquele registro; o estorno abate a mesma composição na data efetiva. Resíduo fica sem categoria. Consultas posteriores podem observar commits novos. PostgreSQL 17 descartável no CI, sem ativação DEV.

## V35 M03.03 — rubricas com classificação demonstrável

M03.03 sobre main 19bae9c: as telas DRE, comparativo e relatórios distinguem receitas registradas, custos, despesas e resultado financeiro pela natureza histórica retornada por read_tenant_dre. O demonstrativo separa resultado antes do financeiro e resultado total; a soma por competência conserva sinais e centavos. M03.01 permanece integrada com gates DEV já registrados.

Para completar Receita Bruta, Deduções e Receita Líquida, o contador deve definir quais contas/eventos reduzem a receita e como versionar essa classificação por plano/competência, inclusive cancelamentos e correções. Natureza revenue e a classificação recorrente/avulsa não distinguem dedução de ajuste. M03.04 integral exige eventos contábeis balanceados: v_dre_entries expõe somente a perna de resultado e o ledger de tesouraria expõe movimentos de caixa. Faltam regras explícitas para contrapartidas de recebíveis, obrigações, adiantamentos e saldos iniciais, além de como registrar liquidações e reversões. Não publicar esses recortes como Diário ou Razão integral.

## V35 M04.02 — reconciliação de sessões temporárias

M04.02 reconciliada sobre main 82014d1. As três RPCs existentes exigem MASTER/AAL2 e auth.uid, ligam sessão ao operador e Loja, geram prazo de 15 minutos no servidor, serializam abertura por Loja, preservam chave/replay e auditam abertura/encerramento. O helper de leitura exige vínculo, escopo read_only e janela ativa; a sessão não cria identidade nem papel tenant. Gate SQL DEV de 29/10 com rollback preservado. A auditoria UI posterior observou eventos históricos de início/fim, sem provar o ciclo completo com JWT. Neste PR, o cliente valida escopo, Loja e prazo, bloqueia comandos até consulta válida e reutiliza a chave após perda de resposta com o mesmo payload. Contagem usa prazo monotônico de apresentação; a expiração efetiva continua no servidor. 14 testes focados e typecheck locais. Homologação pendente: JWT Master/AAL2, sessão simultânea de outro operador, negações de escrita e outra Loja, expiração e auditoria no escopo autorizado.

M04.03 começa em PR separado: loadPlatformJobs limita aos 25 mais recentes sem filtro de status/tipo/Loja nem paginação. Falhas antigas podem ficar inacessíveis pela tela Saúde/Jobs. Implementar diagnóstico consultável com filtros e paginação estável, preservando autorização e dados sanitizados; não acionar retry nesta entrega.

## V35 M04.03-A — acesso read-only a jobs, cursor por PK e data

- PR #45 / merge `e997634226c37bd607a57bfffd80c14882143687`: M04.02 integrada em código, testes CI #467 static/frontend/onboarding 3/3 PASS. RPCs de suporte MASTER/AAL2 já presentes no DEV; **ciclo JWT real não homologado**, nenhuma sessão aberta.
- Branch `feat/v35-m0403-job-history-keyset`: Saúde / Jobs passa a consultar histórico por **cursor (created_at DESC, id DESC)**, página de 25 registros com sentinela, filtros de status, tipo e Loja. A consulta reaproveita `saas_jobs` existente, faz somente SELECT explícito de campos diagnósticos; **não coleta payload sanitizado, chave idempotente ou segredos**, não executa retry nem novas mutações. Valida respostas e escopo de Loja; exibe erro sem dados antigos após falhas. Status válidos: queued/running/succeeded/failed/canceled; tipos conforme CHECK do DEV. Não usar offset como total global.
- **Observação de segurança:** read-back somente leitura em DEV revelou policy `saas_jobs_platform_select` com `private.is_platform_staff('MASTER')`, sem verificação AAL2 explícita. Registrado em [issue #46](https://github.com/MichaelDeCarvalho/Corsys.TroncoDigital/issues/46) para endurecimento server-side e teste JWT real; **não afirmar que RLS deste read-model já exige MFA**. A entrega atual não modifica RLS, migrations, Supabase DEV ou produção.
- Sem jobs em DEV na consulta de 10/11/2026; a prova de histórico antigo (>25), ordenação em datas empatadas, filtragem negativa e política AAL2 ainda depende de testes controlados após autorização de DEV. CI da branch registra checks do cliente.
- M04.03 segue EM_EXECUCAO para SLA, trilha de eventos e operação restante. Não confundir queued/succeeded/failed com envio entregue e não habilitar retry sem comando e idempotência próprios.

---

## V35 M04.03-B — autorização de leitura dos Jobs

M04.03-B sobre main fefd376. A política anterior delega a is_platform_staff, cujo código versionado já verifica AAL2; a nova política exige o claim explicitamente. SELECT autenticado passa a usar lista de colunas diagnósticas, excluindo payload, idempotency_key e correlation_id. O histórico A mantém filtros e cursor; removido o leitor antigo sem consumidores. O PR preserva as permissões de service_role e as RPCs internas de onboarding. Gate PostgreSQL descartável com claims simuladas e testes de cursor; JWT real no DEV pendente.

M04.03-C proposta: expor trilha cronológica de eventos do chamado no detalhe Master. Hoje a fila mostra tempos de primeira resposta/resolução e conversa, mas a interface não consulta saas_support_ticket_events. Reutilizar eventos existentes com escopo do chamado, autorização e campos sanitizados. Metas de SLA dependem de política explícita.

---

## M05 — Privacidade, Portabilidade, Retenção, Backup/Restore, Recuperação e Incidentes (ADR-0055)

- **Migration:** `supabase/migrations/20261126180000_v35_m05_privacy_retention_recovery.sql` (10 tabelas novas com RLS fail-closed + 19 RPCs `SECURITY DEFINER` com `set search_path = ''`).
- **Frontend Loja (`Configuracoes.tsx` — Seção 5):** `src/components/TenantPrivacyPortabilityPanel.tsx` e `src/lib/privacy-portability.ts` (Entregas A, B e C — D01 a D03).
- **Frontend Master (`MasterOperations.tsx` — Aba `Privacidade e Segurança`):** `src/components/MasterPrivacyOpsPanel.tsx` e `src/lib/master-operations-m05.ts` (Entregas D, E e F — D04 a D06).
- **Recuperação de Acesso (`src/auth/useAuth.ts`, `src/App.tsx`, `src/auth/PasswordRecovery.tsx`):** detecção fail-closed de links de recuperação expirados/reutilizados (`otp_expired` / `access_denied`) e diretriz de dupla evidência Master sem envio de credenciais/OTP.
- **Gates e Scripts de Verificação:** `scripts/check_privacy_recovery_pg.py`, `scripts/v35_m05_backup_manifest.py`, `scripts/v35_m05_single_tenant_recovery_check.sql`, `scripts/run_v35_m05_backup_restore_trial.sh` e job `m05_privacy_recovery` em `.github/workflows/foundation-checks.yml`.

---

## Consolidação M06 — Integração Transversal M02.03 + M03 + M04 + M05

- **Migrations consolidadas em ordem:**
  - `20261126000000_v35_m03_accounting_books_and_dre.sql` (M03 — Anexo III, Diário, Razão e DRE Gerencial B01–B05)
  - `20261126120000_v35_m04_master_saas_operations.sql` (M04 — Ciclo Comercial, Assentos C07, Ledger SaaS C04, Suspensão Manual C03 corrigida em `private.tenant_write_allowed` e Suporte/SLA C06)
  - `20261126180000_v35_m05_privacy_retention_recovery.sql` (M05 — Portabilidade Integral D02 com 41 datasets incluindo dependências M02/M03/M04 e distinção `binary_files_included = false`, Direitos LGPD D03, Retenção D01 de 90 dias unificada com M04, Backup/Restore Seletivo D04, Recuperação Privilegiada D05 e Incidentes D06)
- **Workflow CI consolidado (`.github/workflows/foundation-checks.yml`):** preserva integralmente todos os gates PostgreSQL 17 descartáveis (`onboarding_invite`, `cash_flow`, `commercial_concurrency`, `financial_integrity`, `platform_identity`, `accounting_books_gate`, `master_saas_m04_gate` e `m05_privacy_recovery`).
