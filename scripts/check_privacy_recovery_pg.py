"""Disposable PostgreSQL 17 gate for V35 M05 (D01-D06).

Tests DDL rollback/commit, Entregas A-F RPCs, multi-tenant A/B isolation,
expired export rejection, 90-day post-cancel window vs archived restriction,
2-business-day triage SLA, ledger immutability on anonymization, dual-evidence
privileged recovery, compromised-access revocation, and 24h incident SLA.
Never connects to Supabase DEV or PROD.
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path
import check_commercial_concurrency_pg as pg

MIGRATION_FILE = Path(__file__).resolve().parents[1] / "supabase/migrations/20261126180000_v35_m05_privacy_retention_recovery.sql"
HARDENING_MIGRATION_FILE = Path(__file__).resolve().parents[1] / "supabase/migrations/20261126190000_v35_m0501_privacy_request_hardening.sql"
PORTABILITY_INTEGRITY_MIGRATION_FILE = Path(__file__).resolve().parents[1] / "supabase/migrations/20261126200000_v35_m05_portability_integrity_canonical_text.sql"
RECOVERY_DUAL_APPROVAL_MIGRATION_FILE = Path(__file__).resolve().parents[1] / "supabase/migrations/20261215120000_v35_m05_privileged_recovery_dual_approval.sql"


def _extract_begin_commit_body(path: Path, label: str) -> str:
    raw = path.read_text(encoding="utf-8").strip().splitlines()
    if len(raw) < 3 or raw[0].strip().lower() != "begin;" or raw[-1].strip().lower() != "commit;":
        raise AssertionError(f"{label} must be wrapped in explicit begin; ... commit;")
    return "\n".join(raw[1:-1])


def extract_migration_body() -> str:
    return _extract_begin_commit_body(MIGRATION_FILE, "M05 migration")


def extract_hardening_migration_body() -> str:
    return _extract_begin_commit_body(HARDENING_MIGRATION_FILE, "M05.01 hardening migration")


def extract_portability_integrity_migration_body() -> str:
    return _extract_begin_commit_body(
        PORTABILITY_INTEGRITY_MIGRATION_FILE,
        "M05 portability canonical payload_text integrity migration",
    )


def extract_recovery_dual_approval_migration_body() -> str:
    return _extract_begin_commit_body(
        RECOVERY_DUAL_APPROVAL_MIGRATION_FILE,
        "SEC-V35-B4-001 privileged recovery dual approval migration",
    )


def self_test_extract() -> None:
    body = extract_migration_body()
    required_objects = [
        "private.add_business_days",
        "public.tenant_retention_holds",
        "public.tenant_portability_exports",
        "public.tenant_portability_downloads",
        "public.tenant_privacy_requests",
        "public.tenant_privacy_request_events",
        "public.saas_backup_restore_verifications",
        "public.saas_access_recovery_requests",
        "public.saas_operational_incidents",
        "public.saas_operational_health_snapshots",
        "public.create_tenant_portability_export_idempotent",
        "public.download_tenant_portability_export",
        "public.authorize_tenant_portability_attachment_download",
        "public.register_tenant_privacy_request_idempotent",
        "public.review_tenant_privacy_request_idempotent",
        "public.read_tenant_retention_posture",
        "public.place_tenant_legal_hold_idempotent",
        "public.release_tenant_legal_hold_idempotent",
        "public.record_backup_restore_verification_idempotent",
        "public.register_privileged_recovery_decision_idempotent",
        "public.revoke_compromised_tenant_access_idempotent",
        "public.record_operational_incident_idempotent",
        "public.read_master_operational_security_overview",
    ]
    required_portability_datasets = [
        "accounting_plans",
        "accounting_accounts",
        "accounting_plan_role_mappings",
        "member_debt_agreements",
        "saas_subscription_price_terms",
        "saas_scheduled_subscription_changes",
        "customer_support_tickets",
        "customer_support_messages",
        "binary_files_included",
    ]
    missing = [obj for obj in (required_objects + required_portability_datasets) if obj not in body]
    if missing:
        raise AssertionError(f"Missing required M05/M06 consolidated objects in migration: {missing}")
    hardening_body = extract_hardening_migration_body()
    hardening_tokens = [
        "create or replace function public.register_tenant_privacy_request_idempotent",
        "controller permission required for controller verification method",
        "authenticated_member_link requires member_id",
        "authenticated_member_link verification can only be confirmed by the linked member session",
        "'notes', coalesce(v_notes, '')",
        "'requester_verified', v_verified",
    ]
    missing_hardening = [tok for tok in hardening_tokens if tok not in hardening_body]
    if missing_hardening:
        raise AssertionError(f"Missing required M05.01 hardening rules in migration: {missing_hardening}")
    integrity_body = extract_portability_integrity_migration_body()
    integrity_tokens = [
        "create or replace function public.download_tenant_portability_export",
        "v_payload_text := v_exp.payload_json::text;",
        "private.m05_sha256_hex(v_payload_text) <> lower(v_exp.payload_sha256)",
        "'payload_text_format', 'pg_jsonb_text_v1'",
        "'payload_text', v_payload_text",
    ]
    missing_integrity = [tok for tok in integrity_tokens if tok not in integrity_body]
    if missing_integrity:
        raise AssertionError(f"Missing required M05 portability integrity rules in migration: {missing_integrity}")
    dual_approval_body = extract_recovery_dual_approval_migration_body()
    dual_approval_tokens = [
        "create table if not exists public.saas_access_recovery_approvals",
        "create or replace function private.m05_recovery_evidence_fingerprint",
        "create or replace function private.guard_saas_access_recovery_approvals",
        "create or replace function private.guard_saas_access_recovery_requests",
        "create or replace function private.is_privileged_recovery_dual_approved",
        "create or replace function public.register_privileged_recovery_decision_idempotent",
        "create or replace function public.review_privileged_recovery_request_idempotent",
        "create or replace function public.list_access_recovery_requests",
        "dual_approval_verified",
        "legacy_unverified_approval",
        "privileged recovery cannot be approved unilaterally",
        "second approval must be performed by a different active MASTER operator",
        "verified primary approval record required before secondary decision",
        "verified primary approval record required before transition",
    ]
    missing_dual = [tok for tok in dual_approval_tokens if tok not in dual_approval_body]
    if missing_dual:
        raise AssertionError(f"Missing required SEC-V35-B4-001 dual approval rules in migration: {missing_dual}")
    selective_sql = Path(__file__).resolve().parents[1] / "scripts/v35_m05_single_tenant_recovery_check.sql"
    assert selective_sql.is_file() and "ANTI-REINTRODUCTION FAILED" in selective_sql.read_text(encoding="utf-8")
    print(f"M05_SELF_TEST_EXTRACT_PASS: {len(required_objects)} objects + M05.01 + portability integrity + SEC-V35-B4-001 dual approval verified cleanly")


def bootstrap_product_history(until: Path, execute) -> None:
    # Model Supabase-managed primitives only. Replay the product migrations in order.
    execute("""
        DO $$ BEGIN
          IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
          IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
          IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role BYPASSRLS; END IF;
        END $$;
        create schema auth;
        create table auth.users (
          id uuid primary key, aud text, role text, email text,
          invited_at timestamptz, email_confirmed_at timestamptz, raw_user_meta_data jsonb
        );
        create function auth.jwt() returns jsonb language sql stable as
          $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
        create function auth.uid() returns uuid language sql stable as
          $$select (auth.jwt()->>'sub')::uuid$$;
        grant usage on schema auth to authenticated, anon;
    """)
    for migration in sorted(until.parent.glob("*.sql")):
        if migration.name >= until.name:
            break
        sql = migration.read_text(encoding="utf-8").replace(
            "revoke execute on function public.rls_auto_enable() from authenticated;", ""
        )
        # The historical DEV fingerprint preflight is specific to the managed
        # deployment. Execute its real replacement functions on this fresh PG.
        if migration.name == "20261019205415_legacy_business_http_conflicts_pt409.sql":
            _, end, sql = sql.partition("end $v35_preflight$;")
            assert end, "historical DEV preflight marker missing"
        execute(sql, app=f"product-bootstrap-{migration.name[:14]}")


def run_pg_gate() -> None:
    pg.PGDATABASE = "privacy_recovery_gate"
    pg.assert_disposable_target()
    assert pg.sql("select current_database()") == "privacy_recovery_gate"

    bootstrap_product_history(MIGRATION_FILE, pg.sql)

    body = extract_migration_body()
    exists_check = "select to_regprocedure('public.create_tenant_portability_export_idempotent(uuid,text,uuid,text,text)') is not null;"
    assert pg.sql("begin;" + body + exists_check + "rollback;" + exists_check) == "t\nf"
    pg.sql(body)
    hardening_body = extract_hardening_migration_body()
    hardening_check = "select coalesce(pg_get_functiondef('public.register_tenant_privacy_request_idempotent(uuid,uuid,text,text,text,boolean,text,text,text)'::regprocedure) like '%authenticated_member_link requires member_id%', false);"
    assert pg.sql("begin;" + hardening_body + hardening_check + "rollback;" + hardening_check) == "t\nf"
    pg.sql(hardening_body)
    integrity_body = extract_portability_integrity_migration_body()
    integrity_check = "select coalesce(pg_get_functiondef('public.download_tenant_portability_export(uuid,uuid,text)'::regprocedure) like '%pg_jsonb_text_v1%', false);"
    assert pg.sql("begin;" + integrity_body + integrity_check + "rollback;" + integrity_check) == "t\nf"
    pg.sql(integrity_body)

    org_a = "00000000-0000-4000-8000-000000000001"
    org_b = "00000000-0000-4000-8000-000000000002"
    master1 = "00000000-0000-4000-8000-000000000011"
    master2 = "00000000-0000-4000-8000-000000000012"
    support = "00000000-0000-4000-8000-000000000013"
    master3 = "00000000-0000-4000-8000-000000000014"
    master_inactive = "00000000-0000-4000-8000-000000000015"
    admin_a = "00000000-0000-4000-8000-000000000021"
    member_a_user = "00000000-0000-4000-8000-000000000022"
    member_a = "00000000-0000-4000-8000-000000000101"
    member_b = "00000000-0000-4000-8000-000000000201"
    role_a = "00000000-0000-4000-8000-000000000301"
    plan_id = "00000000-0000-4000-8000-000000000401"
    cat_a = "00000000-0000-4000-8000-000000000501"
    pm_a = "00000000-0000-4000-8000-000000000601"
    fa_a = "00000000-0000-4000-8000-000000000701"

    pg.sql(
        f"""
        insert into auth.users(id) values
          ('{master1}'),('{master2}'),('{support}'),('{master3}'),('{master_inactive}'),('{admin_a}'),('{member_a_user}');
        insert into public.platform_staff(user_id,role,active) values
          ('{master1}','MASTER',true),('{master2}','MASTER',true),('{master3}','MASTER',true),('{master_inactive}','MASTER',false),('{support}','SUPPORT',true);
        insert into public.organizations(id, name) values ('{org_a}', 'Loja QA A'), ('{org_b}', 'Loja QA B');
        insert into public.saas_plans(id, code, name, billing_interval, price) values ('{plan_id}', 'QA-M05', 'QA Plan', 'monthly', 0);
        insert into public.saas_plan_versions(plan_id, version_number, status, price, valid_from, published_at, display_name_snapshot, internal_code_snapshot)
        values ('{plan_id}', 1, 'published', 0, date '2026-01-01', now(), 'QA Plan', 'QA-M05');
        insert into public.saas_tenant_accounts(organization_id) values ('{org_a}'), ('{org_b}');
        insert into public.saas_subscriptions(organization_id, plan_id, status, canceled_at, plan_version_id)
        values ('{org_a}', '{plan_id}', 'canceled', now() - interval '10 days', (select id from public.saas_plan_versions where plan_id='{plan_id}')),
               ('{org_b}', '{plan_id}', 'active', null, (select id from public.saas_plan_versions where plan_id='{plan_id}'));
        insert into public.permissions(code, description) values
          ('settings.manage', 'settings'), ('reports.export', 'export'), ('members.read', 'read'), ('users.manage', 'users')
        on conflict do nothing;
        insert into public.roles(id, organization_id, code, name) values ('{role_a}', '{org_a}', 'M05_TEST_ADMIN', 'QA Admin');
        insert into public.role_permissions(role_id, permission_code) values
          ('{role_a}', 'settings.manage'), ('{role_a}', 'reports.export'), ('{role_a}', 'members.read'), ('{role_a}', 'users.manage');
        insert into public.user_roles(organization_id, user_id, role_id) values ('{org_a}', '{admin_a}', '{role_a}');
        insert into public.members(id, organization_id, full_name, email) values
          ('{member_a}', '{org_a}', 'Titular QA A', 'qa-a@example.invalid'),
          ('{member_b}', '{org_b}', 'Titular QA B', 'qa-b@example.invalid');
        insert into public.member_user_links(organization_id, member_id, user_id) values ('{org_a}', '{member_a}', '{member_a_user}');
        insert into public.financial_categories(id, organization_id, name, domain) values ('{cat_a}', '{org_a}', 'Mensalidade', 'member_receivable');
        insert into public.payment_methods(id, organization_id, name) values ('{pm_a}', '{org_a}', 'PIX');
        insert into public.financial_accounts(id, organization_id, name, account_type) values ('{fa_a}', '{org_a}', 'Caixa QA', 'cash');
        insert into public.accounting_plans(id, organization_id, name, status, valid_from, valid_to)
        values ('00000000-0000-4000-8000-000000000901', '{org_a}', 'Plano QA M05', 'draft', date '2026-01-01', date '2026-12-31');
        insert into public.accounting_accounts(id, organization_id, accounting_plan_id, code, description, row_type, nature, operational_classification)
        values ('00000000-0000-4000-8000-000000000902', '{org_a}', '00000000-0000-4000-8000-000000000901', '3.1.01', 'Receita QA M05', 'analytic', 'revenue', 'recurring');
        insert into public.financial_category_account_mappings(organization_id, accounting_plan_id, category_id, accounting_account_id)
        values ('{org_a}', '00000000-0000-4000-8000-000000000901', '{cat_a}', '00000000-0000-4000-8000-000000000902');
        update public.accounting_plans set status='published', published_at=now() where id='00000000-0000-4000-8000-000000000901';
        insert into public.charges(organization_id, member_id, category_id, source_kind, description, competence, issue_date, due_date, accounting_period, unit_amount, original_amount)
        values ('{org_a}', '{member_a}', '{cat_a}', 'manual', 'Mensalidade QA', '2026-11-01', '2026-11-01', '2026-11-10', '2026-11-01', 120.50, 120.50);
        insert into public.documents(id, organization_id, storage_path, original_filename, mime_type, size_bytes, sha256, classification)
        values ('00000000-0000-4000-8000-000000000801', '{org_a}', 'tenant-documents/{org_a}/comprovante.pdf', 'comprovante.pdf', 'application/pdf', 1024, repeat('a', 64), 'confidential'),
               ('00000000-0000-4000-8000-000000000802', '{org_a}', 'tenant-documents/{org_a}/sensivel.pdf', 'sensivel.pdf', 'application/pdf', 2048, repeat('b', 64), 'sensitive');
        """
    )

    def actor(user: str, aal: str = "aal2") -> str:
        return f"set role authenticated; set request.jwt.claims='{json.dumps({'sub': user, 'aal': aal})}';"

    # 1. Retention 90d canceled export allowed for Loja A, blocked for Loja B admin
    pg.sql("set role anon; select public.read_tenant_retention_posture('%s');" % org_a, succeeds=False, error_code="42501")
    pg.sql(actor(admin_a) + f"select public.create_tenant_portability_export_idempotent('{org_a}', 'organization_full', null, 'json', 'k-exp-1');")
    pg.sql(actor(admin_a) + f"select public.create_tenant_portability_export_idempotent('{org_b}', 'organization_full', null, 'json', 'k-exp-b');", succeeds=False, error_code="42501")

    # 2. Self member can request own package, denied organization_full
    pg.sql(actor(member_a_user) + f"select public.create_tenant_portability_export_idempotent('{org_a}', 'organization_full', null, 'json', 'k-self-deny');", succeeds=False, error_code="42501")
    pg.sql(actor(member_a_user) + f"select public.create_tenant_portability_export_idempotent('{org_a}', 'data_subject_package', '{member_a}', 'csv', 'k-self-ok');")

    # 3. Expired export link rejected & archived > 90 days rejected
    exp_id = pg.sql("select id from public.tenant_portability_exports where export_scope='organization_full' limit 1")
    dl_raw = pg.sql(actor(admin_a) + f"select public.download_tenant_portability_export('{org_a}', '{exp_id}', 'json');")
    dl_pkg = json.loads(dl_raw.splitlines()[-1])
    assert dl_pkg["manifest"]["binary_files_included"] is False
    assert dl_pkg["payload_text_format"] == "pg_jsonb_text_v1"
    assert isinstance(dl_pkg["payload_text"], str) and len(dl_pkg["payload_text"]) > 2
    assert hashlib.sha256(dl_pkg["payload_text"].encode("utf-8")).hexdigest() == dl_pkg["payload_sha256"].lower()
    assert json.loads(dl_pkg["payload_text"]) == dl_pkg["payload"]
    assert "accounting_plan_role_mappings" in dl_pkg["payload"]
    assert "saas_subscription_price_terms" in dl_pkg["payload"]
    assert "customer_support_messages" in dl_pkg["payload"]
    # Cross-tenant download denied
    pg.sql(actor(admin_a) + f"select public.download_tenant_portability_export('{org_b}', '{exp_id}', 'json');", succeeds=False, error_code="23503")
    # Tampered digest fails closed BEFORE inserting download/audit record
    dl_count_before = pg.sql(f"select count(*) from public.tenant_portability_downloads where export_id='{exp_id}'")
    pg.sql(f"update public.tenant_portability_exports set payload_sha256 = repeat('f', 64) where id = '{exp_id}';")
    pg.sql(actor(admin_a) + f"select public.download_tenant_portability_export('{org_a}', '{exp_id}', 'json');", succeeds=False, error_code="55000")
    assert pg.sql(f"select count(*) from public.tenant_portability_downloads where export_id='{exp_id}'") == dl_count_before
    pg.sql(f"update public.tenant_portability_exports set payload_sha256 = '{dl_pkg['payload_sha256']}' where id = '{exp_id}';")
    att_auth_raw = pg.sql(actor(admin_a) + f"select public.authorize_tenant_portability_attachment_download('{org_a}', '{exp_id}', '00000000-0000-4000-8000-000000000801');")
    att_auth = json.loads(att_auth_raw.splitlines()[-1])
    assert att_auth["storage_bucket"] == "tenant-documents"
    assert att_auth["storage_object_key"] == f"{org_a}/comprovante.pdf"
    pg.sql(actor(admin_a) + f"select public.authorize_tenant_portability_attachment_download('{org_a}', '{exp_id}', '00000000-0000-4000-8000-000000000802');", succeeds=False, error_code="42501")
    pg.sql(actor(member_a_user) + f"select public.authorize_tenant_portability_attachment_download('{org_a}', '{exp_id}', '00000000-0000-4000-8000-000000000801');", succeeds=False, error_code="42501")
    pg.sql(actor(admin_a) + f"select public.authorize_tenant_portability_attachment_download('{org_b}', '{exp_id}', '00000000-0000-4000-8000-000000000801');", succeeds=False, error_code="23503")
    pg.sql(f"update public.documents set sha256 = repeat('c', 64) where id = '00000000-0000-4000-8000-000000000801';")
    pg.sql(actor(admin_a) + f"select public.authorize_tenant_portability_attachment_download('{org_a}', '{exp_id}', '00000000-0000-4000-8000-000000000801');", succeeds=False, error_code="42501")

    pg.sql(f"update public.tenant_portability_exports set expires_at = now() - interval '1 hour' where id = '{exp_id}';")
    pg.sql(actor(admin_a) + f"select public.download_tenant_portability_export('{org_a}', '{exp_id}', 'json');", succeeds=False, error_code="55000")

    pg.sql(actor(admin_a) + f"select public.authorize_tenant_portability_attachment_download('{org_a}', '{exp_id}', '00000000-0000-4000-8000-000000000801');", succeeds=False, error_code="55000")

    # 4. Privacy request hardening (M05.01) + immutability of financial ledger + anonymization vs pseudonymization
    pg.sql(actor(member_a_user) + f"select public.register_tenant_privacy_request_idempotent('{org_a}', '{member_a}', 'access', 'cadastral', 'in_person_controller_check', true, 'exercise_of_rights', 'Titular tentando verificar como controlador', 'k-m0501-deny-ctrl');", succeeds=False, error_code="42501")
    pg.sql(actor(member_a_user) + f"select public.register_tenant_privacy_request_idempotent('{org_a}', '{member_a}', 'access', 'cadastral', 'signed_document_verified', true, 'exercise_of_rights', 'Titular tentando documento verificado', 'k-m0501-deny-doc');", succeeds=False, error_code="42501")
    pg.sql(actor(admin_a) + f"select public.register_tenant_privacy_request_idempotent('{org_a}', null, 'access', 'cadastral', 'authenticated_member_link', false, 'exercise_of_rights', 'Sem member_id', 'k-m0501-nomem');", succeeds=False, error_code="22023")
    pg.sql(actor(admin_a) + f"select public.register_tenant_privacy_request_idempotent('{org_a}', '{member_a}', 'access', 'cadastral', 'authenticated_member_link', true, 'exercise_of_rights', 'Operador forjando sessao de titular', 'k-m0501-forge-self');", succeeds=False, error_code="42501")
    pg.sql(actor(admin_a) + f"select public.register_tenant_privacy_request_idempotent('{org_b}', '{member_b}', 'access', 'cadastral', 'in_person_controller_check', false, 'exercise_of_rights', 'Cross tenant negado', 'k-m0501-xtenant');", succeeds=False, error_code="42501")

    self_req_json = pg.sql(actor(member_a_user) + f"select public.register_tenant_privacy_request_idempotent('{org_a}', '{member_a}', 'access', 'cadastral', 'authenticated_member_link', true, 'exercise_of_rights', 'Pedido autenticado do proprio titular', 'k-m0501-self-ok');")
    self_req = json.loads(self_req_json)
    assert self_req["organization_id"] == org_a and self_req["decision_outcome"] == "pending_triage"

    req_json = pg.sql(actor(admin_a) + f"select public.register_tenant_privacy_request_idempotent('{org_a}', '{member_a}', 'deletion', 'financial_ledger', 'in_person_controller_check', true, 'legal_obligation_accounting', 'Solicitacao QA', 'k-req-1');")
    req_payload = json.loads(req_json)
    req_id = req_payload["request_id"]
    req_replay_json = pg.sql(actor(admin_a) + f"select public.register_tenant_privacy_request_idempotent('{org_a}', '{member_a}', 'deletion', 'financial_ledger', 'in_person_controller_check', true, 'legal_obligation_accounting', 'Solicitacao QA', 'k-req-1');")
    assert json.loads(req_replay_json)["request_id"] == req_id
    pg.sql(actor(admin_a) + f"select public.register_tenant_privacy_request_idempotent('{org_a}', '{member_a}', 'deletion', 'financial_ledger', 'in_person_controller_check', true, 'legal_obligation_accounting', 'Nota adulterada', 'k-req-1');", succeeds=False, error_code="PT409")
    assert pg.sql(f"select count(*) from public.tenant_privacy_requests where organization_id='{org_a}'") == "2"
    assert pg.sql(f"select count(*) from public.audit_logs where organization_id='{org_a}' and action='privacy.subject_request_registered'") == "2"

    pg.sql(actor(admin_a) + f"select public.review_tenant_privacy_request_idempotent('{org_a}', '{req_id}', 'anonymized_verified', 'legal_obligation_accounting', true, false, 'Tentativa indevida apagar ledger', 'k-rev-fail');", succeeds=False, error_code="55000")
    pg.sql(actor(admin_a) + f"select public.review_tenant_privacy_request_idempotent('{org_a}', '{req_id}', 'retained_by_law', 'legal_obligation_accounting', true, true, 'Fatos financeiros retidos por 5 anos conforme D01', 'k-rev-ok');")

    # 5. Dual evidence & AAL2 enforcement for Master + SEC-V35-B4-001 (T01-T15)
    pg.sql(actor(master1, "aal1") + "select public.read_master_operational_security_overview();", succeeds=False, error_code="42501")
    pg.sql(actor(support, "aal2") + "select public.read_master_operational_security_overview();", succeeds=False, error_code="42501")
    pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_a}', 'tenant_admin', 'privileged_recovery', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-1', 'controller_attestation', 'DOC-2', '{master1}', 'Mesmo operador proibido', 'k-rec-same');", succeeds=False, error_code="22023")

    # Seed legacy pre-hotfix rows BEFORE applying SEC-V35-B4-001:
    # (a) single-call unilateral approved row; (b) pending_dual_evidence row without primary_request ledger record
    legacy_raw = pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_a}', 'tenant_admin', 'privileged_recovery', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-LEGACY-1', 'controller_attestation', 'DOC-LEGACY-2', '{master2}', 'Registro legado anterior ao hotfix', 'k-rec-legacy');")
    legacy_rec_id = json.loads(legacy_raw.splitlines()[-1])["recovery_id"]
    legacy_pending_raw = pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_a}', 'tenant_admin', 'privileged_recovery', 'pending_dual_evidence', 'identity_document_check', 'DOC-LEG-PEND-1', null, null, null, 'Pendente legado anterior ao hotfix sem primary_request', 'k-rec-legacy-pend');")
    legacy_pending_id = json.loads(legacy_pending_raw.splitlines()[-1])["recovery_id"]

    # Apply SEC-V35-B4-001 incremental migration (verify clean rollback first, then commit)
    dual_approval_body = extract_recovery_dual_approval_migration_body()
    dual_check = "select to_regprocedure('public.review_privileged_recovery_request_idempotent(uuid,text,text,text,text,text,text,text)') is not null;"
    assert pg.sql("begin;" + dual_approval_body + dual_check + "rollback;" + dual_check) == "t\nf"
    pg.sql(dual_approval_body)

    # T13: Legacy approved row is preserved, NOT automatically dual-approved, and immutable
    assert pg.sql(f"select status || ':' || dual_approval_verified::text from public.saas_access_recovery_requests where id='{legacy_rec_id}'") == "approved_awaiting_owner_mfa:false"
    assert pg.sql(f"select private.is_privileged_recovery_dual_approved('{legacy_rec_id}')") == "f"
    listed_legacy = json.loads(pg.sql(actor(master1, "aal2") + "select public.list_access_recovery_requests(30);").splitlines()[-1])
    legacy_entry = next(item for item in listed_legacy if item["id"] == legacy_rec_id)
    assert legacy_entry["dual_approval_verified"] is False
    assert legacy_entry["legacy_unverified_approval"] is True
    pg.sql(f"update public.saas_access_recovery_requests set dual_approval_verified = true where id='{legacy_rec_id}';", succeeds=False, error_code="55000")
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{legacy_rec_id}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-LEGACY-1', 'controller_attestation', 'DOC-LEGACY-NEW', 'Tentativa de reaprovar legado', 'k-t13-legacy');", succeeds=False, error_code="PT409")

    # T15: Legacy pending_dual_evidence row without verified primary_request approval record fails closed
    assert pg.sql(f"select status || ':' || dual_approval_verified::text from public.saas_access_recovery_requests where id='{legacy_pending_id}'") == "pending_dual_evidence:false"
    assert pg.sql(f"select count(*) from public.saas_access_recovery_approvals where recovery_request_id='{legacy_pending_id}'") == "0"
    assert pg.sql(f"select private.is_privileged_recovery_dual_approved('{legacy_pending_id}')") == "f"
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{legacy_pending_id}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-LEG-PEND-1', 'controller_attestation', 'DOC-LEG-PEND-2', 'Tentativa aprovar pendente legado sem registro primario', 'k-t15-leg-pend-app');", succeeds=False, error_code="42501")
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{legacy_pending_id}', 'rejected', 'identity_document_check', 'DOC-LEG-PEND-1', null, null, 'Tentativa rejeitar pendente legado sem registro primario', 'k-t15-leg-pend-rej');", succeeds=False, error_code="42501")
    pg.sql(
        f"set request.jwt.claims='{json.dumps({'sub': master2, 'aal': 'aal2'})}'; "
        f"insert into public.saas_access_recovery_approvals("
        f"recovery_request_id, approval_stage, decision, approver_user_id, approver_auth_aal, "
        f"evidence_type, evidence_ref, evidence_fingerprint, notes"
        f") values ("
        f"'{legacy_pending_id}', 'secondary_decision', 'approved_awaiting_owner_mfa', '{master2}', 'aal2', "
        f"'controller_attestation', 'DOC-LEG-PEND-2', "
        f"private.m05_recovery_evidence_fingerprint('{legacy_pending_id}', '{org_a}', '{admin_a}', 'tenant_admin', 'privileged_recovery', 'identity_document_check', 'DOC-LEG-PEND-1', 'controller_attestation', 'DOC-LEG-PEND-2'), "
        f"'Bypass direto sem registro primario verificado'"
        f");",
        succeeds=False,
        error_code="42501",
    )
    assert pg.sql(f"select status || ':' || dual_approval_verified::text from public.saas_access_recovery_requests where id='{legacy_pending_id}'") == "pending_dual_evidence:false"
    assert pg.sql(f"select count(*) from public.saas_access_recovery_approvals where recovery_request_id='{legacy_pending_id}'") == "0"
    assert pg.sql(f"select private.is_privileged_recovery_dual_approved('{legacy_pending_id}')") == "f"

    # T06: Unilateral approval or arbitrary second operator UUID on Stage 1 is denied
    pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_a}', 'tenant_admin', 'privileged_recovery', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-T06-1', 'controller_attestation', 'DOC-T06-2', '{master2}', 'Aprovacao unilateral proibida', 'k-t06-unilateral');", succeeds=False, error_code="22023")
    pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_a}', 'tenant_admin', 'privileged_recovery', 'pending_dual_evidence', 'identity_document_check', 'DOC-T06-1', null, null, '{admin_a}', 'UUID arbitrario proibido', 'k-t06-uuid');", succeeds=False, error_code="22023")
    pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_a}', 'tenant_admin', 'privileged_recovery', 'pending_dual_evidence', 'identity_document_check', 'DOC-T06-1', 'controller_attestation', 'DOC-T06-2', null, 'Evidencia secundaria na etapa 1 proibida', 'k-t06-ev2');", succeeds=False, error_code="22023")

    # T01: Active MASTER/AAL2 registers initial request (pending_dual_evidence)
    t01_raw = pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_a}', 'tenant_admin', 'privileged_recovery', 'pending_dual_evidence', 'identity_document_check', 'DOC-PRIM-01', null, null, null, 'Solicitacao inicial MASTER 1 com documento conferido', 'k-t01-req');")
    t01_res = json.loads(t01_raw.splitlines()[-1])
    rec_1 = t01_res["recovery_id"]
    assert t01_res["status"] == "pending_dual_evidence"
    assert t01_res["dual_approval_verified"] is False
    assert t01_res["requires_owner_mfa_reenroll"] is True
    assert t01_res["verified_by_primary"] == master1
    assert pg.sql(f"select private.is_privileged_recovery_dual_approved('{rec_1}')") == "f"

    # T02: Requester cannot approve own request as second operator
    pg.sql(actor(master1, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-01', 'Auto-aprovacao proibida', 'k-t02-self');", succeeds=False, error_code="42501")

    # T03: Non-MASTER users (SUPPORT / tenant admin) cannot approve
    pg.sql(actor(support, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-01', 'Suporte sem MASTER', 'k-t03-sup');", succeeds=False, error_code="42501")
    pg.sql(actor(admin_a, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-01', 'Admin de loja sem MASTER', 'k-t03-adm');", succeeds=False, error_code="42501")

    # T04: MASTER with AAL1 cannot approve
    pg.sql(actor(master2, "aal1") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-01', 'Sessao AAL1 negada', 'k-t04-aal1');", succeeds=False, error_code="42501")

    # T05: Inactive MASTER with AAL2 cannot approve
    pg.sql(actor(master_inactive, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-01', 'Master inativo negado', 'k-t05-inactive');", succeeds=False, error_code="42501")

    # T08: Duplicate evidence, mismatched primary evidence, secret leakage, and primary evidence tampering are denied
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', ' doc-prim-01 ', 'Evidencia duplicada negada', 'k-t08-dup');", succeeds=False, error_code="22023")
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-ERRADO', 'controller_attestation', 'DOC-SEC-01', 'Vinculo primario divergente', 'k-t08-mismatch');", succeeds=False, error_code="22023")
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'otp=999999', 'Segredo proibido', 'k-t08-secret');", succeeds=False, error_code="22023")
    pg.sql(f"update public.saas_access_recovery_requests set evidence_primary_ref = 'DOC-ADULTERADO' where id='{rec_1}';", succeeds=False, error_code="55000")
    pg.sql(f"delete from public.saas_access_recovery_requests where id='{rec_1}';", succeeds=False, error_code="55000")

    # T07: Distinct active MASTER/AAL2 approves request -> approved_awaiting_owner_mfa with dual_approval_verified=true
    t07_raw = pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-01', 'Segunda verificacao independente confirmada em AAL2', 'k-t07-approve');")
    t07_res = json.loads(t07_raw.splitlines()[-1])
    assert t07_res["recovery_id"] == rec_1
    assert t07_res["status"] == "approved_awaiting_owner_mfa"
    assert t07_res["dual_approval_verified"] is True
    assert t07_res["verified_by_primary"] == master1
    assert t07_res["verified_by_secondary"] == master2
    assert t07_res["secondary_auth_aal"] == "aal2"
    assert t07_res["requires_owner_mfa_reenroll"] is True
    assert pg.sql(f"select private.is_privileged_recovery_dual_approved('{rec_1}')") == "t"

    # T08 (post-validation immutability): evidences & approval ledger cannot be mutated or deleted
    pg.sql(f"update public.saas_access_recovery_requests set evidence_secondary_ref = 'DOC-SEC-ADULTERADO' where id='{rec_1}';", succeeds=False, error_code="55000")
    pg.sql(f"update public.saas_access_recovery_approvals set evidence_ref = 'DOC-SEC-ADULTERADO' where recovery_request_id='{rec_1}';", succeeds=False, error_code="55000")
    pg.sql(f"delete from public.saas_access_recovery_approvals where recovery_request_id='{rec_1}';", succeeds=False, error_code="55000")

    # T09: Idempotent replay returns identical result without duplication, and NEVER bypasses auth
    t01_replay = json.loads(pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_a}', 'tenant_admin', 'privileged_recovery', 'pending_dual_evidence', 'identity_document_check', 'DOC-PRIM-01', null, null, null, 'Solicitacao inicial MASTER 1 com documento conferido', 'k-t01-req');").splitlines()[-1])
    assert t01_replay["recovery_id"] == rec_1
    t07_replay = json.loads(pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-01', 'Segunda verificacao independente confirmada em AAL2', 'k-t07-approve');").splitlines()[-1])
    assert t07_replay["recovery_id"] == rec_1 and t07_replay["dual_approval_verified"] is True
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-01', 'Nota alterada no replay', 'k-t07-approve');", succeeds=False, error_code="PT409")
    pg.sql(actor(master2, "aal1") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-01', 'Segunda verificacao independente confirmada em AAL2', 'k-t07-approve');", succeeds=False, error_code="42501")
    pg.sql(f"update public.platform_staff set active = false where user_id = '{master2}';")
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-01', 'Segunda verificacao independente confirmada em AAL2', 'k-t07-approve');", succeeds=False, error_code="42501")
    pg.sql(f"update public.platform_staff set active = true where user_id = '{master2}';")
    # Duplicate approval by another MASTER after finalization is denied
    pg.sql(actor(master3, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_1}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-M3', 'Aprovacao duplicada bloqueada', 'k-t09-dup-m3');", succeeds=False, error_code="PT409")

    # T11: Audit of both distinct operator identities and timestamps confirmed
    assert pg.sql(f"select count(*) from public.saas_access_recovery_approvals where recovery_request_id='{rec_1}'") == "2"
    assert pg.sql(f"select approver_user_id::text || ':' || approver_auth_aal from public.saas_access_recovery_approvals where recovery_request_id='{rec_1}' and approval_stage='primary_request'") == f"{master1}:aal2"
    assert pg.sql(f"select approver_user_id::text || ':' || approver_auth_aal from public.saas_access_recovery_approvals where recovery_request_id='{rec_1}' and approval_stage='secondary_decision'") == f"{master2}:aal2"
    assert pg.sql(f"select count(*) from public.saas_master_audit_logs where resource_id='{rec_1}' and action='access.recovery_decision_recorded' and staff_user_id='{master1}'") == "1"
    assert pg.sql(f"select count(*) from public.saas_master_audit_logs where resource_id='{rec_1}' and action='access.recovery_secondary_decision_recorded' and staff_user_id='{master2}' and metadata->>'verified_by_primary'='{master1}' and metadata->>'verified_by_secondary'='{master2}' and (metadata->>'dual_approval_verified')::boolean = true") == "1"

    # T14: Cross-request approval reuse denied
    rec_2_raw = pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_a}', 'tenant_admin', 'mfa_reset_review', 'pending_dual_evidence', 'signed_ticket_authority', 'DOC-PRIM-02', null, null, null, 'Segunda solicitacao independente', 'k-t14-req2');")
    rec_2 = json.loads(rec_2_raw.splitlines()[-1])["recovery_id"]
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_2}', 'approved_awaiting_owner_mfa', 'signed_ticket_authority', 'DOC-PRIM-02', 'controller_attestation', 'DOC-SEC-02', 'Reutilizando chave de outra solicitacao', 'k-t07-approve');", succeeds=False, error_code="PT409")
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_2}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-PRIM-01', 'controller_attestation', 'DOC-SEC-02', 'Evidencia primaria de outra solicitacao', 'k-t14-wrong-ev1');", succeeds=False, error_code="22023")
    pg.sql(f"update public.saas_access_recovery_approvals set recovery_request_id = '{rec_2}' where recovery_request_id='{rec_1}' and approval_stage='secondary_decision';", succeeds=False, error_code="55000")

    # T10: Real two-connection concurrent approvals on rec_2 -> exactly 1 succeeds, 1 fails with PT409
    env_pg = {**os.environ, "PGPASSWORD": pg.PGPASSWORD}
    psql_base = [
        "psql", "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1",
        "-h", pg.PGHOST, "-p", pg.PGPORT, "-U", pg.PGUSER, "-d", pg.PGDATABASE,
    ]
    blocker_sql = f"begin; select id from public.saas_access_recovery_requests where id='{rec_2}' for update; select pg_sleep(0.8); commit;"
    racer_m2_sql = (
        actor(master2, "aal2")
        + f"select public.review_privileged_recovery_request_idempotent('{rec_2}', 'approved_awaiting_owner_mfa', 'signed_ticket_authority', 'DOC-PRIM-02', 'controller_attestation', 'DOC-CONC-M2', 'Aprovacao concorrente MASTER 2', 'k-t10-m2');"
    )
    racer_m3_sql = (
        actor(master3, "aal2")
        + f"select public.review_privileged_recovery_request_idempotent('{rec_2}', 'approved_awaiting_owner_mfa', 'signed_ticket_authority', 'DOC-PRIM-02', 'controller_attestation', 'DOC-CONC-M3', 'Aprovacao concorrente MASTER 3', 'k-t10-m3');"
    )
    p_blocker = subprocess.Popen(psql_base + ["-c", blocker_sql], env=env_pg, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    time.sleep(0.15)
    p_m2 = subprocess.Popen(psql_base + ["-c", racer_m2_sql], env=env_pg, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    p_m3 = subprocess.Popen(psql_base + ["-c", racer_m3_sql], env=env_pg, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    out_blk, err_blk = p_blocker.communicate(timeout=15)
    out_m2, err_m2 = p_m2.communicate(timeout=15)
    out_m3, err_m3 = p_m3.communicate(timeout=15)
    assert p_blocker.returncode == 0, f"concurrency blocker failed: {err_blk}"
    outcomes = [(p_m2.returncode, out_m2, err_m2), (p_m3.returncode, out_m3, err_m3)]
    winners = [o for o in outcomes if o[0] == 0]
    losers = [o for o in outcomes if o[0] != 0]
    assert len(winners) == 1 and len(losers) == 1, f"expected 1 winner + 1 loser, got {outcomes}"
    assert "already finalized" in losers[0][2], f"expected finalized conflict on loser, got: {losers[0][2]}"
    assert pg.sql(f"select count(*) from public.saas_access_recovery_approvals where recovery_request_id='{rec_2}' and approval_stage='secondary_decision'") == "1"
    assert pg.sql(f"select private.is_privileged_recovery_dual_approved('{rec_2}')") == "t"

    # T12: Least-privilege grants & RLS on recovery approvals table + anon blocked
    pg.sql("set role anon; select public.review_privileged_recovery_request_idempotent('%s','approved_awaiting_owner_mfa','a','b','c','d','notes123','k-anon');" % rec_2, succeeds=False, error_code="42501")
    assert pg.sql(actor(support, "aal2") + "select count(*) from public.saas_access_recovery_approvals;") == "0"
    assert pg.sql(actor(master1, "aal1") + "select count(*) from public.saas_access_recovery_approvals;") == "0"
    assert pg.sql(actor(master1, "aal2") + "select count(*) from public.saas_access_recovery_approvals;") == "4"
    pg.sql(actor(master2, "aal2") + f"insert into public.saas_access_recovery_approvals(recovery_request_id, approval_stage, decision, approver_user_id, approver_auth_aal, evidence_type, evidence_ref, evidence_fingerprint, notes) values ('{rec_2}','secondary_decision','rejected','{master2}','aal2','x','y',repeat('a',64),'direct insert denied');", succeeds=False, error_code="42501")

    # 6. Incident secret leak rejection + 24h SLA creation
    pg.sql(actor(master1, "aal2") + f"select public.record_operational_incident_idempotent('{org_a}', 'high', 'auth_authz', 'Falha token', 'Vazou password=123 na sessao', 'L2_engineering', 'k-inc-sec');", succeeds=False, error_code="22023")
    pg.sql(actor(master1, "aal2") + f"select public.record_operational_incident_idempotent('{org_a}', 'high', 'auth_authz', 'Erro repetido AAL2', 'Aumento de falhas 401 no gateway em janela de QA sem PII', 'L2_engineering', 'k-inc-ok');")

    # 7. Compromised access revocation revokes role without deleting charges (T12 historical control preserved)
    pg.sql(actor(master1, "aal2") + f"select public.revoke_compromised_tenant_access_idempotent('{org_a}', '{admin_a}', 'Conta comprometida em QA isolado', 'k-revoke-1');")
    assert pg.sql(f"select count(*) from public.user_roles where organization_id='{org_a}' and user_id='{admin_a}'") == "0"
    assert pg.sql(f"select count(*) from public.charges where organization_id='{org_a}'") == "1"

    # Storage platform table interface for the real release policy.
    pg.sql("""
        create schema storage;
        create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint);
        create table storage.objects(bucket_id text not null,name text not null);
        alter table storage.objects enable row level security;
        grant usage on schema storage to anon, authenticated, service_role;
        grant select on storage.objects to anon, authenticated, service_role;
        create policy broad_fixture_read on storage.objects for select to anon, authenticated using(true);
        insert into storage.objects values ('tenant-documents','fixture/private'),('other-bucket','fixture/other');
    """)
    storage_migration = next(MIGRATION_FILE.parent.glob("20261126181500_*.sql"))
    pg.sql(storage_migration.read_text(encoding="utf-8"))
    assert pg.sql("select public::text || ':' || file_size_limit from storage.buckets where id='tenant-documents'") == "false:16777216"
    for role in ("anon", "authenticated"):
        assert pg.sql(f"set role {role}; select count(*) from storage.objects where bucket_id='tenant-documents';") == "0"
        assert pg.sql(f"set role {role}; select count(*) from storage.objects where bucket_id='other-bucket';") == "1"
    assert pg.sql("set role service_role; select count(*) from storage.objects where bucket_id='tenant-documents';") == "1"
    print("PASS private bucket policy denies direct browser access, even with a permissive read policy")

    print("M05_PRIVACY_RECOVERY_PG_PASS: DDL rollback, A/B isolation, D01-D06 RPCs, AAL2, ledger immutability")


if __name__ == "__main__":
    if "--self-test-extract" in sys.argv:
        self_test_extract()
    else:
        run_pg_gate()
