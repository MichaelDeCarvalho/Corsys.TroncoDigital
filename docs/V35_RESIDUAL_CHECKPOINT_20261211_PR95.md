# Checkpoint operacional V35 — 2026-12-11 — PR95

Base declarada main 3d965814e5f9bb101d4171108f7335b7971b4a00; 734 testes aprovados preservados. DEV szqkdekwhzxsoxorgvaz exclusivamente. Publicação Cloudflare não confirmada: painel permaneceu carregando; não realizar deploy.

| Cronograma | Resultado | Evidência nova / residual |
|---|---|---|
| 4.10 Diário XLSX | PASS | 4651 bytes, 2 partidas, débitos/créditos R$135 cada, integral conciliado, SHA256 62CAC24D0DBCE9AD86B537F3DDD71E564D21E1A83DDE7BF1DA1B186873536A4E |
| 4.10 DRE XLSX | PASS | 7385 bytes, 69 registros, receita 100, despesa 35, resultado 65. SHA256 DF6104830CD9101D361DE74E69BDCE32A2402D5B46044DD0DD0FF1440B7FACA3 |
| 4.10 plano CSV | PASS | 7098 bytes, Loja 8e16a167-b1cf-46a2-8a4c-c31907e6a5f4, vigência 12/2026, published. SHA256 832D2A080E4A71717953A4E0C95A7A51F78D0E9E15AF27C2F5629ADBE02B6D18 |
| 4.4/4.10 | NOT EVALUATED | Replay, Razão integral e PDF efetivo restantes |
| 5 suporte | FAIL | MASTER/AAL2, prioridade Média, assunto QA V35 PR95 - chamado interno fictício, Loja QA acima. UI criação não confirmada inclusive após Verificar envio; consulta independente saas_support_tickets por assunto/Loja retornou []. Sem atribuir causa ao PR95 antes de confirmar revisão ativa. Triagem/atribuição/notas/SLA dependentes: não avaliados. |
| 5 Cliente 360 | PASS recorte | Loja QA ativa, assinatura ativa, cobrança manual, início 11/12/2026, fim 10/01/2027, zero faturas e saldo, 0 assentos/ilimitado |
| 5 troca prospectiva | BLOCKED | Única oferta publicada DEV HTTP - no billing v1, R$0. Não alterar contratos existentes. |
| 5 faturamento | BLOCKED | Prévia 12/2026 indisponível na fixture R$0; não emitida. Demais mutações comerciais não avaliadas. |
| 6/7 Issue46 | PASS recorte | UI Saúde/Jobs MASTER/AAL2: 3 registros, 1 queued, 0 falhas. pg_policies saas_jobs_platform_select exige JWT aal2 AND private.is_platform_staff('MASTER'); Issue46 ainda aberta, negativas HTTP não executadas nesta rodada. |
| 6 recuperação | NOT EVALUATED | Dois operadores independentes não comprovados. |
| 3.4/3.5 | NOT EVALUATED | S3 segunda sessão e S4 interceptação ainda necessários; não repetir negativas aprovadas. |
| 6 LGPD | NOT EVALUATED | Binário privado, expiração, isolamento, replay e negativas residuais; preservar aceites anteriores. |
| 7/8 | NOT EVALUATED | Grupo B e aceites residuais das 21 telas. |

Limpeza: consulta public.user_roles na fixture contábil confirmou zero vínculo temporário do usuário previamente autorizado. Nenhum vínculo novo criado. Nenhuma migration, deploy, CI manual ou acesso PROD. Nenhum convite enviado. Não liberar Beta.

Handoff: confirmar versão Cloudflare ativa antes de atribuir falha ao PR95, diagnosticar chamado com HTTP/SQLSTATE se disponível; encaminhar ao Chat/Gemini apenas defeito reproduzível. Work retoma formatos contábeis não comprovados, S3/S4, segurança e LGPD conforme disponibilidade de sessão/fixture. Manter fatos e planos publicados intactos.
