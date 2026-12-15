# ADR-0057 — Dupla Autorização Independente MASTER/AAL2 na Recuperação Privilegiada (`SEC-V35-B4-001`)

- **Status:** Accepted
- **Data:** 2026-12-15
- **Identificador de segurança:** `SEC-V35-B4-001`
- **Base Git de referência:** `3d965814e5f9bb101d4171108f7335b7971b4a00` (`main`, PR #95 integrado)
- **Migration associada:** `supabase/migrations/20261215120000_v35_m05_privileged_recovery_dual_approval.sql`

## Contexto

Na entrega M05 (`ADR-0055`), o fluxo de recuperação privilegiada (`public.saas_access_recovery_requests` e `public.register_privileged_recovery_decision_idempotent`) validava que o operador chamador era `MASTER` ativo em `AAL2`, porém aceitava em chamada única tanto a decisão `approved_awaiting_owner_mfa` quanto um parâmetro `p_verified_by_secondary uuid` informado pelo próprio solicitante, checando apenas `p_verified_by_secondary <> auth.uid()`.

## Problema

Um único operador `MASTER/AAL2` podia declarar unilateralmente qualquer UUID arbitrário como segundo validador e gravar uma solicitação diretamente no estado `approved_awaiting_owner_mfa` sem que um segundo operador `MASTER` ativo jamais tivesse se autenticado em sessão `AAL2`, inspecionado a solicitação e aprovado independentemente. Além disso, inexistiam travas de imutabilidade em banco contra adulteração posterior das evidências ou promoção silenciosa de registros históricos.

## Decisão

Implementar, de forma estritamente incremental e fail-closed em `supabase/migrations/20261215120000_v35_m05_privileged_recovery_dual_approval.sql`, o fluxo de **dupla autorização independente em duas etapas autenticadas**:

1. **Etapa 1 — Solicitação inicial (`public.register_privileged_recovery_decision_idempotent`):**
   - Mantém a assinatura pública por compatibilidade, mas **bloqueia incondicionalmente** `p_decision = 'approved_awaiting_owner_mfa'`, `p_verified_by_secondary IS NOT NULL` e qualquer evidência secundária (`SQLSTATE 22023`).
   - Exige `private.require_platform_staff('MASTER')` (MASTER ativo + `AAL2`) **antes** da verificação de idempotência.
   - Permite apenas `'pending_dual_evidence'` ou `'rejected'`, sempre com `dual_approval_verified = false`, `requires_owner_mfa_reenroll = true`, `verified_by_primary = auth.uid()`, registro imutável da etapa `'primary_request'` em `public.saas_access_recovery_approvals` e auditoria em `public.saas_master_audit_logs`.

2. **Etapa 2 — Segunda decisão autenticada (`public.review_privileged_recovery_request_idempotent`):**
   - Executada exclusivamente por um **segundo operador `MASTER` ativo distinto** autenticado em `AAL2`, com identidade derivada exclusivamente de `auth.uid()` server-side (`private.require_platform_staff('MASTER')` antes de qualquer consulta ou idempotência).
   - Adquire lock de linha (`SELECT ... FROM public.saas_access_recovery_requests WHERE id = p_recovery_id FOR UPDATE`) para serializar aprovações concorrentes.
   - Rejeita autoaprovação (`verified_by_primary = auth.uid()` -> `42501`), usuário sem `MASTER` (`42501`), `MASTER` inativo (`42501`) e sessão `AAL1` (`42501`).
   - Vincula a revisão à solicitação específica e à sua evidência primária (`p_expected_primary_evidence_type` / `p_expected_primary_evidence_ref` + SHA-256 `private.m05_recovery_evidence_fingerprint`), exige incondicionalmente registro verificado `'primary_request'` correspondente em `public.saas_access_recovery_approvals` (`42501` se ausente; `55000` se íntegro divergente), exige 2ª evidência distinta (`lower(btrim(ref2)) <> lower(btrim(ref1))`) para aprovar e bloqueia padrões de senha/OTP/token/segredo.
   - Usa escopo de idempotência `'privileged_recovery'` vinculado ao `recovery_id` e payload integral, impedindo reaproveitamento de chave/aprovação entre solicitações distintas (`PT409`) e impedindo que replay contorne controles de autorização.
   - Registra a etapa `'secondary_decision'` em `public.saas_access_recovery_approvals`, atualiza a solicitação para `approved_awaiting_owner_mfa` com `dual_approval_verified = true` (ou `rejected` com `false`) e grava auditoria individual em `public.saas_master_audit_logs` com ambas as identidades, timestamps e `evidence_fingerprint`.

3. **Defesa em profundidade (constraints, triggers e livro-razão imutável):**
   - Nova tabela `public.saas_access_recovery_approvals` (`unique (recovery_request_id, approval_stage)`, `unique (recovery_request_id, approver_user_id)`, RLS `SELECT` restrito a `MASTER + AAL2`, sem `INSERT`/`UPDATE`/`DELETE` diretos para `authenticated`/`anon`).
   - Triggers `BEFORE INSERT OR UPDATE OR DELETE` em ambas as tabelas garantem imutabilidade das aprovações, imutabilidade das evidências e metadados primários, proibição de `DELETE` e exigência incondicional de sessão `MASTER + AAL2` autenticada e **ambos** os registros correspondentes (`'primary_request'` e `'secondary_decision'`) no livro-razão de aprovações com `approver_auth_aal = 'aal2'`, operadores distintos e `evidence_fingerprint` íntegros antes de qualquer decisão/transição.

4. **Preservação e não autorização automática de registros legados:**
   - Nenhum registro existente em `public.saas_access_recovery_requests` é alterado ou removido pela migration.
   - Registros históricos (tanto `approved_awaiting_owner_mfa` quanto `pending_dual_evidence` anteriores ao hotfix) recebem `dual_approval_verified = false` e `secondary_verified_at = NULL`, não possuem entradas completas (`primary_request` + `secondary_decision`) em `public.saas_access_recovery_approvals`, retornam `false` em `private.is_privileged_recovery_dual_approved(id)` e não podem ser promovidos nem aprovados retroativamente (`PT409` se finalizados; `42501` se pendentes sem registro primário verificado). Registros legados aprovados são marcados com `legacy_unverified_approval = true` em `list_access_recovery_requests` e protegidos contra mutação pelo trigger de imutabilidade.

5. **Interface mínima (`MasterPrivacyOpsPanel.tsx` / `master-operations-m05.ts`):**
   - Remove da Etapa 1 a opção de aprovação unilateral e o campo de UUID do 2º operador.
   - Adiciona revisão inline de Etapa 2 para solicitações `pending_dual_evidence` vinculada à evidência primária imutável e alerta explícito para registros legados não comprovados.

## Alternativas consideradas

1. **Validar apenas se `p_verified_by_secondary` existe em `public.platform_staff` com `active = true`:** descartada porque o 1º operador continuaria podendo informar unilateralmente o UUID de outro `MASTER` ativo sem participação autenticada em `AAL2` do segundo operador.
2. **Reescrever ou rebaixar automaticamente registros históricos existentes via `UPDATE` na migration:** descartada para preservar integralmente o histórico auditável e manter a distinção transparente via `dual_approval_verified = false` e `legacy_unverified_approval = true`.

## Consequências

- Nenhuma nova solicitação de recuperação privilegiada pode alcançar `approved_awaiting_owner_mfa` sem duas sessões `MASTER/AAL2` independentes de operadores ativos distintos e duas evidências distintas.
- A obrigatoriedade de reenrollment de MFA pelo titular (`requires_owner_mfa_reenroll = true`), o bloqueio de senhas/OTPs/tokens e a revogação de acesso comprometido (`revoke_compromised_tenant_access_idempotent`) permanecem preservados.

## Trade-offs e riscos

- `public.review_privileged_recovery_request_idempotent` segue o padrão `SECURITY DEFINER` com `search_path = ''`, `anon`/`public` revogados e guarda `private.require_platform_staff('MASTER')` (mesmo aviso esperado de linter `0029_authenticated_security_definer_function_executable`).
- A homologação com duas contas `MASTER` reais em sessões `AAL2` distintas no ambiente DEV depende da disponibilidade operacional de dois operadores `MASTER` ativos no ambiente de testes; testes automatizados em PostgreSQL 17 descartável validam o contrato completo (`T01–T14`), sem substituir a homologação com sessões reais.

## Impacto em segurança

- Elimina o bypass de dupla autorização (`SEC-V35-B4-001`) tanto na camada RPC quanto na camada de tabela/trigger/constraints.
- Garante autorização determinística server-side antes da idempotência, proteção contra TOCTOU sob concorrência (`FOR UPDATE` + constraints únicas) e trilha de auditoria completa das duas identidades.

## Impacto em dados e migrations

- Migration estritamente aditiva (`supabase/migrations/20261215120000_v35_m05_privileged_recovery_dual_approval.sql`), zero alterações em migrations históricas e zero `UPDATE`/`DELETE` sobre registros existentes.

## Rollout

1. Revisão e integração do patch `sec-v35-b4-001-privileged-recovery-dual-approval.patch` via Chat/PR sobre `3d965814e5f9bb101d4171108f7335b7971b4a00`.
2. Validação integral do CI (`foundation-checks.yml`, incluindo `check_sql.py`, `check_v35_preservation.py`, Vitest e `scripts/check_privacy_recovery_pg.py` em PostgreSQL 17 descartável com `T01–T14`).
3. Aplicação controlada exclusivamente no Supabase DEV e publicação controlada do frontend DEV, seguida de validação com sessões `MASTER/AAL2` reais. Sem ações em PROD.

## Rollback

- Caso necessário reverter, aplicar nova migration corretiva mantendo bloqueio fail-closed na recuperação privilegiada (nunca restaurando aprovação unilateral por UUID arbitrário), preservando `public.saas_access_recovery_approvals` e o histórico auditado.

## PR / Commit relacionado

- Base comprovada: `3d965814e5f9bb101d4171108f7335b7971b4a00` (`main`, PR #95)
- Identificador: `SEC-V35-B4-001`
- Patch revisável: `sec-v35-b4-001-privileged-recovery-dual-approval.patch`
