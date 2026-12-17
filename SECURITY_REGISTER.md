## SEC-V35-MFA-ENROLL-001 — implantação DEV confirmada, aceite em aberto (17/12/2026)

Migration `20261217153533`, Edge `mfa-recovery-reset` ACTIVE v1 verify_jwt=true, 784/784 testes CI main 50052950310. ACLs críticas e RLS das novas tabelas confirmadas; dois MASTER existentes enrolled/AAL2 vinculados, nenhum fator removido, H02 integralmente preservado nos campos anteriores e inelegível como legacy_unclassified. Nenhuma nova autorização/estado tenant. A alteração esperada de updated_at ocorreu no backfill de staff. Riscos abertos: homologação Auth/JWT real (fixture segregada), CORS runtime, corrida entre revalidação e Auth Admin, sessões antigas até expiração/reconciliação, RPO/RTO real e confirmação de tráfego Cloudflare. CI npm reportou 6 avisos (1 crítico, 4 altos, 1 moderado); alcance não avaliado; triar antes do Beta/PROD, sem atualização cega de dependências. Não declarar scanner limpo ou homologação de segurança completa. Ver ADR-0058 e SESSION_HANDOFF.md.

---

## M05 — Governança de Cadastramento e Recadastramento MFA `SEC-V35-MFA-ENROLL-001` / `R2` (`ADR-0058`, 16/12/2026)

- **Base Git oficial:** `b5e87a191e8d39d6ecd32e76dd59a8ceb3abd622` (`main`). Patch incremental consolidado: `sec-v35-mfa-enroll-001.patch`.
- **Controles implementados (`MFA-01` a `MFA-08` + `R1-01` a `R1-05`):**
  - `MFA-01` / `R1-01`: `platform_staff.mfa_enrollment_status` usa default seguro `'pending_initial_enrollment'`; reconciliação de contas existentes corrigida com CTE PostgreSQL válida (`with latest_verified_totp as (select distinct on (f.user_id) ...)`) preservando os `MASTER`s atuais do DEV; trigger `BEFORE INSERT OR UPDATE` impede `INSERT`/`UPDATE` direto em `'enrolled'` ou contorno por recriação de vínculo.
  - `MFA-02` / `MFA-03`: vinculação determinística entre identidade, `mfa_authorized_factor_id` verificado em `auth.mfa_factors` (sem ler `secret`, sem DDL/DML em `auth.*`) e sessão `AAL2` ativa em `auth.sessions` aplicada em `is_platform_staff`, `has_active_support_session`, `claim_onboarding_invite`, `list_platform_support_staff` e na conclusão `complete_my_mfa_enrollment_idempotent`.
  - `MFA-04` / `R1-02` / `R1-03`: snapshot imutável `expected_old_factor_ids` capturado na autorização; `mfa-recovery-reset` valida claim (`claim_id`, `target_user_id`, `expected_old_factor_ids`), remove **exclusivamente** fatores presentes em `expected_old_factor_ids` (preservando fatores novos/fora de escopo), chama `verify_mfa_recovery_factor_reset_claim` antes de cada `deleteFactor` (abortando com `409` se revogada/expirada em voo), e `finish_mfa_recovery_factor_reset` impõe `deleted_factor_ids <@ expected_old_factor_ids` (`42501`) + 0 fatores antigos verificados + 0 sessões `AAL2` ativas. Interrupções em `in_progress` ou `failed_retryable` são recuperáveis de forma auditada por `MASTER/AAL2` via `reconcile_mfa_recovery_factor_reset_idempotent` (lease ativo de 2 min com `PT409`, leitura somente em `auth.*`).
  - `MFA-05` / `R1-04`: `tenant_privileged_mfa_states` + contenção global da identidade em `private.tenant_user_mfa_gate_satisfied` bloqueia acesso em **todas** as organizações enquanto houver `recovery_pending_reenroll`, sem alterar `user_roles`/RBAC de outras organizações; `recovery_mfa_eligibility` exige papel canônico `r.code = 'ADMIN'` e bloqueia recuperação `tenant_admin` de escopo único para identidades multi-organização ou `platform_staff` ativos (`multi_org_identity_blocked`). Usuários comuns (`tenant_member`) permanecem sem regressão.
  - `MFA-06` / `MFA-07`: `initial_provisioning` integrado na aba **Equipe e Segurança** (`MasterOperations.tsx`); limpeza de fatores `unverified` em `MfaGate.tsx` restrita à `authorization_id` ativa, com reconsulta `listFactors()` imediatamente antes de cada `unenroll()`, aborto se verificado em outro dispositivo e proibição absoluta de remover fatores `verified`.
  - `MFA-08` / `R1-05`: `saas_access_recovery_requests.operational_purpose` nasce com default `'legacy_unclassified'` (sem mutar nenhum registro histórico), imutabilidade estrita pós-INSERT (`55000`), proibição de novo INSERT como `'legacy_unclassified'` (`22023`) e atribuição server-side determinística na criação (`'production_recovery'` ou `'qa_homologation_fixture'`); heurística textual mantida apenas como defesa complementar. Todos os registros legados não classificados (incluindo `eb360b7e-13ea-4c2b-b6c0-53342723d65e`, sem UUID hardcoded) permanecem intactos e inelegíveis (`unclassified_historical_record`).
  - QR Code SVG local validado via `<img src="data:image/svg+xml;charset=utf-8,..." />` (sem API externa nem `dangerouslySetInnerHTML`); segredos TOTP/URIs/OTPs nunca são persistidos ou logados.
- **Limites residuais, declaração honesta e pendências:**
  - Conforme `ADR-0058 §3.1`, o Supabase Hosted Auth não oferece revogação server-side de sessões via Auth Admin sem o JWT do titular e o projeto proíbe DML em `auth.sessions`. A expiração simulada de `auth.sessions` no gate descartável PG17 testa apenas a lógica SQL de validação e **não** prova revogação real de sessão no Supabase Auth hospedado; em produção/DEV real, a contenção imediata ocorre na camada PostgreSQL e a transição final para `completed` é reconciliada via `reconcile_mfa_recovery_factor_reset_idempotent` após expiração/encerramento real das sessões antigas.
  - Procedimento excepcional caso 2 `MASTER`s ativos independentes estejam indisponíveis está documentado em `ADR-0058 §3.2` (contingência formal auditada fora de banda, sem bypass automático ou em cliente).
  - `check_sql.py` (`pglast`), execução live `postgres:17` (`T01–T22`), deploy da Edge Function `mfa-recovery-reset`, aplicação exclusiva em DEV e homologação Auth/JWT real permanecem `NÃO AVALIADO` localmente até PR/CI. Sem alteração em DEV/PROD.

---

## M05 — Correção Residual `SEC-V35-B4-001`: Obrigatoriedade Incondicional de Registro Primário + Correção `T13` (`ADR-0057`, 15/12/2026)

- **Base Git oficial:** `e1f587d948a71c7c254bd1441bf35b8115c219fc` (`main`). Patch incremental: `sec-v35-b4-001-residual-fix.patch`.
- **Fechamento de controle residual (`supabase/migrations/20261215120000_v35_m05_privileged_recovery_dual_approval.sql`, ainda não aplicada no DEV):**
  - Removida a verificação condicional (`if found`) do registro `primary_request` em `public.review_privileged_recovery_request_idempotent`: a existência e integridade (`decision = 'pending_dual_evidence'`, `approver_user_id = verified_by_primary <> auth.uid()`, `approver_auth_aal = 'aal2'`, evidência primária e `evidence_fingerprint`) passaram a ser **obrigatórias incondicionalmente** (`42501` se ausente, `55000` se adulterado).
  - Mesma exigência replicada em defesa em profundidade em `private.guard_saas_access_recovery_approvals`, `private.guard_saas_access_recovery_requests` e `private.is_privileged_recovery_dual_approved` (que agora exige junção íntegra tanto de `primary_request` quanto de `secondary_decision`).
- **Correção de gate PG17 (`scripts/check_privacy_recovery_pg.py`):** corrigida a asserção `T13` (`dual_approval_verified::text` retorna `false` em PostgreSQL, não `f`) que falhou no CI Run `49616534613` / Job `152799911439`, e adicionado teste negativo `T15` para solicitação legada `pending_dual_evidence` sem `primary_request` em `saas_access_recovery_approvals`.
- **Estado:** execução live em `postgres:17` (`m05_privacy_recovery`), `check_sql.py` (`pglast`), aplicação DEV e homologação com duas sessões `MASTER/AAL2` reais seguem `NÃO AVALIADO` localmente até execução do CI/PR.

---

## M05 — Security Hotfix `SEC-V35-B4-001`: Dupla Aprovação Independente na Recuperação Privilegiada (`ADR-0057`, 15/12/2026)

- **Defeito mitigado (em patch, pendente de CI e aplicação DEV):** `register_privileged_recovery_decision_idempotent` anteriormente aceitava `approved_awaiting_owner_mfa` e `p_verified_by_secondary` em chamada única do 1º operador sem comprovação autenticada do 2º `MASTER/AAL2`.
- **Controles implementados (`supabase/migrations/20261215120000_v35_m05_privileged_recovery_dual_approval.sql`):**
  - Bloqueio fail-closed na RPC e em trigger `BEFORE INSERT` contra aprovação unilateral, UUID arbitrário ou evidência secundária na Etapa 1 (`22023`).
  - Nova RPC `review_privileged_recovery_request_idempotent` + livro-razão imutável `public.saas_access_recovery_approvals` exigindo 2º `MASTER` ativo distinto em `AAL2` (`auth.uid()` server-side), autorização sempre antes da idempotência (`42501`), lock `FOR UPDATE` contra corridas (`PT409`), vínculo criptográfico SHA-256 à solicitação e evidências (`22023`), imutabilidade pós-validação (`55000`), preservação de `requires_owner_mfa_reenroll = true` e bloqueio de senhas/OTPs/tokens.
  - Registros legados preservados sem autorização automática (`dual_approval_verified = false`, `legacy_unverified_approval = true`, bloqueados contra alteração retroativa).
- **Riscos residuais e pendências:**
  - `review_privileged_recovery_request_idempotent` é `SECURITY DEFINER` executável por `authenticated` (padrão intencional de contrato RPC, mitigado por `search_path = ''`, revogação de `anon`/`public` e `require_platform_staff('MASTER')`).
  - `scripts/check_sql.py` (`pglast`), execução live em `postgres:17` (`scripts/check_privacy_recovery_pg.py`, cenários `T01–T14`), aplicação exclusiva em DEV e homologação com duas sessões `MASTER/AAL2` reais seguem `NÃO AVALIADO` até integração via PR/CI. Sem acesso DEV/PROD.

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

Risco residual: RPC pública SECURITY DEFINER executável por authenticated (Supabase advisor WARN `authenticated_security_definer_function_executable`; https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable). A exposição é intencional para o contrato RPC; search_path vazio, anon bloqueado, guardas controlador/titular, escopo A/B e testes negativos PG17 PASS. Não declarar remediação global nem remover grant legítimo. Aceite real de identidade, persistência, replay e isolamento ainda pendente. Causa da falha anterior não reproduzida. Não alterar PROD.

---

## M01.04 — andamento vigente (25/11/2026)

Fixture não contratual preparada no DEV e Loja fictícia provisionada com Master/MFA real. Convite ainda queued; nenhum envio. Lacuna da ação de envio corrigida em OnboardingInviteSender, com CORS restrito e bloqueio de repetição incerta; evidências, manifesto/expiração da fixture e gates de CI/deploy/envio em SESSION_HANDOFF.md. M01 segue EM_EXECUCAO. Sem migrations adicionais, mudanças em clientes existentes ou PROD. ADR-0052 registra o recorte.

---

## Verificação vigente — 25/11/2026

Editor Master: CI PostgreSQL PLATFORM_IDENTITY_PG_PASS e aplicação DEV verificadas, sem UPDATE direto authenticated/EXECUTE anon, CAS/lock e auditoria mínima. M01.03 aplicada sem dados: identidade ligada ao convite, termos versionados e ACLs conferidos. Jornada runtime NOT EVALUATED; Edge v1 deve aguardar configuração segura antes de atualização. Não houve limpeza nem operação PROD. Sigilo amplo aprovado nas minutas, sem publicação jurídica presumida. Evidências e riscos completos em SESSION_HANDOFF.md.

---

## Editor Master da identidade da prestadora — 25/11/2026

Implementação da ressalva A04/E03: formulário de identidade em MasterPlatformConfig e RPC save_platform_identity, somente MASTER/AAL2, allowlist de dez campos, nulos para opcionais, lock/CAS de updated_at, audit de nomes de campos sem valores pessoais, sem editar política comercial/termos/contratos. Resposta incerta exige atualização/reconciliação antes de novo envio. CNPJ numérico e alfanumérico aceitos em formato (sem afirmar consulta/validação cadastral oficial). Fonte de formato: Receita Federal, https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/acoes-e-programas/programas-e-atividades/cnpj-alfanumerico .

Migration nova 20261125210000_v35_platform_identity_master_edit.sql preparada; ainda NÃO APLICADA no DEV neste registro. Teste PostgreSQL descartável real incluído no CI (DDL rollback, negativas, allowlist, CAS, atomicidade e auditoria). TypeScript PASS; PlatformIdentityEditor/MasterPlatformConfig 18/18 PASS locais. PostgreSQL/CI do novo incremento a conferir; não são substituídos por mock. Nenhum dado de identidade existente atualizado. Rollback de UI: retirar o editor; função aditiva pode permanecer sem uso até forward-fix, sem apagar audit.

PR #68 integrado em 4031452307e771d526e9082dc2a67c59282ff486 após 3/3 PASS; aprovação com ressalvas persistida em docs/V35_CLOSURE_APPROVAL.md e ADR-0050. DRE gerencial entregue na revisão anterior; cadastro real permanece ao final. Próximo gate: CI PostgreSQL e aplicação aditiva exclusivamente DEV após preflight/read-back. PROD/limpeza continuam fora da operação corrente.

## Aprovação consolidada com ressalvas — 25/11/2026

Fonte vinculante: [V35_CLOSURE_APPROVAL.md](docs/V35_CLOSURE_APPROVAL.md). Pacote AC-V35-20261125-v1 aprovado pelo proprietário, com DRE **gerencial** (oficial pelo contador), sigilo de todo conteúdo, cadastro real da prestadora ao final em editor Master/MFA, início comercial sem fatos de homologação e conta QA isolada no DEV. Dados reais ainda ausentes não bloqueiam desenvolvimento. Diário/Razão não foram excluídos pela ressalva sobre DRE; mantêm gates próprios. Autonomia DEV aprovada; implantação PROD depende do gate final. Nenhuma limpeza/reset agora.

Lote 01: PR #67 integrado em f9e1f56cb4ecc78ba454acfff5dbe7e28c561d96 após CI 581ba2f 3/3 PASS. PR #50 fechado como SUPERSEDIDO: fixture e lockfile já idênticos à main, runner endurecido e teste presentes; sem merge do diff antigo. Preservadas evidências e estados das macros, inclusive M06.02 CONCLUIDO.

Neste incremento, identificação gerencial em navegação, telas, configurações e títulos/escopo de exportações; retirada alegação de validade fiscal pela publicação de plano. Cálculos/RPCs/segurança inalterados. TypeScript PASS; 38/38 testes focados em cinco arquivos PASS localmente. Editor de identidade ainda é lacuna a executar, não declarado pronto. Registro de aprovação inclui as minutas com sigilo reforçado; uso jurídico real continua condicionado aos gates existentes.

## SEC-M0602-03 — Fechamento M06.02: Gate de Concorrência `C01–C05` PASS em CI, Homologação DEV e Risco Residual de Deadlock (25/11/2026)

- **Evidência de execução confirmada (`534eb6b4b7ea0860288e3dfe6d6f6ec93a1c0239`, CI `45529859036` 3/3 PASS, Workers Builds DEV Build `3ca9d183-730d-4f76-868c-faca67a5054b` / Version `0f6747d8-2461-4d54-bef5-6f94725590d9` SUCCESS):**
  - Gate `Commercial concurrency PostgreSQL gate` (`scripts/check_commercial_concurrency_pg.py`) aprovado em instância descartável `postgres:17` (`commercial_concurrency_gate`): bootstrap + rollback `ADR-0049` PASS, negativas `MASTER/AAL2` PASS, cenários **`C01–C05` PASS** e verificação de integridade relacional e de auditoria (`saas_plan_version_entitlements`, `saas_plan_versions`, `saas_master_audit_logs`) **PASS**.
  - Homologação operacional autenticada **MASTER/AAL2** no Supabase DEV (`szqkdekwhzxsoxorgvaz`, Cloudflare DEV `46499507`): **PASS**, com eventos comerciais **39, 40 e 42** e exclusões controladas **43 e 44** gravados em `saas_master_audit_logs`, catálogo restaurado sem resíduos observados e paginação SQL em duas páginas **PASS** (paginação visual além da 1ª página: **`NOT EVALUATED`**).
- **Risco residual explícito — **NÃO ELIMINADO** (Deadlock `40P01` por ordenação inversa de locks em `C05`):**
  - `update_saas_plan_version_draft` adquire lock em `saas_plan_versions -> saas_plans` (em planos ainda sem versão publicada), enquanto `delete_saas_plan_if_unused` adquire lock em `saas_plans -> saas_plan_versions`.
  - Embora `C01–C05` serialize corretamente sem corrupção, órfãos nem bypass (`23503`/`55000`), a inversão estrutural preexistente permanece **não eliminada** (RPCs não alteradas); caso duas transações concorrentes intercalem exatamente entre o 1º e o 2º lock, o PostgreSQL aplica detecção determinística e falha fechada com rollback `40P01` sem violação de integridade.

---

## SEC-M0602-02 — Gate Automatizado de Concorrência Comercial em PostgreSQL Descartável (24/11/2026 — preparado para CI)

- **Escopo:** `scripts/check_commercial_concurrency_pg.py` e `.github/workflows/foundation-checks.yml` (job `onboarding`, banco descartável `commercial_concurrency_gate` em `postgres:17`, base `b59721e71e7201e8270b3f01ae42b15fd88606ad`). Nenhuma operação contra DEV (`szqkdekwhzxsoxorgvaz`) ou PROD e nenhuma alteração nas RPCs de produção nem nas 66 migrations baseline.
- **Proteções verificáveis no script (reconstruindo DDL/triggers/funções reais do repositório, inclusive ADR-0049):**
  1. **Trava fail-closed contra alvos não descartáveis:** recusa execução caso host/DSN/banco referencie ambiente remoto (`supabase.co`, `szqkdekwhzxsoxorgvaz`, `pooler`) ou nome sem sufixo `_gate`/`_test`/`_trial`.
  2. **Observação real de contenção multi-sessão:** duas conexões independentes (`psql`) com `lock_timeout`/`statement_timeout` controlados, barreira por `pg_advisory_lock` após a RPC da Sessão 1 e verificação obrigatória em `pg_stat_activity` (`wait_event_type = 'Lock'`) + `pg_locks` (`NOT granted`) + `pg_blocking_pids`, falhando se a contenção não ocorrer.
  3. **Matriz `C01–C05`:** edição simultânea de rascunho + `55P03` por timeout (`C01`), edição vs publicação + rejeição `23503` pós-publicação (`C02`), criação simultânea de sucessoras + segurança após rollback (`C03`), edição vs `set_saas_plan_active` sem lost update (`C04`), edição/publicação vs `delete_saas_plan_if_unused` sem órfãos e sem bypass (`55000`) (`C05`), além de verificação explícita contra `40P01` e trilha em `saas_master_audit_logs`.
- **Nota estrutural preservada em `C05`:** `update_saas_plan_version_draft` bloqueia `saas_plan_versions -> saas_plans` (em planos ainda sem versão publicada) e `delete_saas_plan_if_unused` bloqueia `saas_plans -> saas_plan_versions`; embora a contenção sequenciada sob lock completo serialize sem órfãos nem bypass (`23503`/`55000`), a inversão estrutural preexistente permanece documentada como risco teórico estreito de `40P01` (com rollback seguro pelo PostgreSQL) caso duas sessões intercalem exatamente entre o 1º e o 2º lock.
- **Status de evidência:** compilação Python e extração SQL validadas localmente; execução em PostgreSQL real permanece **`NOT EVALUATED`** localmente (ausência de `psql`/`docker`), pendente do workflow `.github/workflows/foundation-checks.yml` no GitHub Actions.

---

## SEC-M0602-01 — Evidência pós-ativação DEV da ADR-0049 (`20261125002909`, 24/11/2026)

- **Escopo ativado no DEV (`szqkdekwhzxsoxorgvaz`):** arquivo Git `supabase/migrations/20261124220000_v35_commercial_draft_audit_logs.sql` (base `765a8a661f7375a22183f17c35036a297f4c1e79`) aplicado exclusivamente no Supabase DEV sob versão **`20261125002909_v35_commercial_draft_audit_logs`**. PROD não alterado.
- **Evidências de segurança confirmadas no PostgreSQL DEV:**
  - Três RPCs presentes e atualizadas (`update_saas_plan_version_draft`, `create_saas_plan_successor_draft`, `update_saas_promotion_draft`), preservando `SECURITY DEFINER`, `search_path = ''`, `anon` sem `EXECUTE` e controle obrigatório `MASTER + AAL2`.
  - Suíte transacional `test_commercial_draft_audit_rollback.sql` aprovada no DEV com **`COMMERCIAL_DRAFT_AUDIT_ROLLBACK_PASS`**, sem alteração persistente em registros comerciais nem na contagem de `saas_master_audit_logs` após `ROLLBACK`.
- **Limites residuais preservados:** concorrência simultânea real entre duas sessões permanece **`NOT EVALUATED`**, e a homologação operacional autenticada no navegador DEV (`Work`) permanece pendente.

---

## SEC-M0602-01 — Auditoria transacional, ordem de locks e proteção de entitlements no Ciclo de Vida Comercial (24/11/2026 — preparado)

- **Escopo:** `supabase/migrations/20261124220000_v35_commercial_draft_audit_logs.sql`, `supabase/tests/test_commercial_draft_audit_rollback.sql` e `docs/adr/0049-commercial-draft-audit-logs.md`.
- **Achados endereçados antes de qualquer deploy no DEV:**
  1. **Compatibilidade de locks (`F1`):** evitada a inversão proposta inicialmente em `update_saas_plan_version_draft` (`saas_plans -> saas_plan_versions`), preservando o lock em `saas_plan_versions ... FOR UPDATE` antes da atualização condicional de `saas_plans`, mantendo a mesma ordenação de `publish_saas_plan_version`.
  2. **Prevenção de limpeza silenciosa de entitlements (`F2`):** removido `coalesce(p_entitlements, '{}'::jsonb)` em `update_saas_plan_version_draft` e `create_saas_plan_successor_draft`; entradas `NULL`, não-objeto JSONB ou `> 16000` bytes falham com `SQLSTATE 22023` antes de qualquer lock ou chamada a `private.replace_plan_version_entitlements`, preservando `'{}'::jsonb` apenas quando explícito.
  3. **Autorização, privilégios e metadados mínimos (`F3`/`F4`):** mantidos `SECURITY DEFINER`, `set search_path = ''`, `private.require_platform_staff('MASTER')` (AAL2 obrigatório), `REVOKE ALL` para `public`/`anon` e `GRANT EXECUTE` apenas para `authenticated`; registros em `public.saas_master_audit_logs` (`saas_plan_version.draft_updated`, `saas_plan_version.successor_draft`, `saas_promotion.draft_updated`) contêm apenas identificadores operacionais sem PII, secrets ou JSONB completo de entitlements.
- **Limites residuais (`NÃO AVALIADO` nesta etapa):** execução real em instância PostgreSQL da suíte `ROLLBACK` e teste de contenção paralela entre duas conexões simultâneas permanecem pendentes de ambiente PostgreSQL/DEV controlado; nenhuma alteração remota aplicada.

---

## SEC-M0502-01 — runner de restauração: secrets em logs e seleção insegura do destino (12/11/2026)

- **Escopo:** `scripts/run_v35_m05_backup_restore_trial.sh` e `.gitignore`, identificados na revisão do PR #50 (código `b14a8c7`).
- **Severidade:** ALTA antes de uso com credenciais/dados reais; mitigado antes de qualquer execução externa.
- **Evidência do achado:** runner original realizava `log "Origem  : $SOURCE_CONN"` e `log "Destino : $RESTORE_CONN"` (podendo expor senhas); gravava dumps e logs no diretório do repositório sem exclusões completas no `.gitignore`; não impedia coincidência de origem/destino nem comprovava que a base de destino estava limpa e vazia.
- **Mitigações implementadas:**
  1. *Proteção de credenciais:* função `sanitize_conn` ofusca senhas tanto em DSNs estilo URL (`postgres[ql]://user:***@host...`) quanto em strings chave-valor (`password=***`). Logs e mensagens de erro exibem exclusivamente conexões higienizadas.
  2. *Proteção e isolamento de artefatos:* política restritiva com `umask 077` e criação de diretório seguro com `chmod 700` (`/tmp/corsys_v35_m05_trial_*` ou `.tmp/`), dumps e logs gravados com permissão estrita `0600`; artefatos preservados para auditoria (sem deleção automática); `.gitignore` atualizado para ignorar `.tmp/`, `*.dump`, `*.dump.*`, `source_checks.log`, `restore_checks.log`, `checks_diff.log` e `dump_toc.txt`.
  3. *Proteção fail-closed contra restauração indevida:*
     - Bloqueio imediato caso a string de conexão de destino contenha termos proibidos de produção ou instâncias gerenciadas (`prod`, `production`, `live`, `szqkdekwhzxsoxorgvaz`, `supabase.co`).
     - Exigência de nome com identificador descartável (`trial`, `restore`, `fixture`, `test`, `temp`) ou confirmação explícita via variável `CONFIRM_DISPOSABLE_TARGET=true`.
     - Consulta e comparação da identidade de conexão de origem e destino (`inet_server_addr`, `inet_server_port`, `current_database`), bloqueando a execução caso origem e destino coincidam.
     - Inspeção de objetos de usuário (`pg_class`) na base de destino antes de qualquer modificação, abortando com erro crítico caso o destino contenha objetos preexistentes (`count > 0`).
- **Verificação:** suíte automatizada `scripts/test_v35_m05_runner_hardening.sh` com 9 asserções cobrindo higienização de senhas, rejeição de destinos de produção, rejeição de destinos não confirmados, rejeição de origem/destino idênticos, rejeição de destino não vazio e permissões restritas do diretório de saída: **9 PASS / 0 FAIL**.
- **Status:** MITIGADO_E_VERIFICADO_EM_TESTES. Libera o fechamento seguro da M05.02 mediante autorização formal de merge do PR #50.

---

## V35 M04.03-C — trilha de chamados preparada localmente

Base GitHub main 97f67281c9e55ac6d58271386c65f1dd690703f1, com a mesma árvore da cópia local antes das alterações. M04.03-B integrada pelo PR #48. O port local reaproveita a interface do AI Studio, limita campos em ambas as consultas e exige eventos de cliente na leitura da Loja. Gate local PostgreSQL 17.5 em memória PASS com a migration proposta, políticas versionadas e dados sintéticos. Master/SUPPORT AAL2, isolamento Loja A/B, negativos AAL1 e anônimo, projeção, ordem e escrita interna verificados. Gateway/JWT real e restauração permanecem pendentes. ADR 0047 registra o contrato. O runbook M05 descreve restauração em base descartável com dados sintéticos e aguarda evidência de execução. Sem integração ou publicação da M04.03-C.

**Advisory Supabase (09/11/2026):** o lint `authenticated_security_definer_function_executable` sinaliza as três RPCs de M01.02 porque são `SECURITY DEFINER` em `public` com EXECUTE para `authenticated` — exposição **intencional para operação Master** e não autorização ampla. O controle interno `private.require_platform_staff('MASTER')` com AAL2 foi exercitado no PostgreSQL DEV com negações AAL1/não-Master, mas um gate HTTP/JWT real permanece pendente. Não eliminar indiscriminadamente os grants sem revisar o contrato da interface. Referência: https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable

## M01.02 — segurança verificada em DEV (09/11/2026)

- Supabase DEV `szqkdekwhzxsoxorgvaz`, migration `20261109190747`. `anon` sem EXECUTE nas 3 RPCs; `authenticated` somente com validação interna `private.require_platform_staff('MASTER')` e AAL2. Todas SECURITY DEFINER com `search_path` vazio verificado.
- Negativas reais no PostgreSQL com **claims SQL simuladas**: AAL1 Master e AAL2 não-Master barrados nas 3 RPCs. Positivo Master+AAL2, transação/rollback com reservas fictícias, expiração conservadora e observação idempotente/auditoria higienizada PASS. Nenhum fixture persistido no DEV.
- Limites: não houve JWT HTTP real, Auth Admin, acesso do usuário convidado, entrega de e-mail, reenvio ou atualização de produção. Existência de conta Auth não confirma que houve entrega; nunca liberar retry com base exclusiva nisso. ADR-0044.

## M01.02 — falha externa ambígua (09/11/2026)

Risco: `inviteUserByEmail` pode ter concluído externamente antes de timeout; `auth.users` presente/ausente é evidência insuficiente para um retry. Mitigação proposta (ADR-0044): claims stale em quarentena, preserve `attempts>0`, sem liberar email/requeue; consulta Master+AAL2 limitada e sem PII; observações imutáveis idempotentes; lock de linha em expiração e no registro. Pendência: revisão do SQL, testes de integração, homologação JWT real no DEV e reconciliação verificável com provedor; nenhuma ativação ou convite autorizado por esta branch.

## V35 M01.01 — ativação técnica e limites (09/11/2026)

Supabase DEV szqkdekwhzxsoxorgvaz: read-back da migration `20261109184607` confirmou RPC de autorização disponível apenas a authenticated e sujeita a Master/AAL2; claim/finalização sem EXECUTE para anon/authenticated, com EXECUTE a service_role. Edge Function `onboarding-invite` implantada ACTIVE v1 com `verify_jwt=true`; uso de Auth Admin permanece somente server-side. Execução real de JWT/MFA/Auth **não avaliada**; deploy não comprova autorização dinâmica, entrega de e-mail nem associação segura. Nenhuma invocação de convite ou mudança de produção realizada. Se o resultado de envio for incerto, o job fica reservado; M01.02 exige procedimento seguro de reconciliação.

## Auditoria Master ativada somente DEV — 01/11/2026

Ativação especificamente autorizada pelo proprietário. Migration master_audit_read_model aplicada somente ao DEV szqkdekwhzxsoxorgvaz, versão real 20261102000933; arquivo alinhado sem alterar SQL aplicado. MASTER_AUDIT_READ_MODEL_SQL_PASS em transação ROLLBACK: resultado autorizado e ordenado, sem metadata, faixa inválida negada, AAL1/não-staff/anon negados, SELECT direto negado. Read-back: 5 eventos antes/depois, RLS true, SELECT authenticated false, anon EXECUTE false, authenticated EXECUTE true sujeito ao helper MASTER+AAL2, search_path vazio. São claims SQL simuladas, não HTTP/MFA real. CI412 PASS para implementação; atualização de registro/versão será checada no PR. Produção e secrets preservados.

## Auditoria Master preparada — 01/11/2026

Nova leitura administrativa é uma ampliação intencional do acesso do MASTER a eventos cross-tenant; exige aprovação de ativação. Sem acesso SUPPORT/BILLING/tenant/anon, metadados omitidos e sem SELECT direto. Testes clientes PASS; controles SQL/HTTP reais ainda NÃO AVALIADOS. Não aplicar migration até aprovação. Docker local sem daemon; ver ADR-0042.

## Ferramentas corrigidas — 01/11/2026

Avisos Vite/Vitest/Wrangler e transitivas corrigidos com versões 6.4.5/5.0.5/4.156.1. npm audit: zero vulnerabilidades conhecidas na consulta executada. Isso não substitui auditoria de aplicação. CI deve validar composição final com exportações.

## Continuidade V35 — exportações locais — 01/11/2026

Exportações locais: células textuais explícitas sem fórmulas; PDF via textContent e popup sem opener. Falhas de integridade bloqueiam exportação; troca de contexto descarta XLSX pendente. Arquivos não contêm credenciais. npm audit encontrou 6 avisos em ferramentas existentes, sem aviso para write-excel-file/fflate; correção em lote separado. ADR-0041.

## Sessões temporárias Master somente leitura (P1 preparado) — 28/10/2026

Controles de segurança preparados no lote P1:
- Autorização determinística: `private.require_platform_staff('MASTER')` exige sessão ativa de plataforma com role `MASTER` e garantia MFA compulsória `aal2` (`private.has_aal2()`). Tenants, operadores sem staff, e credenciais `aal1` são sumariamente rejeitados (42501/28000).
- Boundary de isolamento: Sessão vinculada a `auth.uid()` e à Loja (`organization_id`). Escopo estritamente `read_only` (restrição de tabela `scope = 'read_only'`). Nenhuma impersonação ou token client-side emitido; nenhuma permissão de mutação financeira concedida.
- Validade determinística: 15 minutos calculados pelo relógio do servidor (`clock_timestamp() + interval '15 minutes'`). Replay idempotente não prorroga expiração nem duplica registros. Nega abertura de sessão concorrente para a mesma Loja e operador (55000).
- Encerramento e auditoria: Encerramento idempotente restrito ao operador proprietário (nega encerramento por outro operador, 42501). Eventos `support_session.start` e `support_session.end` gravados de forma imutável em `saas_master_audit_logs`.
- Fail-closed no cliente: `MasterOperations.tsx` e `master-support-sessions.ts` validam entradas e exibem erros reais do servidor, bloqueando ações em caso de ausência ou falha na RPC.
- Status: Verificado por testes unitários e script dry-run de rollback transacional (`supabase/tests/test_master_support_sessions_rollback.sql`). SQL remoto NÃO aplicado; homologação DEV pendente. ADR-0038.

## Segregação B real / P0 suporte — 28/10/2026

Sessão B autenticada: leituras de chamado/mensagens A retornaram zero; RPCs de resposta/criação A negadas 42501 e ticket estrangeiro em org B negado23503. Read-back confirmou nenhuma escrita/chave B indevida. Somente escopo P0 de suporte; não representa auditoria geral nem garantia absoluta. Timeout forçado não testado. Histórico de fixtures fechado e preservado. Relatório docs/V35_P0_SUPPORT_20261028.md.

## Homologação Master real — 28/10/2026

MFA AAL2, UI e replay/concorrência HTTP/22023 PASS somente DEV. A/B e timeout forçado NÃO TESTADOS. Exclusão da fixture bloqueada por histórico imutável: sem bypass, encerramento normal confirmado. QA page opt-in restrita ao DEV e atores fixos, sem exportação de tokens. Evidência docs/V35_P0_SUPPORT_20261028.md.

## MFA na entrada — 28/10/2026

Lacuna de apresentação identificada: senha criava aal1 sem challenge disponível, mantendo Master negado corretamente. MfaGate solicita fator TOTP existente e falha fechado em erro; não altera grants/MFA/RLS. Código não é logado nem persistido pela UI. 30 testes focados PASS; validação real e homologação de suporte NÃO TESTADAS. ADR-0037.

## Controles da anuidade e gates HTTP — 19/10/2026

HTTP real A/B ampliado: 10/13 RPCs legadas e reajuste novo PASS; nenhuma generalização para Master/AAL2 ou corrida de alocação do estorno. Anual DEV exige settings.manage/institutional.manage e assinatura apta; sem RLS/tabelas novas, anon revogado. SQL28 negativas rollback PASS; real anual pendente. Quatro avisos de definer autenticado refletem o desenho existente com controle interno; demais avisos anteriores preservados. Evidências em docs/V35_EXECUTION_20261019_CONTINUED.md.

## Incremento Work — 19/10/2026

Reajuste institucional: autorização servidor/settings.manage, versão otimista/PT409, idempotência e bloqueio de obrigações emitidas. Gate SQL A/B36rejeições PASS rollback. HTTP legado apenas identidade/catálogo2/13 PASS; não generalizar. Advisors sinalizam RPCs definer autenticadas e senha vazada desabilitada; sem correção ampla nesta rodada. Detalhes, links e limites em docs/V35_EXECUTION_20261019.md.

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

## Atualização de evidências — 2026-10-16

UI mensal B concluída e limpeza SQL PASS (saldo10, obrigações canceladas/integrity_ok, regras inativas). UI A e concorrência HTTP mensal pendentes. CI295 bloqueada por billing GitHub antes de iniciar jobs; checks locais PASS.

## Recorrência mensal institucional — 2026-10-16

Verificado: autorização server-side, idempotência, isolamento por organização,
prévia obsoleta negada, período fechado negado, geração duplicada negada inclusive
após cancelamento, ajuste de vencimento e pedido de aprovação exigido pela política.
Gate SQL A/B (claims simuladas): 4 positivos/56 negativos, rollback integral.
292 testes/tipos/build PASS. UI e concorrência HTTP desta recorrência ainda não
homologadas. Estorno institucional anterior: HTTP real A/B e limpeza concluídos.
Advisor DEV: 3 INFO RLS sem política, 91 WARN execução authenticated de definer
(4 novas RPCs intencionalmente protegidas por permissão), 1 WARN proteção de senha
vazada preexistente. Não equivalem a zero riscos; nenhuma configuração Auth alterada.

# SECURITY REGISTER

## Estorno institucional e acesso restaurado — 2026-10-15

Acesso administrativo DEV restaurado com seleção explícita da conexão correta.
Migration55 mantém autorização determinística institutional.manage e gate SaaS,
search_path vazio, PUBLIC/anon sem EXECUTE; trigger privado não executável por
usuários. Reversão transacional e append-only. Período/obrigação/fato travados;
nova alocação em obrigação não travada gera40001. Conciliação ativa exige undo;
guard de insert recusa movimento institucional já estornado. Caso cancelado
com alocação é recusado até existir modelo de ajuste aprovado.
Gate rollback A/B:4 positivos e44 negativos PASS (permissão, suspensão, escopo,
ID, data, período, cancelamento, banco, chave divergente, duplicidade). Não é
prova de concorrência real ou segurança integral. UI com17 testes novos PASS.
Advisor antes/depois: WARN authenticated_security_definer_function_executable
86→87 (novo comando público intencional, autorização testada); demais achados
inalterados:3 INFO rls_enabled_no_policy e1 WARN leaked password protection.
Referências: https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable
 e https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection
Sem alterar configurações Auth ou ampliar acesso às tabelas. Homologação UI pendente.

## Integridade da leitura institucional — 2026-10-15

Loader institucional aceitava IDs duplicados, divergência de um centavo entre
valor/alocado/aberto, cancelamento com saldo aberto e status de aprovação fora do
contrato da view. Quatro regressões de componente reproduziram o problema antes
do ajuste. Agora bloqueia formulários nesses casos; cálculo em centavos inteiros
e IDs únicos. Recebíveis e cancelamento parcial consistente também testados.
252 testes/tipos/build PASS. Defesa do consumidor de dados; não é vulnerabilidade
de autorização demonstrada e não substitui RLS/validação dos comandos no servidor.
Nenhuma migration/grant/RPC alterada. Jornada QA A preserva fatos com estornos/
cancelamentos; read-back SQL administrativo atual indisponível por permissão da
integração. Não confundir resultados da UI com auditoria administrativa executada.

## Regressão financeira de estados — 2026-10-15

Matriz SQL de 60 negações esperadas A/B: VIEWER e assinatura suspensa bloqueiam
12 comandos por identidade; cinco comandos de integrante bloqueados em competência
fechada e fechamento futuro recusado; leitura preservada e recuperação positiva.
Claims simuladas/rollback, sem prova HTTP nova. Nenhum grant/RLS/migration alterado.
Correção UI de prévia mensal pendente não altera autorização nem envio de comandos.
Preflight de Lojas financeiras isoladas rollback PASS; COMMIT rejeitado pelo
auto-review por autorização anterior cobrir somente QA INTERFACE. Não persistir
ou contornar sem aprovação específica. Relatório em V35_STAGE_2_IMPLEMENTATION.md.

## Ferramenta QA DEV — 2026-10-14

Execução B com sessão assinada real: orçamento próprio positivo; scope e IDs
estrangeiros recusados; conta estrangeira em transferência 23503 e organização
estrangeira 42501. Replay concorrente de transferência e conciliação retornou
mesmo UUID; disputa entre chaves teve um vencedor/23514; saldo e vínculos restaurados.
SELECT vazio de tabela que já é vazia no tenant remoto não constitui prova isolada
de RLS. Direção A→B executada em 2026-10-15: leitura própria positiva, escopo/IDs
estrangeiros negados e cinco SELECTs estrangeiros ocultos PASS. Replay e disputa
de transferências A também PASS, com estornos/10/0/DRE preservados. Read-back
conjunto confirmou zero transferências sem estorno e zero valor conciliado ativo.
Não declarar matriz inteira de papéis nem testes de carga aprovados.
Hostname QA aceita apenas Worker DEV exato ou prefixo de versão hexadecimal de oito
caracteres desse mesmo Worker. CI #281 success. Nenhuma nova migration/grant/RLS.

Entrada opcional de build restrita ao projeto/hostname DEV e identidades de teste;
SDK auth padrão, sem extração/log de JWT, senha ou armazenamento. Não adiciona
privilégios nem política/RPC; autorização continua no servidor. Rotinas operam em
fixtures isoladas autorizadas e preservam originais. Cleanup registra estornos;
falha de rede permanece falha, nunca PASS. Ausência da página no build padrão deve
ser conferida. Defeito de confirmação UUID em transferências corrigido com testes
que falharam antes do ajuste. Detalhes em docs/V35_SIGNED_BROWSER_QA.md.

## Conciliação DEV — 2026-10-14

Quatro RPCs definer intencionais, search_path vazio, require_permission antes de
consulta, PUBLIC/anon sem EXECUTE. Sem grants de escrita/RLS novos. Ownership,
limites monetários, validação explícita e serialização dos vínculos server-side.
OFX sem DTD/entidades e CSV com parsing estrito; arquivo bruto não persistido.
Hash informado pelo cliente é deduplicador, não assinatura/autenticidade bancária.
SQL A/B rollback PASS, incluindo VIEWER nas quatro RPCs e suspensão. HTTP anon
quatro PASS. Sessão B real em duas abas: um vínculo aceito, outro recusado, único
ativo conferido e desfeito. Não prova intervalos de locks ou stress concorrente.
HTTP JWT cruzado A/B e replay simultâneo com mesma chave ainda não avaliados;
proprietário optou por seguir com sessões do navegador, sem credenciais locais.
Advisors mantêm as categorias funções definer autenticadas, RLS backend sem policy e
proteção contra senha vazada. Não há scanner limpo. Referências de remediação:
[definer](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable),
[RLS](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy),
[senhas](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection).
Escopo/evidências/limites em docs/V35_BANK_RECONCILIATION.md; nenhuma garantia global.

## Orçamento draft/publicação DEV — 2026-10-14

Quatro novas RPCs definer intencionais com search_path vazio e require_permission
antes de consulta: três budgets.manage e leitura finance.read. Helper privado sem
EXECUTE de cliente; anon sem execução pública. Sem alteração de RLS/grants de tabela.
Idempotência estrita, lock/revisão otimista, validação monetária e de escopo,
publicação revalida fontes e preserva triggers históricos. SQL A/B com ROLLBACK e
224 testes frontend PASS no escopo documentado em V35_BUDGET_LIFECYCLE.md.

Advisors: 82 definer autenticadas, três backend RLS sem policy e aviso preexistente
de senha vazada. Referências de remediação: https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable ,
https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy ,
https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection .
Não reduzir autorização para silenciar scanner. Concurrency HTTP, matriz completa
por papel, QA desktop/mobile e segurança global ainda não aprovados. Recuperação:
UI anterior/revogar EXECUTE de escrita, preservando dados; forward-fix aditivo.

## Retomada — 2026-10-14

- Dependências (E2): audit inicial 3 high em Wrangler → Miniflare → sharp,
  GHSA-wq5f-xc86-pv6w. Atualização fixa Wrangler 4.151.0 removeu os avisos no audit.
  Não foi demonstrada exploração no aplicativo; ferramenta de desenvolvimento.
- Integridade de orçamento (E3, testes): bloqueadas duplicatas, moeda não BRL e
  inconsistência de centavo; nenhuma mudança de banco/permite escrita. Regressões
  frontend e SQL A/B com ROLLBACK positivas/negativas aprovadas no escopo declarado.
- RLS/views/grants: catálogo existente executado sem exceção; não equivale a
  autorização integral por HTTP/JWT. Novos fluxos A/B/MFA/concorrência em navegador
  e paridade desktop/mobile ainda não homologados nesta retomada.
- Rollback do incremento: reverter arquivos de UI/loader e ferramenta ao commit
  anterior, avaliando reintrodução do advisory; sem rollback de banco ou ledger.
- Ver `docs/V35_VERTICAL_DELIVERIES.md`. Nenhuma garantia de segurança absoluta,
  merge, produção ou novo provedor/custo autorizado por este registro.

## Incremento 29 — filtros privados de clientes SaaS (2026-10-10)

A pesquisa do diretório Master pode consultar dados comerciais e contatos de clientes, exigindo `private.require_platform_staff('MASTER')` (AAL2) na RPC `search_platform_master_tenants` antes das junções. Serviço usa search_path vazio, apenas EXECUTE authenticated, caps de tamanho de filtros (100 chars), status enum e paginação (até 50 linhas). Texto literal é comparado por `position(lower(...))`, não interpolado em SQL dinâmico ou convertido em wildcard `LIKE`; evita ampliação acidental por `%`/`_`. Os contatos podem ser critérios de busca mas não são expostos no retorno; não há dados financeiros dos integrantes. SQL `DEV_MASTER_TENANT_SEARCH_ROLLBACK_PASS` verificou Master AAL2, AAL1 negado, tenant AAL2 negado, anon negado e paginação. Tokens JWT reais em HTTP e volume massivo não avaliados; sem produção.


## Incremento 28 — fluxo de caixa consolidado, integridade e tenant (2026-10-10)

RPC DEV `read_tenant_daily_cash_flow(uuid,date,date)` usa SECURITY DEFINER/search_path vazio, EXECUTE somente authenticated, gate `finance.read` antes de consulta e validação de integridade financeira de todas as obrigações abertas. O SQL não devolve mais de 93 dias e agrega o livro sem paginação. Exclui transferências internas (entrada/saída simétrica) e abertura patrimonial dos valores operacionais, impedindo falso faturamento/fluxo e dupla contagem. Recebíveis por vencimento são estado atual, não reconstrução contábil histórica. Teste `DEV_DAILY_CASH_FLOW_ROLLBACK_PASS` com claims simuladas A/B negou IDOR, limite excedido e EXECUTE anon, reconciliou recebimentos de setembro e cobranças de integrantes com as views. Não avalia JWT HTTP reais, RLS independente ao longo de sessões, mobile/desktop ou volume 93 dias com dados massivos. Nenhum deploy produção.


## Incremento 27 — relatório CSV privado: LGPD e prevenção de CSV injection (2026-10-10)

O relatório de inadimplência contém nome e situação financeira por integrante (dado pessoal). Exportação ocorre somente após clique, por `read_tenant_delinquency` com `finance.read` no PostgreSQL; nenhuma chave service_role ou rota pública. O CSV não inclui CPF, e-mail, telefone ou credenciais. `createDelinquencyCsv` sanitiza controle/quebra de linha e prefixos Excel/LibreOffice `=`, `+`, `-`, `@` mesmo após normalização de compatibilidade Unicode, escapa aspas/delimitadores e inclui BOM UTF-8. Requisição completa limita 1.000 membros, verifica duplicidade e cancela após mudança de Loja, erro ou dados inconsistentes. Não gera arquivo parcial nem registra export no banco.

Riscos pendentes: arquivos gerados passam a existir fora da plataforma e devem ser protegidos pelo operador conforme política LGPD; exportação paginada não garante snapshot temporal transacional consistente se lançamentos mudarem durante múltiplas chamadas. Download real em navegadores, permissão HTTP/JWT assinada e geração formal PDF/XLSX não foram avaliados. Antes de release, considerar relatórios com snapshot de servidor, autorização/datalog de export quando justificável, canal seguro e trilha de acesso.


## Incremento 26 — contas de caixa/bancos e transferências (2026-10-10)

Transferências de saldo são execução sensível. Migration #50 cria duas RPCs SECURITY DEFINER (`search_path=''` e EXECUTE só authenticated) que validam `institutional.manage`, org tenant, contas financeiras ativas (estorno pode referenciar conta que posteriormente ficou inativa), saldo do livro até a data do lançamento, competência não fechada, moeda centesimal e motivo. A função usa `private.idempotency_begin/complete`, locks de contas por ID, eventos append-only e audit logs imutáveis. O livro `v_financial_account_movements` já representa quatro eventos (transfer_out/in, reversal_in/out) e preserva saldo global.

Evidência executada: `DEV_TRANSFER_GUARDS_ROLLBACK_PASS` rejeita auto-transferência, conta de outro tenant e estorno não existente; `anon` sem EXECUTE. **Não foi possível homologar cenário positivo** porque DEV A/B só têm uma conta ativa por Loja e tentativa de provisionar organização de teste em rollback foi bloqueada por segurança da ferramenta. Não contornar bloqueio e não declarar execução positivo; cross-user negative RBAC, JWT HTTP real, paralelismo interconexões e saldo de outros lançamentos concorrentes permanecem sem avaliação. Perigo residual: locking de transferências não necessariamente coordena pagamentos efetuados por comandos legados; checar saldo concorrente em homologação antes de habilitar PROD.


## Incremento 25 — sucessão controlada de ofertas (2026-10-10)

RPC DEV `create_master_promotion_successor_idempotent` é SECURITY DEFINER e restringe EXECUTE authenticated com `private.require_platform_staff('MASTER')` (AAL2) antes de leitura/escrita, hash do payload em `private.master_idempotency_keys`, advisory transaction lock por série para impedir versão concorrente de mesmo histórico, valida último publicado e datas futuras; registros published são preservados. Erro `40001` em predecessor obsoleto. Teste `DEV_MASTER_PROMOTION_SUCCESSOR_ROLLBACK_PASS` validou sucessão e fronteira de vigência dentro da transação de teste; não é substituto de teste de sessão simultânea independente ou HTTP com JWT assinado. APIs legadas do Master continuam disponíveis a usuários MASTER/AAL2: revisar/apagar acesso direto antes do release.


## Incremento 24 — proteção de políticas de aprovação por Loja (2026-10-10)

As RPCs `create_tenant_approval_policy_draft` e `publish_tenant_approval_policy_idempotent` têm `SECURITY DEFINER`, `search_path=''`, EXCECUTE apenas authenticated, `private.require_permission(org,'approvals.manage')` antes de ler/escrever. Validações exigem vigência futura sem sobreposição com política publicada, valor com duas casas e até 10 aprovadores, motivo obrigatório, key idempotente e auditoria. Constraint de exclusão GIST impede duas políticas simultaneamente publicadas na mesma Loja. Consulta sob RLS de `finance.read`, sem expor políticas de outra Loja. SQL A/B `DEV_APPROVAL_POLICY_LIFECYCLE_ROLLBACK_PASS`, ROLLBACK e anon EXECUTE negado. Testes JWT HTTP reais e sessões simultâneas não avaliados. Política `off` é funcionalidade autorizada de negócio e exige privilégio administrativo; não confiar em ocultar opção por CSS.


## Incremento 23 — ofertas SaaS MASTER (2026-10-10)

`create_master_promotion_draft_idempotent` valida descontos finitos (máximo 100% para benefício percentual), limites, datas futuras, escopo, combinação e duração. `publish_master_promotion_draft_idempotent` publica somente versão draft mediante MFA Master; ambas têm `search_path=''`, EXECUTE somente authenticated com `private.require_platform_staff('MASTER')`, controle de replay hash/payload por funcionário em tabela privada e audit trail. Teste `DEV_MASTER_PROMOTION_ROLLBACK_PASS` fez negativos Master AAL1, usuário tenant AAL2 e anon, não gerou dados permanentes. Como fluxo legado de promoções continua exposto ao papel MASTER (com AAL2), revisar consumidores antes de restringir/aposentar; HTTP JWT reais, concorrência, ativação/resgate e regras antifraude comerciais não avaliadas. PROD continua bloqueado.


## Incremento 22 — colisões de idempotência em onboarding Master (2026-10-10)

Identificado risco no `save_saas_onboarding_draft` preexistente: `INSERT ... ON CONFLICT (idempotency_key) DO UPDATE updated_at` não comparava payload original e emitia evento de etapa repetido. Remediação aditiva DEV #46: novo `create_master_onboarding_draft_idempotent(key,jsonb)` valida MASTER+AAL2, normaliza inputs, protege replay com `pg_advisory_xact_lock`, consulta a linha com `FOR UPDATE`, compara campos comerciais relevantes, rejeita colisão de payload por `22023`, devolve ID sem gravar segundo evento em replay. EXECUTE somente authenticated após verificação de cargo/MFA. SQL gate `DEV_MASTER_ONBOARDING_STRICT_REPLAY_ROLLBACK_PASS` confirmou uma linha/um evento, payload divergente negado e AAL1/tenant/anon negados. **Risco residual:** a RPC legada continua com EXECUTE autorizado a Master; mapear consumidores e revogar/depreciar com transição segura antes de PROD. A verificação SQL é por claims simuladas; JWT HTTP real e concorrência de duas conexões continuam NOT EVALUATED.


## Master onboarding e Cliente360 — 2026-10-10

`MasterOnboarding` utiliza SELECT sob RLS Master/Billing somente depois do gate frontend MASTER AAL2; a segurança verdadeira dos comandos está em `private.require_platform_staff('MASTER')` nas RPCs. Form exige plano publicado, datas compatíveis, ADMIN inicial, dados válidos e confirmação humana distinta para provisionar. O backend existente cria organização e assinatura, retorna mesma Loja se repetido pelo mesmo run e enfileira um job de convite. Teste rollback confirma exatamente uma organização, assinatura e job, mas não testa disparo/entrega de e-mail nem fluxo externo de aceite. Risco pendente: a RPC `save_saas_onboarding_draft` reutiliza `idempotency_key` para conflito mas não valida hash de payload divergente; frontend repete o payload, porém proteger reuso externo com payload diferente é melhoria de servidor requerida antes de PROD.

`read_master_client_360` (#45) é somente leitura com SECURITY DEFINER/search_path vazio, EXECUTE negado anon e concedido authenticated, permissão MASTER/AAL2 antes de seleção, agregado de tickets somente `ticket_scope='tenant'` e valida `integrity_ok` do faturamento. SQL Master AAL2 positivo, Master AAL1 e tenant AAL2 negativos e anon negado, ROLLBACK PASS. Não prova HTTP/JWT realmente assinados, MFA em navegador ou isolamento em múltiplas sessões. Sem produção.


## Incremento 20 — isolamento do suporte Master (2026-10-10)
Nova função `reply_master_tenant_support_idempotent` (SECURITY DEFINER, `search_path=''`, EXECUTE somente `authenticated`) exige `private.require_platform_staff('MASTER')` (MFA/AAL2), escopo organization + `ticket_scope='tenant'` e lock antes de delegar a `reply_saas_support_ticket`. Registra resultado pela mesma chave de idempotência após incerteza de rede, impedindo segundo evento por replay; payload diferente retorna erro. O frontend diferencia notas internas de mensagens visíveis ao cliente, sem expor comando de resposta nos chamados internos. Views/ tabelas RLS permanecem origem de autorização de leitura. Testes `DEV_MASTER_SUPPORT_RLS_ROLLBACK_PASS` e `DEV_MASTER_SUPPORT_REPLY_ROLLBACK_PASS` com claims simuladas MASTER AAL2, AAL1, tenant AAL2 e anon. JWT HTTP real, concorrência independente e fluxo de suporte temporário read_only NÃO avaliados. Nenhum segredo/API provider foi incluído.


## Incrementos 15–19 — revisão de superfícies de autorização, 2026-10-09/10

Superfícies novas SQL SECURITY DEFINER `search_path=''` e acesso EXECUTE exclusivo ao papel `authenticated` (revoke anon/public): `preview_monthly_charge_generation`/`generate_monthly_member_charges` (perm. `charges.create`), `cancel_member_charge_idempotent` (`charges.cancel`), `close_financial_period_idempotent`/`reopen_financial_period_idempotent` (perms próprias), `read_tenant_financial_dashboard`/`read_tenant_delinquency` (`finance.read`), `cancel_tenant_institutional_obligation_idempotent`/`correct_tenant_institutional_obligation_idempotent` (`institutional.manage`), `read_platform_master_overview`/`list_platform_master_tenants` (`private.require_platform_staff('MASTER')` com AAL2). `private.monthly_charge_candidates` não é executável externamente. Consultas comercial Master existentes continuam com filtro `private.has_aal2`/ `private.is_platform_staff`.

Gates SQL em duas Lojas e MASTER com `set_config('request.jwt.claims',...)` + `SET LOCAL ROLE authenticated` simulam claims, exercitam allow/deny, idempotência, ledger/reversões, histórico de preços, ledger financeiro e não alteram fatos após ROLLBACK. **Não equivalem a assinaturas JWT HTTP reais** ou a validação do fluxo MFA em navegador. Falta concorrência real multiconexão, auditoria completa de `SECURITY DEFINER`, dependências de views/security_invoker, acessos MASTER/BILLING/SUPPORT reais, identidade e onboarding, rate limiting, limites e paginação escaláveis. A função antiga cancel/correct ainda acessível a papéis autorizados e sem chave idempotente; revisar consumidores antes de bloqueios.

Mudanças são aditivas no Supabase **DEV**, sem tokens/provider/configs novos. Possível contenção: REVOKE EXECUTE das RPCs novas (sem apagar fatos financeiros) e suspender navegação frontend; fazer forward-fix versionado. Não usar migration DOWN destrutiva. Publicação PROD bloqueada.


## Aprovações com replay seguro — 2026-10-09

`decide_payable_approval_idempotent` SECURITY DEFINER/empty search_path, EXECUTE concedido apenas a authenticated, exige `approvals.review` e assinatura elegível antes de executar `private.idempotency_begin`. Valida request id, decisão e motivo, reutiliza `decide_payable_approval` (bloqueio da solicitação, auditoria e constraint de voto único por ator). RLS da view `v_payable_approval_state` e filtro de organização mantidos. SQL A/B simulando claims com transação revertida PASS; sem teste JWT HTTP real nem múltiplos aprovadores em sessões simultâneas. O RPC legado segue exposto a usuários com `approvals.review` mas rejeita voto duplicado pela constraint; consumidores anteriores precisam de revisão antes de revogar acesso. Nenhum deploy produção.


## Operações financeiras institucionais no frontend — 2026-10-09

`InstitutionalOperations` reutiliza apenas quatro RPCs de backend com `institutional.manage` e idempotência server-side, sem ampliar EXECUTE/grants/RLS de tabelas e sem armazenar chaves financeiras no navegador. A leitura de obrigações consulta views efetivas sob filtro `organization_id` e falha fechada para `integrity_ok=false`, tenant inesperado ou mais de 150 registros. O cliente oculta liquidação de obrigação pendente de aprovação, porém isso **não substitui validação do banco**. A cobrança institucional não é pagamento de integrante nem assinatura SaaS. SQL de criação, pagamento e recebimento parcial em A/B com `ROLLBACK` PASS, incluindo teste de ID estrangeiro. Faltam HTTP/JWT real, múltiplas sessões simultâneas, fluxos de aprovação/correção/cancelamento do piloto e paridade visual desktop/mobile.


## Incremento 12 — pagamentos e DRE, 2026-10-09

Duas RPC `SECURITY DEFINER` adicionais, exclusivamente `authenticated`, `search_path=''`, sem novos grants em tabelas. `reverse_member_payment_idempotent` exige `payments.reverse`, competência mensal, motivo e chave idempotente; utiliza `private.idempotency_begin/complete` e invoca a `reverse_payment` original sob a mesma transação (que também exige permissão e registra evento/auditoria). `read_tenant_dre` exige `reports.read` antes de agregar `v_dre_entries` tenant-scoped, limita 12 competências, exclui patrimonial/caixa e não expõe linhas de outra organização. Anon sem EXECUTE nas duas funções. Nenhum segredo/configuração nova no frontend.

Os gates SQL A/B simulando claims, reversão/rollback e reconciliação DRE passaram. Porém **JWT HTTP com token assinado, concorrência independente e fronteira de volume/RLS real ainda não avaliados**. `reverse_payment` original segue RPC publicamente alcançável para autenticados com permissão; sua duplicidade é bloqueada por eventos, mas seu protocolo não tem mesma chave idempotente; revisar consumidores antes de produção. Reforçar que a tela só valida números como defesa em profundidade: autorização/limites monetários precisam permanecer no PostgreSQL.


## Incremento 11 — exclusão mútua por tenant e cobertura de cadastros (2026-10-09)

Controles críticos de escrita contábil passaram a usar `organizations FOR UPDATE` por tenant nos seis triggers `private.guard_tenant_accounting_change()` em vez de `LOCK TABLE SHARE` global na publicação. Trigger em schema `private`, SECURITY DEFINER e sem EXECUTE em `PUBLIC`/`anon`/`authenticated`; mudança do `organization_id` é rejeitada. O RPC de mapeamento trava tenant antes de plano, reduzindo inversão de locks. Configurações com destino publicado são rejeitadas na inserção/mutação independentemente de RPC. Nova categoria ativa sem mapeamento analítico compatível em **todos** os planos publicados vigentes/futuros aplicáveis falha `23514`; conta financeira ativa sem mapeamento patrimonial também falha. Conta nova começa inativa e auditoria reflete `active=false`.

**Limites/riscos:** o lock da Loja agora é um ponto de serialização intencional; seu tempo de espera, requisições simultâneas, timeout, recuperação de deadlock e comportamento de assinaturas HTTP reais ainda NÃO foram testados em sessões independentes. Simulação via executor SQL retornou `same-tenant lock unexpectedly free`; sem evidência de sobreposição da janela crítica, o resultado não prova falha nem sucesso do locking. Triggers de linha não cobrem `TRUNCATE` por administrador privilegiado; DDL/credenciais privilegiadas não são o fluxo SaaS. Catálogos publicados existentes podem ser incompletos (legado DEV), o que bloqueia ativação de novos cadastros até criação de planos sucessores. Revisar fluxos antigos que esperavam conta nova ativa. Lints existentes de SECURITY DEFINER e outros seguem pendentes de análise de superfície de ataque.


## Riscos de publicação contábil — 2026-10-09

A implementação DEV usa `public.publish_validated_accounting_plan` SECURITY DEFINER exposta intencionalmente só a `authenticated`, exigindo `private.require_permission('accounting.manage')` e validação de assinatura antes da operação. `anon` e PUBLIC sem EXECUTE. O endpoint legado `publish_accounting_plan(uuid,uuid)` perdeu EXECUTE API para impedir contornar validações de hierarquia, natureza e vigência. A wrapper refaz diagnóstico sob lock e usa a constraint PostgreSQL de exclusão temporal do plano published. Idempotência evita publicação duplicada após timeouts, retorno divergente não é sucesso no frontend e eventos de auditoria incluem motivo. SQL/claims A/B rollback PASS, HTTP/JWT real e concorrência independente **não avaliados**.

**Risco operacional:** Locks `SHARE` nos catálogos/contas/mapeamentos atingem todas as Lojas, não apenas o tenant corrente. Publicação é pouco frequente, mas pode bloquear escrita de outras organizações ou provocar deadlock/timeout; testar sob múltiplas sessões antes de liberar PROD. **Risco funcional:** adicionar categoria ativa depois da publicação pode criar ausência de mapeamento no plano já imutável; faltam controles de sucessão de catálogo/competência. **Compatibilidade:** consumidores de API que chamassem `publish_accounting_plan` diretamente passam a receber permission denied. Não houve revisão de consumidores externos. Seguir fail-closed e bloquear produção.

## RPC de diagnóstico pré-publicação — 2026-10-09

`preview_accounting_plan_publication` adicionada em `public` como SECURITY DEFINER sem `search_path`, com require_permission('accounting.manage') antes de consulta; `anon` sem EXECUTE, sem concessão de escrita em tabelas. Faz apenas SELECT e não retorna dados de outras Lojas. A classificação `ready` é um snapshot orientativo, **não é uma capacidade ou autorização para publicar**: revogação de papel, novas categorias, inativação de contas ou publicação concorrente podem invalidar resultado. Publicação deve revalidar todos os predicados atomicamente sob lock, não confiar no frontend ou preview armazenado. Gate SQL A/B simulando autenticação, ausência/invalidade de vínculos, ciclos, vigências, RLS, roles, assinatura suspensa e não alteração de ledger PASS com ROLLBACK. HTTPS/JWT real e concorrência de conexões independentes não avaliados; manter linter SECURITY DEFINER como observação não resolvida.


## Incremento 8 — RPCs de plano contábil draft, 2026-10-08 Brasil

Duas RPC SECURITY DEFINER autenticadas novas em `public`, com `accounting.manage`, assinatura verificada por `private.require_permission`, `search_path` vazio, `anon` sem EXECUTE. Criação de plano restringe início a competência futura e reutiliza `create_accounting_plan` (não impede o uso do endpoint legado por quem já possua accounting.manage); idempotência e motivo auditado. Mapeamento exige tenant e draft com `FOR UPDATE`, associação FK dentro da mesma Loja/plano, tipo analítico ativo, natureza compatível, controle otimista via conta esperada e trilha de auditoria. Trigger legado torna planos publicados imutáveis. Testes SQL em duas Lojas: A/B positivos/negativos, RLS, suspensão, roles, anon, imutabilidade e invariantes financeiros PASS com ROLLBACK. Auditoria de segurança integral, JWT HTTP e concorrência simultânea permanecem não avaliados. Adicionadas duas funções definer ao inventário de risco, sem novos grants em tabelas.


## Identidade/PIX da Loja — 2026-10-08 Brasil

`save_tenant_identity` é uma RPC SECURITY DEFINER limitada a authenticated com `private.require_permission(settings.manage)`, valida tamanho/formatos, preserva propriedades não autorizadas, usa lock por organização e `expected_updated_at`. Para auditoria, não registra telefone, e-mail, PIX ou endereço. Retry com mesma chave/payload e conflito `40001`; após erro de transporte UI bloqueia e exige reenvio idempotente. Versão monotônica via trigger exclusivo corrige vulnerabilidade de lost update com `now()` fixo. SQL rollback A/B confirmou grants, roles e suspensão; HTTP/JWT real e concorrência em conexões simultâneas ainda não avaliados. Chave PIX armazenada em configuração não constitui processamento de pagamento.


## Incremento de tesouraria — 2026-10-08 Brasil

Duas RPCs SECURITY DEFINER autenticadas adicionais exigem `private.require_permission(p_organization_id,'settings.manage')` antes de acessar tabelas e validam organização/estado. Concessões nas tabelas continuam SELECT apenas para authenticated; nenhuma policy RLS ou tabela alterada. create usa `pg_advisory_xact_lock` e impede duplicação case-insensitive; status usa `FOR UPDATE` e `expected_active`. ID estrangeiro é 23503 após forward-fix: `EXECUTE ... INTO` não define `FOUND`, portanto usar `v_old is null` sobre coluna NOT NULL. Auditoria grava tipo/nome/status, sem copiar identificações bancárias. Campos com valores de conta permanecem protegidos pelas RLS existentes.

Teste SQL DEV A/B com rollback: ações permitidas, negativas de outros tenants e cargos, suspended, anon, stale, input, escrita direta e preservação do ledger: PASS. HTTP/JWT real, testes de corrida simultânea, RLS E2E, revisão mobile e avaliação integral de advisors não executados nesta entrega. A nova superfície aumenta o número de functions definer; manter auditoria e revisão de privileges antes de produção.


## RPCs de catálogo/preço — 2026-10-08

Três novas RPCs definer intencionais sob settings.manage/require_permission (ADMIN no catálogo atual), assinatura ativa e IDs próprios; anon semEXECUTE, tabelas sem novos grants, RLS preservada. Nomes duplicados normalizados protegidos por advisory lock; preço finito/positivo/decimal limitado numeric(14,2). Preço sucessor usa lock da regra e UUID esperado; conflito40001, IDs estrangeiros23503. Nenhuma edição direta de valor histórico, category.default_behavior ou fatos financeiros.
SQL rollback A/B positivo/negativo, auditoria/retry, TREASURER, suspensão e leitura cruzada PASS; não equivale a HTTP/JWT real nem concorrência simultânea. UI mantém mesmo payload/chave quando resultado ambíguo e exige atualização em conflito. Advisors43RPC autenticadas definer (40anteriores+3),3backendsem policies e aviso de senha vazada preexistente. Documentar controles em vez de abrir grants/RLS para reduzir avisos.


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


## Estado atual — 2026-10-08 Brasil

Etapa 1 CONCLUÍDA no DEV; etapa 2 EM EXECUÇÃO, começando pela conciliação de integrantes, parâmetros e estrutura financeira com o piloto V35. Evidência consolidada e limites: [V35_STAGE_1_CLOSURE_REPORT.md](docs/V35_STAGE_1_CLOSURE_REPORT.md).
Último HTTP: DEV FINAL AUTHORIZATION 09fcfa34-48ad-4c19-ac60-b2c173b2648b, PASS nas duas lojas; 28 views e oito negativas adicionais por recurso em cada loja. Estados finais e saldos conferidos administrativamente. CI do código f467d8e6: run 37720733935 success.
Produção/release comercial continuam bloqueados pelo escopo restante V35, homologação, recuperação e aprovação. Os registros datados abaixo são históricos; suas pendências da etapa 1 são superadas somente no escopo discriminado no relatório, sem converter cenários não avaliados em PASS.


> Nunca registrar secrets reais.

## Findings

| ID | Data | Categoria | Severidade | Status | Componente | Evidência | Mitigação |
|---|---|---|---|---|---|---|---|
| SEC-001 | 2026-10-02 | Cobertura | média | aberto | repositório | Código da aplicação ausente; controles não podem ser auditados | Versionar código real e executar revisão de auth, autorização, dados, entradas, secrets e deploy |
| SEC-002 | 2026-10-02 | CI/CD | informativa | aberto | GitHub | Nenhum workflow observado na revisão inspecionada | Definir checks somente após identificar stack e comandos reais |

## Controles críticos

| Controle | Default esperado | Evidência | Última revisão |
|---|---|---|---|
| Autenticação | fail-closed | NÃO AVALIADO | 2026-10-02 |
| Autorização | deny / least privilege | NÃO AVALIADO | 2026-10-02 |
| Isolamento de tenant | obrigatório quando multi-tenant | NÃO AVALIADO | 2026-10-02 |
| RLS | isolamento quando aplicável | NÃO AVALIADO | 2026-10-02 |
| Secrets | server-side | NÃO AVALIADO | 2026-10-02 |
| Webhooks | autenticados/verificados | NÃO AVALIADO | 2026-10-02 |
| CI/CD | least privilege | NÃO AVALIADO | 2026-10-02 |

## Exceções aceitas

Nenhuma exceção aceita registrada.

## Auditorias

| Data | Escopo | Tipo | Resultado | Limitações |
|---|---|---|---|---|
| 2026-10-02 | repositório GitHub | diagnóstico inicial ECC | NÃO AVALIADO para segurança do produto | somente README disponível; sem código/configuração do produto |

## Regra

Ausência de finding não significa ausência de vulnerabilidade. Scanners, buscas textuais e checklists são sinais; autorização, isolamento, persistência e comportamento devem ser testados no sistema real.


## Atualização V35 — 2026-10-02

| ID | Severidade | Estado | Evidência / ação |
|---|---|---|---|
| SEC-003 | média funcional | aplicada; teste de papéis pendente | Views V35 chamam helpers privados com EXECUTE revogado; forward fix concede execução a authenticated e verifica staff/AAL2 internamente, com filtro administrativo nas views |
| SEC-004 | alta para release | aberto | Catálogo RLS e invariantes financeiras SQL aprovados; JWT/RLS comportamental, MFA e concorrência pendentes; gate bloqueia release/UI financeira integrada |
| SEC-005 | preventiva | verificado somente local | Kit de fixture exige projeto DEV exato e identidades distintas; 4 testes locais aprovados |

SEC-001 evolui: fundação SQL incorporada; estrutura inicial frontend existe na branch herdada; backend HTTP e integrações continuam pendentes. SEC-002 evolui: CI estática adicionada na branch, resultado remoto pendente. Não foi realizada auditoria completa de segurança nesta etapa.

| SEC-006 | preventiva | mitigado em DEV | Grants explícitos do Supabase permitiam anon executar funções definer; revogados em migration, advisor confirma ausência desse finding |

## Supabase DEV verificado — 2026-10-02
Projeto existente `szqkdekwhzxsoxorgvaz`, organização Michael - jobmcc, região sa-east-1, plano Free, ACTIVE_HEALTHY. Usuário autorizou preparo DEV, migrations, dados fictícios e desenvolvimento com preview; cobranças devem ser apresentadas antes e produção depende de aprovação posterior. Nenhum projeto/branch pago criado.

19 migrations aplicadas. Histórico e nomes locais alinhados às versões atribuídas pelo conector; mapa e hashes de execução em `docs/engineering/v35-dev-runtime-manifest.json`. O manifesto da fonte conserva hashes originais históricos. As migrations 009 e 014 receberam correções antes da primeira aplicação bem-sucedida: chaves das tabelas de cancelamento e ordem de colunas da view de faturas. Migration posterior remove execução anônima de funções SECURITY DEFINER e restringe defaults de novos grants.

VERIFICADO: 138 tabelas públicas, todas com RLS; catálogo de views/helpers; invariantes financeiras com dados fictícios transacionais e rollback; pós-V31; quatro testes locais do guard DEV. Teste financeiro atualizado para publicar o plano contábil exigido pela V35. Advisor não aponta funções definer executáveis por anon. Permanecem 37 avisos de RPCs autenticadas (autorização interna requer teste comportamental) e três tabelas backend sem policies (negação por padrão).

NÃO AVALIADO: login/JWT real, isolamento entre tenants com usuários reais, MFA/AAL2, concorrência/idempotência, configuração Auth cloud, build do frontend herdado, preview Cloudflare e produção. Dados fictícios do teste financeiro foram revertidos; usuários Auth e fixtures persistentes ainda não criados. Credencial administrativa Auth de DEV e dois usuários de teste devem ser provisionados em ambiente seguro; nunca colar secrets no chat ou commitá-los. Configuração TOML local não comprova configuração cloud.

## Auth e isolamento SQL — 2026-10-02
Dois usuários criados pelo usuário no painel Auth, e-mails confirmados, vinculados como ADMIN somente às respectivas Lojas DEV. Nenhuma senha acessada ou alterada. Seed de vínculo parametrizado por UUID em dev-gate/bind-existing-auth-users.sql.

19 migrations aplicadas; nova support_policy_helper_permissions corrige falta de EXECUTE para authenticated em private.is_tenant_user(uuid), usado pelo RLS de chamados, e private.has_aal2(), usado pelas views administrativas. anon/PUBLIC continuam sem EXECUTE. Falha original reproduzida com papel authenticated; após correção, teste de leitura/escrita legítima e negação cruzada aprovado em ambos os tenants.

VERIFICADO: scripts/verify_dev_role_isolation.sql (SET ROLE authenticated/anon + claims simuladas): organizações/integrantes próprios visíveis, outros ocultos; chamado próprio criado e lido; criação cruzada negada com 42501; configuração/staff/catálogos administrativos ocultos; helper administrativo bloqueado em AAL1; anônimo sem linhas. Escritas do teste revertidas. Catálogo de permissões aprovado.

NÃO AVALIADO: login com senha, assinatura JWT e HTTP/Data API, MFA real, concorrência/idempotência e suspensão. SET ROLE/claims simuladas não substituem autenticação real. Próximo: testes de sessão real em ambiente seguro e aplicação/preview; nenhum secret deve ser colado no chat. Cloudflare e produção ainda pendentes.
 
## Advisor Auth observado — 2026-10-02
Aviso auth_leaked_password_protection: proteção contra senhas vazadas desabilitada no Auth cloud. Não significa que as senhas de teste estejam comprometidas. Remediação e eventual dependência de plano/custo devem ser verificadas antes de ativar; nenhum upgrade autorizado ou executado. Permanecem 37 avisos de RPCs definer autenticadas e três tabelas backend sem policies.

## Incremento frontend DEV

SEC-007: respostas atrasadas de auth/tenant e logout testados com client simulado; validação de configuração rejeita secrets e URL insegura. RLS real via JWT ainda pendente. Session persistente e CSP requerem revisão no preview.
SEC-008: RPC de suporte sem idempotência; UI impede envio simultâneo e orienta atualizar lista em erro ambíguo. Não declarar exatamente uma vez.
SEC-009: auditoria npm inicial encontrou undici/miniflare na ferramenta Wrangler; atualizar Wrangler para correção e registrar resultado audit após instalação. Nenhum secret novo no repo.

SEC-009 remediado: Wrangler 4.147.0 instalado e lockfile atualizado; npm audit retornou zero vulnerabilidades (não substitui revisão de segurança).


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


## Pacote restante da etapa 1 preparado — 2026-10-07 Brasil / 2026-10-08 UTC

Proprietário determinou continuar até fechar etapa1; não declarar encerrada enquanto gates reais pendentes. Ver docs/DEV_STAGE1_CLOSURE_GATE.md. Persistidas somente fixtures DEV isoladas para FIFO e plano/mapeamentos 2027, sem sobreposição/alteração de fatos 2026. SQL rollback PASS: FIFO/institucional/fechamento, 20 comandos cross-org por identidade, FK institucional23503 e cinco transições de perfil/restauração. 12 testes locais/sintaxe PASS. Preparados test:stage1-remaining, test:profiles-live (JWT original sem refresh durante fases) e test:master-mfa (QR local privado, OTP mascarado, AAL1 negativo/AAL2 positivo). Todos novos HTTP/TOTP ainda NÃO EXECUTADOS pelo proprietário. Ambas assinaturas active, papéis ADMIN originais preservados e nenhum vínculo/staff/fator temporário aplicado. Conta dedicada escolhida via pergunta pelo proprietário: michael.c.carvalho+corsys-dev-master@gmail.com; consulta Auth ainda não encontrou usuário, staff_count=0. Proprietário precisa criá-la no painel e manter senha local; conector não oferece criação Auth. Não inserir Auth por SQL nem fabricar tokens. Bind primeiro Master só após identidade criada/conferida, proteção do último Master permanece. Support/Billing/sessões/expiração/revogação e critérios críticos remanescentes continuam obrigatórios, não cobertos por Master sozinho. Mudanças não promovem etapa2, não alteram produção/cobrança/grants/schema/frontend. Conferir CI contra novo commit. Pendências reais dependem de execução/OTP do proprietário, não de autorização nova.


## Staff live HTTP/MFA aprovado — 2026-10-07, 23:51 Brasil

Proprietário executou test:staff-live na cópia Windows (4), com saída final PASS apresentada. Tag DEV STAFF LIVE bf006725-2a14-4a7b-ba71-eee1178ed738. SUPPORT AAL1 negativo/TOTP real/AAL2 positivo ticket interno e mensagem, janela Aread_only/B oculto/20writes por loja negados, expiração por datas passadas, reabertura positiva, encerramento/revogação, Billing assinaturas positivas/limites financeiro-Support-Master, inactive e cleanup, logout global e refresh anterior rejeitado por código Auth/status esperado PASS. Mesmo JWT preservado durante as mudanças SQL; não equivale a invalidação criptográfica imediata do accessJWT em logout. Ticket fictício e TOTP verificado permanecem, credenciais não recebidas.

Agente aplicou sete transições guardadas entre WAITs. SQL final: A/B ADMIN próprios, tenant_links0, duas subscriptionsactive, somente Master dedicado active, zero janelas suporte abertas, auth.sessions staff0; fatores Master/staff TOTP verified. Janela temporária ENCERRADA, cleanupRequired=false. CI pacote37718586263success. Gates de perfis/MFA/staff/suporte/refresh concluídos no escopo executado. Revisão do critério histórico IDOR por recurso em cada RPC ainda identifica casos de configuração/aprovação e views financeiras/DRE a conferir; não encerrar etapa1 nem promover etapa2 antes de completar essa matriz. Autorização cross-org20RPCs não substitui own-org/foreign-resource-ID. Sem produção/custos/grants/schema alterados.


## Registro — 2026-10-08 (DEV)

Nova função `public.transition_member_term` (SECURITY DEFINER autenticada): uso restrito por `private.require_permission(settings.manage)`, `search_path` vazio, `anon` sem EXECUTE, e verificações SQL negativas A/B, TREASURER, VIEWER e assinatura suspensa em transações revertidas. Operação atômica e auditada; valores e datas são validados no servidor. A presença de SECURITY DEFINER demanda revisão contínua, não indica auditoria integral. HTTP/JWT e concorrência simultânea ainda **não avaliados**.

## Sessão e mútuas — 21/10/2026

Mesma identidade previamente verificada pode manter DOM montado e inert durante revalidação; getUser/escopo seguem obrigatórios. Erro, logout, usuário diferente e Loja revogada ocultam/removem o contexto anterior. Nenhum token novo em logs/storage e autorização permanece no servidor.23 testes de sessão/recuperação PASS, gate real pendente. Mútuas66 DEV: números/atribuições limitados e completos, tenant e contabilidade, período, locks/fingerprint/idempotência; SQL A/B36 negativas rollback PASS. UI/HTTP pendentes. ADR-0035/0036.

## Ágapes — 21/10/2026

Migration65 somente DEV: autorização charges.create+members.read, limite200, categoria/contabilidade e integrantes do tenant, período aberto, locks, fingerprint, idempotência e PT409. Sem INSERT direto/novo grant em tabelas; anon sem EXECUTE. SQL A/B26 negativas rollback PASS e testes de resposta perdida/escopo PASS. HTTP/UI reais pendentes; não alegar gate integrado completo. ADR-0034.

## Revisão — 21/10/2026

Negociação HTTP/UI A/B aprovada com cleanup/flags restauradas e caixa preservado. Migration64 reduz risco potencial de locks incompatíveis e alinha ordem FIFO; SQL PASS, probe paralelo do conector inconclusivo. Histórico de aprovações usa RLS/permissões existentes, paginação e validação de escopo/votantes. Multiaprovação SQL A/B16 negativas PASS; vínculos temporários de aprovação nunca commitados e readback limpo. Aprovação real com dois JWTs na mesma despesa ainda não executada. Evidências/limites em docs/V35_EXECUTION_20261021.md.

## Negociação — 19/10/2026

Migrations62/63 aditivas DEV, sem ampliar escrita em tabelas/RLS. Duas permissões internas, isolamento, limite de entradas, período aberto, locks e fingerprint, idempotência, preservação de alocações e caixa. SQL A/B rollback PASS com30 negativas; UI local cobre escopo da prévia, edição, chave incerta e PT409. HTTP/UI real ainda pendentes. Limites: não cria juros, exige mesma classificação publicada, sem cancelamento integral de acordo. Não alegar aprovação integral da Etapa2. ADR-0033.

## V35 M01.01 — 09/11/2026

M01.01 reserva uma tentativa antes de chamar Auth Admin. Resultado incerto exige reconciliação e impede reenvio. A migration e a função aguardam aprovação para ativação. Testes de PostgreSQL real e entrega DEV seguem pendentes.

## V35 M01.03 — vínculo e aceite

M01.03 preparada sobre main 625a516a (PR #30). O Auth fornece o UUID ao finalizar o despacho. A RPC de aceite exige esse UUID autenticado, e-mail confirmado, perfil de sistema da própria Loja e, quando exigido, consentimento explícito à versão publicada vigente e ao hash. Vínculo, recibo, conclusão e auditoria são atômicos. Execuções antigas sem prova de identidade permanecem sem vínculo. Três testes locais do handler passaram. Gate PostgreSQL descartável incluído no CI. Ativação DEV aguarda aprovação.

## V35 M02.02-D — Fluxo de Caixa

M02.02-D sobre main 698dd1b. read_tenant_cash_flow_detail exige finance.read e produz uma fotografia por chamada: detalhe de 25 linhas, ranking líquido das 10 categorias positivas e saldos históricos completos. Saldo inclui abertura, transferências e estornos; conciliação e DRE seguem contratos próprios. Ranking usa alocações existentes no registro do pagamento e correções anteriores àquele registro; o estorno abate a mesma composição na data efetiva. Resíduo fica sem categoria. Consultas posteriores podem observar commits novos. PostgreSQL 17 descartável no CI, sem ativação DEV.

## V35 M04.03-B — autorização de leitura dos Jobs

M04.03-B sobre main fefd376. A política anterior delega a is_platform_staff, cujo código versionado já verifica AAL2; a nova política exige o claim explicitamente. SELECT autenticado passa a usar lista de colunas diagnósticas, excluindo payload, idempotency_key e correlation_id. O histórico A mantém filtros e cursor; removido o leitor antigo sem consumidores. O PR preserva as permissões de service_role e as RPCs internas de onboarding. Gate PostgreSQL descartável com claims simuladas e testes de cursor; JWT real no DEV pendente.

M04.03-C proposta: expor trilha cronológica de eventos do chamado no detalhe Master. Hoje a fila mostra tempos de primeira resposta/resolução e conversa, mas a interface não consulta saas_support_ticket_events. Reutilizar eventos existentes com escopo do chamado, autorização e campos sanitizados. Metas de SLA dependem de política explícita.

---

## M05 — Privacidade, Portabilidade, Retenção, Backup/Restore, Recuperação de Acesso e Incidentes (ADR-0055 · D01–D06)

- **Portabilidade e exportação autenticada (`D02` — Entrega A):**
  - Tabelas `public.tenant_portability_exports` e `public.tenant_portability_downloads` (imutável via `prevent_financial_mutation`) com RLS estrito por `organization_id` e perfil (`settings.manage`/`reports.export` para `organization_full`, `private.is_self_member` para `data_subject_package`).
  - Expiração obrigatória em 24 horas (`expires_at`), hash criptográfico `payload_sha256` (`pg_catalog.sha256`), exclusão de secrets/tokens/credenciais/tickets internos/logs Master e neutralização de fórmula CSV após normalização `NFKC`.
- **Direitos dos titulares, pseudonimização vs. anonimização e razão imutável (`D02`/`D03` — Entrega B):**
  - Tabelas `public.tenant_privacy_requests` e `public.tenant_privacy_request_events` (imutável). Meta interna de triagem de 2 dias úteis (`private.add_business_days(clock_timestamp(), 2)` em `America/Sao_Paulo`).
  - Distinção obrigatória entre `pseudonymized` (substituição de nome por UUID permanece reidentificável e mantém proteção), `anonymized_verified` (apenas categorias não contábeis sem risco residual) e `retained_by_law` (fatos do razão financeiro `financial_ledger` jamais são excluídos ou reescritos; tentativas de exclusão falham com `SQLSTATE 55000`).
- **Temporalidade, janela pós-cancelamento de 90 dias e preservação legal (`D01`/`D03` — Entrega C):**
  - Reconciliado com `private.tenant_write_allowed`: durante suspensão ou nos 90 dias após `canceled_at`, escrita financeira é bloqueada enquanto leitura e portabilidade permanecem abertas (`post_cancel_export_window`); após 90 dias, `archived_restricted` bloqueia novas exportações normais pelo tenant.
  - `public.tenant_retention_holds` bloqueia descartes futuros sob preservação legal; `auto_purge_enabled = false`.
- **Backup criptografado, rotação de 35 dias e restore seletivo descartável (`D04` — Entrega D):**
  - Runner `scripts/run_v35_m05_backup_restore_trial.sh` + `scripts/test_v35_m05_runner_hardening.sh` + `scripts/v35_m05_single_tenant_recovery_check.sql` + `scripts/v35_m05_backup_manifest.py` + `public.saas_backup_restore_verifications` (`MASTER + AAL2`).
  - RPO ≤ 24h e RTO ≤ 8h mantidos como metas (`target_unproven` até comprovação em ensaio descartável); restore seletivo da Loja A preserva a Loja B intocada e bloqueia reintrodução de contatos pseudonimizados.
- **Recuperação privilegiada com dupla evidência e revogação (`D05` — Entrega E):**
  - `public.saas_access_recovery_requests` + `register_privileged_recovery_decision_idempotent` (`MASTER + AAL2`) exigem dois operadores distintos (`verified_by_secondary <> verified_by_primary`), duas evidências distintas, novo MFA pelo titular (`requires_owner_mfa_reenroll = true`) e bloqueio de senhas/OTPs/tokens.
  - `revoke_compromised_tenant_access_idempotent` revoga `user_roles` e `member_user_links` da conta comprometida na Loja preservando ledger e auditoria imutáveis.
- **Monitoramento técnico mínimo e resposta a incidentes (`D06` — Entrega F):**
  - `public.saas_operational_incidents` e `public.saas_operational_health_snapshots` (`MASTER + AAL2`), meta interna de notificação de 24 horas (`detected_at + interval '24 hours'`), responsável operacional inicial `Michael`, guarda mínima de 5 anos, bloqueio de padrões de segredos/CPF no resumo técnico, `continuous_monitoring_active: false` enquanto probe externo sem custo não estiver ativo e `external_legal_notice_automated: false`.

---

## M06 — Correções de Regressão Transversal e Fronteiras de Segurança Consolidadas

- **Inadimplência e suspensão manual (`C03` — `private.tenant_write_allowed`):**
  - Eliminado o bloqueio automático por decurso de `grace_until` enquanto `saas_subscriptions.status = 'past_due'`. O bloqueio de escrita ocorre exclusivamente após a transição manual auditada para `status = 'suspended'` (`suspend_saas_subscription_manual_idempotent`, `MASTER + AAL2`, que valida no servidor `grace_until <= now()` e saldo vencido aberto > 0).
- **Portabilidade integral e fronteira de isolamento (`D02` — `create_tenant_portability_export_idempotent`):**
  - Cobertura de 41 datasets do tenant autorizado (incluindo mapeamentos contábeis M03 e histórico comercial/suporte M04), filtrando estritamente `saas_support_tickets` para `ticket_scope = 'tenant'` e `saas_support_ticket_messages` para `visibility = 'customer'` (impedindo vazamento de notas internas e chamados internos Master).
  - Manifesto declara explicitamente `binary_files_included: false` para `eligible_attachments` (inventário de metadados e hashes SHA-256, distinto do download binário de objetos do Storage privado).

### SEC-V35-MFA-ENROLL-001 — checkpoint PR #97

Ajustes residuais candidatos: lease ativo exigido no verify/finish, finalidade obrigatória e imutável, sem classificação operacional por ausência de marcadores. A aprovação independente continua necessária. A chamada externa Auth Admin não é transação PostgreSQL; reconciliação e teste Auth/JWT reais permanecem obrigatórios. Aguardar CI, revisão e autorização de implantação DEV. Nenhum controle aprovado por ausência de teste.

## Checkpoint Chat — PR #97, regressão de revogação (17/12/2026)

- HEAD `4027653c566348e3b8b80c61b0ee3ddb1365a95e`: backup/restore PG17 49968233479 PASS; static/frontend/onboarding PASS. Foundation 49968235401, job 154019886776, executou T21, T22 e o teste de incidente subsequente até a revogação de acesso. O RPC histórico de revogação falhou com 22023 porque o novo trigger exigia finalidade de recuperação para um registro terminal de revogação. Regressão real de compatibilidade, não falha de asserção.
- Correção candidata: classificação server-side `security_revocation` exclusivamente para `compromised_revocation / revoked_access`, sem depender de texto. A guarda ADR-0057 de ator, autorização e imutabilidade permanece intacta; a finalidade não pode ser usada no RPC de registro de recuperação nem habilitar recadastramento. Testes adicionais de negativa VIEWER/AAL1, replay, imutabilidade, supressão da elegibilidade e preservação dos fatos. Nenhum registro histórico é alterado.
- CI do novo candidato pendente. Sem merge, migration aplicada, deploy, Auth hospedado, Gemini/Work ou PROD.

---
