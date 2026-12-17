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
MFA_ENROLLMENT_MIGRATION_FILE = Path(__file__).resolve().parents[1] / "supabase/migrations/20261216120000_v35_m05_mfa_enrollment_governance.sql"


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


def extract_mfa_enrollment_migration_body() -> str:
    return _extract_begin_commit_body(
        MFA_ENROLLMENT_MIGRATION_FILE,
        "SEC-V35-MFA-ENROLL-001 MFA enrollment governance migration",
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
    mfa_enroll_body = extract_mfa_enrollment_migration_body()
    mfa_enroll_tokens = [
        "create table if not exists public.mfa_enrollment_authorizations",
        "create table if not exists public.tenant_privileged_mfa_states",
        "mfa_enrollment_status",
        "mfa_authorized_factor_id",
        "operational_purpose",
        "legacy_unclassified",
        "expected_old_factor_ids",
        "with latest_verified_totp as",
        "create or replace function private.guard_saas_access_recovery_operational_purpose",
        "create or replace function private.current_auth_session_id",
        "create or replace function private.has_verified_authorized_mfa_session",
        "create or replace function private.verify_enrollment_factor_and_session",
        "create or replace function private.tenant_user_mfa_gate_satisfied",
        "create or replace function private.recovery_mfa_eligibility",
        "create or replace function private.is_platform_staff",
        "create or replace function private.has_active_support_session",
        "create or replace function private.belongs_to_org",
        "create or replace function private.has_permission",
        "create or replace function private.is_tenant_user",
        "create or replace function public.claim_onboarding_invite",
        "create or replace function public.list_platform_support_staff",
        "create or replace function private.guard_mfa_enrollment_authorizations",
        "create or replace function private.guard_platform_staff_mfa_transitions",
        "create or replace function private.guard_tenant_privileged_mfa_states",
        "create or replace function public.read_my_mfa_enrollment_status",
        "create or replace function public.provision_platform_staff_idempotent",
        "create or replace function public.list_platform_staff_mfa_governance",
        "create or replace function public.authorize_mfa_enrollment_idempotent",
        "create or replace function public.authorize_mfa_recovery_factor_reset",
        "create or replace function public.claim_mfa_recovery_factor_reset",
        "create or replace function public.verify_mfa_recovery_factor_reset_claim",
        "create or replace function public.finish_mfa_recovery_factor_reset",
        "create or replace function public.reconcile_mfa_recovery_factor_reset_idempotent",
        "create or replace function public.revoke_mfa_enrollment_authorization_idempotent",
        "create or replace function public.complete_my_mfa_enrollment_idempotent",
        "create or replace function public.list_mfa_enrollment_authorizations",
        "cannot downgrade platform staff MFA status back to pending_initial_enrollment",
        "new platform staff accounts must start in pending_initial_enrollment status",
        "old verified MFA factors must be administratively removed before completing recovery",
        "unclassified_historical_record",
        "multi_org_identity_blocked",
        "deleted factor ids outside authorized expected_old_factor_ids scope",
    ]
    missing_mfa = [tok for tok in mfa_enroll_tokens if tok not in mfa_enroll_body]
    if missing_mfa:
        raise AssertionError(f"Missing required SEC-V35-MFA-ENROLL-001 rules in migration: {missing_mfa}")
    # R1-01 regression guard: UPDATE ... FROM LATERAL referencing target alias is invalid PostgreSQL SQL
    if "from lateral (" in mfa_enroll_body.lower():
        raise AssertionError("R1-01 violation: invalid UPDATE ... FROM LATERAL found in MFA enrollment migration")
    selective_sql = Path(__file__).resolve().parents[1] / "scripts/v35_m05_single_tenant_recovery_check.sql"
    assert selective_sql.is_file() and "ANTI-REINTRODUCTION FAILED" in selective_sql.read_text(encoding="utf-8")
    print(f"M05_SELF_TEST_EXTRACT_PASS: {len(required_objects)} objects + M05.01 + portability integrity + SEC-V35-B4-001 dual approval + SEC-V35-MFA-ENROLL-001 (R2) verified cleanly")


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
        create table auth.mfa_factors (
          id uuid primary key,
          user_id uuid not null references auth.users(id),
          friendly_name text,
          factor_type text not null,
          status text not null,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
        );
        create table auth.sessions (
          id uuid primary key,
          user_id uuid not null references auth.users(id),
          aal text,
          factor_id uuid,
          not_after timestamptz,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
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

    default_sessions: dict[str, str] = {}

    def actor(user: str, aal: str = "aal2", session_id: str | None = None) -> str:
        claims: dict[str, str] = {"sub": user, "aal": aal}
        sid = session_id if session_id is not None else (default_sessions.get(user) if aal == "aal2" else None)
        if sid:
            claims["session_id"] = sid
        return f"set role authenticated; set request.jwt.claims='{json.dumps(claims)}';"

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

    # 5B. SEC-V35-MFA-ENROLL-001-R1 (ADR-0058) — MFA-01..MFA-08 Server-side Governance (T16-T25)
    # Seed real Supabase-Auth-shaped verified factors & AAL2 sessions for existing legitimate staff
    # BEFORE applying the migration so reconciliation (MFA-01) preserves them and keeps unverified staff locked.
    staff_unverified = "00000000-0000-4000-8000-000000000017"
    master_new = "00000000-0000-4000-8000-000000000016"
    staff_recreate = "00000000-0000-4000-8000-000000000018"

    factor_m1 = "00000000-0000-4000-8000-000000008001"
    factor_m2 = "00000000-0000-4000-8000-000000008002"
    factor_m3_old = "00000000-0000-4000-8000-000000008003"
    factor_sup = "00000000-0000-4000-8000-000000008004"
    factor_recreate_old = "00000000-0000-4000-8000-000000008005"

    sess_m1 = "00000000-0000-4000-8000-000000007001"
    sess_m2 = "00000000-0000-4000-8000-000000007002"
    sess_m3_old = "00000000-0000-4000-8000-000000007003"
    sess_sup = "00000000-0000-4000-8000-000000007004"

    factor_init = "00000000-0000-4000-8000-000000009001"
    sess_init = "00000000-0000-4000-8000-000000007101"
    factor_rogue = "00000000-0000-4000-8000-000000009099"
    sess_rogue = "00000000-0000-4000-8000-000000007199"
    factor_unverified = "00000000-0000-4000-8000-000000009098"
    factor_phone = "00000000-0000-4000-8000-000000009097"
    factor_rec_m3 = "00000000-0000-4000-8000-000000009002"
    sess_m3_new = "00000000-0000-4000-8000-000000007102"
    factor_conc_a = "00000000-0000-4000-8000-000000009003"
    sess_conc_a = "00000000-0000-4000-8000-000000007103"
    factor_conc_b = "00000000-0000-4000-8000-000000009004"
    sess_conc_b = "00000000-0000-4000-8000-000000007104"
    sess_expired = "00000000-0000-4000-8000-000000007198"

    pg.sql(
        f"""
        insert into auth.users(id) values ('{staff_unverified}'), ('{staff_recreate}');
        insert into public.platform_staff(user_id, role, active) values
          ('{staff_unverified}', 'SUPPORT', true),
          ('{staff_recreate}', 'SUPPORT', true);
        insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at) values
          ('{factor_m1}', '{master1}', 'Master 1 TOTP', 'totp', 'verified', now() - interval '10 days'),
          ('{factor_m2}', '{master2}', 'Master 2 TOTP', 'totp', 'verified', now() - interval '10 days'),
          ('{factor_m3_old}', '{master3}', 'Master 3 Old TOTP', 'totp', 'verified', now() - interval '10 days'),
          ('{factor_sup}', '{support}', 'Support TOTP', 'totp', 'verified', now() - interval '10 days'),
          ('{factor_recreate_old}', '{staff_recreate}', 'Recreate TOTP', 'totp', 'verified', now() - interval '10 days');
        insert into auth.sessions(id, user_id, aal, factor_id, not_after) values
          ('{sess_m1}', '{master1}', 'aal2', '{factor_m1}', now() + interval '4 hours'),
          ('{sess_m2}', '{master2}', 'aal2', '{factor_m2}', now() + interval '4 hours'),
          ('{sess_m3_old}', '{master3}', 'aal2', '{factor_m3_old}', now() + interval '4 hours'),
          ('{sess_sup}', '{support}', 'aal2', '{factor_sup}', now() + interval '4 hours');
        """
    )
    default_sessions.update({
        master1: sess_m1,
        master2: sess_m2,
        master3: sess_m3_old,
        support: sess_sup,
    })

    mfa_enroll_body = extract_mfa_enrollment_migration_body()
    mfa_enroll_check = "select to_regprocedure('public.complete_my_mfa_enrollment_idempotent(uuid,uuid,text)') is not null;"
    assert pg.sql("begin;" + mfa_enroll_body + mfa_enroll_check + "rollback;" + mfa_enroll_check) == "t\nf"
    pg.sql(mfa_enroll_body)

    # T16 (MFA-01): Reconciliation preserves existing verified MASTER accounts & keeps unverified staff pending;
    # default on new INSERT is pending_initial_enrollment; direct INSERT as enrolled blocked; spoofed user_metadata ignored.
    assert pg.sql(f"select mfa_enrollment_status || ':' || coalesce(mfa_authorized_factor_id::text,'null') from public.platform_staff where user_id='{master1}'") == f"enrolled:{factor_m1}"
    assert pg.sql(f"select mfa_enrollment_status || ':' || coalesce(mfa_authorized_factor_id::text,'null') from public.platform_staff where user_id='{master2}'") == f"enrolled:{factor_m2}"
    assert pg.sql(f"select mfa_enrollment_status || ':' || coalesce(mfa_authorized_factor_id::text,'null') from public.platform_staff where user_id='{staff_unverified}'") == "pending_initial_enrollment:null"
    # Existing verified MASTER continues operating cleanly
    pg.sql(actor(master1, "aal2") + "select public.read_master_operational_security_overview();")
    # Unverified staff is excluded from list_platform_support_staff
    sup_list = pg.sql(actor(master1, "aal2") + "select string_agg(user_id::text, ',') from public.list_platform_support_staff();")
    assert staff_unverified not in sup_list and support in sup_list
    # Direct INSERT without explicit status defaults safely to pending_initial_enrollment; direct INSERT as enrolled fails
    pg.sql(f"insert into auth.users(id) values ('{master_new}');")
    pg.sql(
        f"insert into public.platform_staff(user_id, role, active, mfa_enrollment_status, mfa_authorized_factor_id, mfa_enrolled_at) "
        f"values ('{master_new}', 'MASTER', true, 'enrolled', '{factor_m1}', now());",
        succeeds=False,
        error_code="42501",
    )
    # Delete + recreate link for staff_recreate cannot enroll directly or bypass via initial_provisioning (still has verified factor)
    pg.sql(f"delete from public.platform_staff where user_id='{staff_recreate}';")
    pg.sql(f"insert into public.platform_staff(user_id, role, active) values ('{staff_recreate}', 'SUPPORT', true);")
    assert pg.sql(f"select mfa_enrollment_status from public.platform_staff where user_id='{staff_recreate}'") == "pending_initial_enrollment"
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{staff_recreate}','initial_provisioning',null,24,'Tentativa bypass por recriacao de vinculo','k-t16-recreate');", succeeds=False, error_code="42501")
    # Regular tenant user & spoofed user_metadata unaffected; anon denied
    pg.sql(f"update auth.users set raw_user_meta_data = '{{\"role\":\"MASTER\",\"mfa_enrollment_authorized\":true}}'::jsonb where id='{member_a_user}';")
    tenant_mfa = json.loads(pg.sql(actor(member_a_user, "aal1") + "select public.read_my_mfa_enrollment_status();").splitlines()[-1])
    assert tenant_mfa["is_platform_staff"] is False and tenant_mfa["mfa_required"] is False and tenant_mfa["enrollment_authorized"] is False
    pg.sql("set role anon; select public.read_my_mfa_enrollment_status();", succeeds=False, error_code="42501")
    pg.sql(f"set role anon; select public.authorize_mfa_enrollment_idempotent('{master2}','initial_provisioning',null,24,'anon denied','k-mfa-anon');", succeeds=False, error_code="42501")

    # T17 (MFA-01 + MFA-02 + MFA-03 + MFA-06): Governed provisioning -> initial_provisioning -> server-side proof of auth.mfa_factors & auth.sessions -> bound AAL2 access
    prov_res = json.loads(pg.sql(actor(master1, "aal2") + f"select public.provision_platform_staff_idempotent('{master_new}', 'MASTER', 'Provisionamento governado novo MASTER', 'k-t17-prov');").splitlines()[-1])
    assert prov_res["mfa_enrollment_status"] == "pending_initial_enrollment"
    # Even with an AAL2 JWT or service_role claim_onboarding_invite, pending_initial_enrollment MASTER fails closed
    pg.sql(actor(master_new, "aal2") + "select public.read_master_operational_security_overview();", succeeds=False, error_code="42501")
    pg.sql(f"set role service_role; select * from public.claim_onboarding_invite('{org_a}', '{master_new}');", succeeds=False, error_code="42501")
    # Non-MASTER, AAL1 MASTER, and self-authorization denied
    pg.sql(actor(support, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{master_new}','initial_provisioning',null,24,'Suporte negado','k-t17-sup');", succeeds=False, error_code="42501")
    pg.sql(actor(master1, "aal1") + f"select public.authorize_mfa_enrollment_idempotent('{master_new}','initial_provisioning',null,24,'AAL1 negado','k-t17-aal1');", succeeds=False, error_code="42501")
    pg.sql(actor(master_new, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{master_new}','initial_provisioning',null,24,'Auto-autorizacao negada','k-t17-self');", succeeds=False, error_code="42501")
    # Active MASTER/AAL2 lists governance directory & authorizes initial provisioning
    staff_dir = json.loads(pg.sql(actor(master1, "aal2") + "select public.list_platform_staff_mfa_governance(50);").splitlines()[-1])
    assert any(row["user_id"] == master_new and row["mfa_enrollment_status"] == "pending_initial_enrollment" for row in staff_dir)
    init_auth_res = json.loads(pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{master_new}','initial_provisioning',null,24,'Provisionamento inicial MASTER QA','k-t17-auth');").splitlines()[-1])
    init_auth_id = init_auth_res["authorization_id"]
    # MFA-03 negative checks: arbitrary UUID, other user's factor, unverified factor, non-TOTP factor, missing/expired/wrong-factor session ALL REJECTED
    pg.sql(actor(master_new, "aal2", sess_init) + f"select public.complete_my_mfa_enrollment_idempotent('{init_auth_id}','00000000-0000-4000-8000-000000009999','k-t17-fake');", succeeds=False, error_code="42501")
    pg.sql(actor(master_new, "aal2", sess_init) + f"select public.complete_my_mfa_enrollment_idempotent('{init_auth_id}','{factor_m1}','k-t17-other-factor');", succeeds=False, error_code="42501")
    pg.sql(
        f"insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at) values "
        f"('{factor_unverified}', '{master_new}', 'Unverified', 'totp', 'unverified', now()), "
        f"('{factor_phone}', '{master_new}', 'Phone', 'phone', 'verified', now());"
    )
    pg.sql(f"insert into auth.sessions(id, user_id, aal, factor_id, not_after) values ('{sess_expired}', '{master_new}', 'aal2', '{factor_init}', now() - interval '1 minute');")
    pg.sql(actor(master_new, "aal2", sess_expired) + f"select public.complete_my_mfa_enrollment_idempotent('{init_auth_id}','{factor_unverified}','k-t17-unver');", succeeds=False, error_code="42501")
    pg.sql(actor(master_new, "aal2", sess_expired) + f"select public.complete_my_mfa_enrollment_idempotent('{init_auth_id}','{factor_phone}','k-t17-phone');", succeeds=False, error_code="22023")
    # Seed legitimate newly verified TOTP factor (created after authorized_at) + verify expired/missing session rejected first
    pg.sql(f"insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at) values ('{factor_init}', '{master_new}', 'Corsys [auth:{init_auth_id[:8]}]', 'totp', 'verified', now() + interval '1 second');")
    pg.sql(actor(master_new, "aal2") + f"select public.complete_my_mfa_enrollment_idempotent('{init_auth_id}','{factor_init}','k-t17-nosess');", succeeds=False, error_code="42501")
    pg.sql(actor(master_new, "aal2", sess_expired) + f"select public.complete_my_mfa_enrollment_idempotent('{init_auth_id}','{factor_init}','k-t17-expsess');", succeeds=False, error_code="42501")
    # Create valid active AAL2 session bound to factor_init -> AAL1 and cross-user still denied, target AAL2 succeeds!
    pg.sql(f"insert into auth.sessions(id, user_id, aal, factor_id, not_after) values ('{sess_init}', '{master_new}', 'aal2', '{factor_init}', now() + interval '4 hours');")
    pg.sql(actor(master_new, "aal1", sess_init) + f"select public.complete_my_mfa_enrollment_idempotent('{init_auth_id}','{factor_init}','k-t17-aal1-done');", succeeds=False, error_code="42501")
    pg.sql(actor(master2, "aal2", sess_m2) + f"select public.complete_my_mfa_enrollment_idempotent('{init_auth_id}','{factor_init}','k-t17-cross-done');", succeeds=False, error_code="42501")
    init_done = json.loads(pg.sql(actor(master_new, "aal2", sess_init) + f"select public.complete_my_mfa_enrollment_idempotent('{init_auth_id}','{factor_init}','k-t17-done');").splitlines()[-1])
    assert init_done["status"] == "completed" and init_done["completed_auth_aal"] == "aal2" and init_done["completed_session_id"] == sess_init and init_done["staff_mfa_status"] == "enrolled"
    # Idempotent replay verified cleanly
    init_done_replay = json.loads(pg.sql(actor(master_new, "aal2", sess_init) + f"select public.complete_my_mfa_enrollment_idempotent('{init_auth_id}','{factor_init}','k-t17-done');").splitlines()[-1])
    assert init_done_replay["authorization_id"] == init_auth_id
    # Privileged RPC succeeds with bound session, FAILS CLOSED with a rogue/swapped AAL2 factor (MFA-02)!
    pg.sql(actor(master_new, "aal2", sess_init) + "select public.read_master_operational_security_overview();")
    pg.sql(
        f"insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at) values ('{factor_rogue}', '{master_new}', 'Rogue TOTP', 'totp', 'verified', now() + interval '2 seconds');"
        f"insert into auth.sessions(id, user_id, aal, factor_id, not_after) values ('{sess_rogue}', '{master_new}', 'aal2', '{factor_rogue}', now() + interval '4 hours');"
    )
    pg.sql(actor(master_new, "aal2", sess_rogue) + "select public.read_master_operational_security_overview();", succeeds=False, error_code="42501")
    rogue_status = json.loads(pg.sql(actor(master_new, "aal2", sess_rogue) + "select public.read_my_mfa_enrollment_status();").splitlines()[-1])
    assert rogue_status["session_factor_bound"] is False
    # Direct factor swap in platform_staff and downgrade back to pending_initial_enrollment blocked
    pg.sql(f"update public.platform_staff set mfa_authorized_factor_id='{factor_rogue}' where user_id='{master_new}';", succeeds=False, error_code="42501")
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{master_new}','initial_provisioning',null,24,'Reemissao inicial proibida','k-t17-reissue');", succeeds=False, error_code="42501")
    pg.sql(f"update public.platform_staff set mfa_enrollment_status='pending_initial_enrollment', mfa_authorized_factor_id=null, mfa_enrolled_at=null where user_id='{master_new}';", succeeds=False, error_code="55000")

    # T18 (MFA-08 & R1-05): Historical records default to legacy_unclassified (immutable, never promoted to production_recovery),
    # new requests receive deterministic server-side operational_purpose, and ineligible requests are rejected without hardcoded UUIDs.
    assert pg.sql(f"select operational_purpose from public.saas_access_recovery_requests where id='{rec_1}'") == "legacy_unclassified"
    assert pg.sql(f"select operational_purpose from public.saas_access_recovery_requests where id='{legacy_rec_id}'") == "legacy_unclassified"
    assert pg.sql(f"select eligible::text || ':' || coalesce(ineligible_reason,'ok') from private.recovery_mfa_eligibility('{rec_1}')") == "false:unclassified_historical_record"
    pg.sql(f"update public.saas_access_recovery_requests set operational_purpose = 'production_recovery' where id='{rec_1}';", succeeds=False, error_code="55000")
    pg.sql(
        f"insert into public.saas_access_recovery_requests("
        f"organization_id, target_user_id, account_tier, recovery_kind, status, operational_purpose, "
        f"evidence_primary_type, evidence_primary_ref, verified_by_primary, notes"
        f") values ('{org_a}', '{admin_a}', 'tenant_admin', 'mfa_reset_review', 'pending_dual_evidence', 'legacy_unclassified', "
        f"'identity_document_check', 'DOC-DIRECT-LEG', '{master1}', 'Insercao direta como legacy_unclassified bloqueada');",
        succeeds=False,
        error_code="22023",
    )
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{admin_a}','authorized_recovery','{rec_1}',24,'Historico sem classificacao bloqueado','k-t18-unclass');", succeeds=False, error_code="42501")
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{admin_a}','authorized_recovery','{legacy_rec_id}',24,'Legado sem dupla aprovacao bloqueado','k-t18-leg');", succeeds=False, error_code="42501")
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{admin_a}','authorized_recovery','{legacy_pending_id}',24,'Pendente sem aprovacao bloqueado','k-t18-pend');", succeeds=False, error_code="42501")
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{master3}','authorized_recovery','{rec_1}',24,'Cross-user recovery negado','k-t18-xuser');", succeeds=False, error_code="42501")
    # Create dual-approved homologation fixture row -> deterministically classified as qa_homologation_fixture server-side
    # Omitted/invalid purpose and explicit operational purpose with fixture markers must fail closed.
    pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent(null, '{master3}', 'platform_master', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-NOPURPOSE', null, null, null, 'Solicitacao inicial sem finalidade', 'k-t18-no-purpose');", succeeds=False, error_code="22023")
    pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent(null, '{master3}', 'platform_master', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-BADPURPOSE', null, null, null, 'Solicitacao inicial', 'k-t18-bad-purpose', 'legacy_unclassified');", succeeds=False, error_code="22023")
    pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent(null, '{master3}', 'platform_master', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-BADPURPOSE', null, null, null, 'Solicitacao inicial', 'k-t18-revocation-purpose', 'security_revocation');", succeeds=False, error_code="22023")
    pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent(null, '{master3}', 'platform_master', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-H01-FIXTURE', null, null, null, 'Ensaio H01 homologacao ficticio', 'k-t18-qa-as-op', 'production_recovery');", succeeds=False, error_code="22023")
    rec_h01 = json.loads(pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent(null, '{master3}', 'platform_master', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-H01-NEUTRAL', null, null, null, 'Validacao operacional de controle', 'k-t18-h01-s1', 'qa_homologation_fixture');").splitlines()[-1])["recovery_id"]
    assert pg.sql(f"select operational_purpose from public.saas_access_recovery_requests where id='{rec_h01}'") == "qa_homologation_fixture"
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_h01}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-H01-NEUTRAL', 'controller_attestation', 'DOC-H01-SEC', 'Aprovacao ensaio H01 homologacao', 'k-t18-h01-s2');")
    assert pg.sql(f"select eligible::text || ':' || coalesce(ineligible_reason,'ok') from private.recovery_mfa_eligibility('{rec_h01}')") == "false:homologation_fixture"
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{master3}','authorized_recovery','{rec_h01}',24,'Bloqueio de fixture H01','k-t18-h01-auth');", succeeds=False, error_code="42501")
    # Create dual-approved tenant_member row -> ineligible_reason = 'unsupported_account_tier'
    rec_mem = json.loads(pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{member_a_user}', 'tenant_member', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-MEM-1', null, null, null, 'Solicitacao integrante comum', 'k-t18-mem-s1', 'production_recovery');").splitlines()[-1])["recovery_id"]
    assert pg.sql(f"select operational_purpose from public.saas_access_recovery_requests where id='{rec_mem}'") == "production_recovery"
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_mem}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-MEM-1', 'controller_attestation', 'DOC-MEM-2', 'Aprovacao integrante comum', 'k-t18-mem-s2');")
    assert pg.sql(f"select eligible::text || ':' || coalesce(ineligible_reason,'ok') from private.recovery_mfa_eligibility('{rec_mem}')") == "false:unsupported_account_tier"
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{member_a_user}','authorized_recovery','{rec_mem}',24,'Tier nao suportado','k-t18-mem-auth');", succeeds=False, error_code="42501")
    # Create dual-approved row and backdate secondary_verified_at > 72h -> approval_expired
    rec_old = json.loads(pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent(null, '{master3}', 'platform_master', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-OLD-72H-1', null, null, null, 'Solicitacao aprovada vencida', 'k-t18-old-s1', 'production_recovery');").splitlines()[-1])["recovery_id"]
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_old}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-OLD-72H-1', 'controller_attestation', 'DOC-OLD-72H-2', 'Aprovacao valida que vencera 72h', 'k-t18-old-s2');")
    pg.sql(f"alter table public.saas_access_recovery_requests disable trigger saas_access_recovery_requests_security_guard; update public.saas_access_recovery_requests set secondary_verified_at = now() - interval '73 hours' where id='{rec_old}'; alter table public.saas_access_recovery_requests enable trigger saas_access_recovery_requests_security_guard;")
    assert pg.sql(f"select eligible::text || ':' || coalesce(ineligible_reason,'ok') from private.recovery_mfa_eligibility('{rec_old}')") == "false:approval_expired"
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{master3}','authorized_recovery','{rec_old}',24,'Aprovacao expirada bloqueada','k-t18-old-auth');", succeeds=False, error_code="42501")

    # T19 (MFA-04, R1-02 & R1-03): Full MASTER recovery WITH existing lost verified factor -> immutable expected_old_factor_ids snapshot,
    # out-of-scope deletion rejection (42501), claim verification, active lease protection, interrupted in_progress reconciliation, and completion.
    rec_m3 = json.loads(pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent(null, '{master3}', 'platform_master', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-M3-PRIM', null, null, null, 'Perda de autenticador MASTER 3 etapa 1', 'k-t19-s1', 'production_recovery');").splitlines()[-1])["recovery_id"]
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_m3}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-M3-PRIM', 'controller_attestation', 'DOC-M3-SEC', 'Segunda aprovacao independente MASTER 3', 'k-t19-s2');")
    m3_auth_res = json.loads(pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{master3}','authorized_recovery','{rec_m3}',24,'Autorizacao recadastramento MASTER 3','k-t19-auth');").splitlines()[-1])
    m3_auth_id = m3_auth_res["authorization_id"]
    assert m3_auth_res["old_factors_reset_status"] == "pending_admin_reset"
    assert m3_auth_res["expected_old_factor_count"] == 1
    assert pg.sql(f"select mfa_enrollment_status || ':' || coalesce(mfa_authorized_factor_id::text,'null') from public.platform_staff where user_id='{master3}'") == "recovery_pending_reenroll:null"
    # Old AAL2 session immediately blocked while recovery_pending_reenroll
    pg.sql(actor(master3, "aal2", sess_m3_old) + "select public.read_master_operational_security_overview();", succeeds=False, error_code="42501")
    m3_pending_reset = json.loads(pg.sql(actor(master3, "aal1") + "select public.read_my_mfa_enrollment_status();").splitlines()[-1])
    assert m3_pending_reset["old_factors_reset_required"] is True and m3_pending_reset["old_factors_reset_status"] == "pending_admin_reset"
    # Seed new factor & session too early -> completion MUST FAIL until old factor + old session are cleared; factor_rec_m3 is OUT OF SCOPE of expected_old_factor_ids
    pg.sql(
        f"insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at) values ('{factor_rec_m3}', '{master3}', 'New M3 [auth:{m3_auth_id[:8]}]', 'totp', 'verified', now() + interval '1 second');"
        f"insert into auth.sessions(id, user_id, aal, factor_id, not_after) values ('{sess_m3_new}', '{master3}', 'aal2', '{factor_rec_m3}', now() + interval '4 hours');"
    )
    pg.sql(actor(master3, "aal2", sess_m3_new) + f"select public.complete_my_mfa_enrollment_idempotent('{m3_auth_id}','{factor_rec_m3}','k-t19-premature');", succeeds=False, error_code="42501")
    # Self-reset denied; active enrolled MASTER authorizes reset
    pg.sql(actor(master3, "aal2", sess_m3_old) + f"select public.authorize_mfa_recovery_factor_reset('{m3_auth_id}');", succeeds=False, error_code="42501")
    reset_auth = json.loads(pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_recovery_factor_reset('{m3_auth_id}');").splitlines()[-1])
    assert reset_auth["target_user_id"] == master3
    # Claim1 -> verify immutable expected_old_factor_ids excludes factor_rec_m3, verify claim revalidation, test out-of-scope 42501 and active lease PT409
    claim1 = json.loads(pg.sql(f"set role service_role; select public.claim_mfa_recovery_factor_reset('{m3_auth_id}', '{master1}');").splitlines()[-1])
    claim1_id = claim1["claim_id"]
    assert claim1["expected_old_factor_ids"] == [factor_m3_old]
    assert factor_rec_m3 not in claim1["expected_old_factor_ids"]
    assert pg.sql(f"set role service_role; select public.verify_mfa_recovery_factor_reset_claim('{m3_auth_id}', '{master1}', '{claim1_id}');") == "t"
    assert pg.sql(f"set role service_role; select public.verify_mfa_recovery_factor_reset_claim('{m3_auth_id}', '{master2}', '{claim1_id}');") == "f"
    assert pg.sql(f"set role service_role; select public.verify_mfa_recovery_factor_reset_claim('{m3_auth_id}', '{master1}', '00000000-0000-4000-8000-000000009999');") == "f"
    assert pg.sql(f"set role service_role; select coalesce(public.claim_mfa_recovery_factor_reset('{m3_auth_id}', '{master2}')::text, 'NULL');") == "NULL"
    # R1-02 server-side enforcement: out-of-scope factor ID rejected (42501); wrong claim_id rejected (PT409)
    pg.sql(f"set role service_role; select public.finish_mfa_recovery_factor_reset('{m3_auth_id}', '{master1}', array['{factor_rec_m3}']::uuid[], true, '{claim1_id}');", succeeds=False, error_code="42501")
    pg.sql(f"set role service_role; select public.finish_mfa_recovery_factor_reset('{m3_auth_id}', '{master1}', array['{factor_m3_old}']::uuid[], true, '00000000-0000-4000-8000-000000009999');", succeeds=False, error_code="PT409")
    pg.sql(f"set role service_role; select public.finish_mfa_recovery_factor_reset('{m3_auth_id}', '{master2}', array['{factor_m3_old}']::uuid[], true, '{claim1_id}');", succeeds=False, error_code="PT409")
    # R1-03 active lease protection: premature reconciliation while claim lease (< 2 min) is active fails with PT409
    pg.sql(actor(master2, "aal2") + f"select public.reconcile_mfa_recovery_factor_reset_idempotent('{m3_auth_id}', 'Reconciliacao prematura bloqueada pelo lease', 'k-t19-rec-active');", succeeds=False, error_code="PT409")
    # Finish with factor still present -> failed_retryable and STILL blocks completion
    fin_fail = json.loads(pg.sql(f"set role service_role; select public.finish_mfa_recovery_factor_reset('{m3_auth_id}', '{master1}', array['{factor_m3_old}']::uuid[], true, '{claim1_id}');").splitlines()[-1])
    assert fin_fail["old_factors_reset_status"] == "failed_retryable" and fin_fail["remaining_verified_old_factors"] == 1
    pg.sql(actor(master3, "aal2", sess_m3_new) + f"select public.complete_my_mfa_enrollment_idempotent('{m3_auth_id}','{factor_rec_m3}','k-t19-after-fail');", succeeds=False, error_code="42501")
    # R1-03 interrupted claim recovery: worker claims and crashes (stale lease > 2 min) -> audited reconciliation releases in_progress to failed_retryable
    claim_stuck = json.loads(pg.sql(f"set role service_role; select public.claim_mfa_recovery_factor_reset('{m3_auth_id}', '{master1}');").splitlines()[-1])
    assert claim_stuck["authorization_id"] == m3_auth_id
    pg.sql(f"update public.mfa_enrollment_authorizations set old_factors_reset_claimed_at = now() - interval '3 minutes' where id='{m3_auth_id}';")
    assert pg.sql(f"set role service_role; select public.verify_mfa_recovery_factor_reset_claim('{m3_auth_id}', '{master1}', '{claim_stuck['claim_id']}');") == "f"
    pg.sql(f"set role service_role; select public.finish_mfa_recovery_factor_reset('{m3_auth_id}', '{master1}', array['{factor_m3_old}']::uuid[], true, '{claim_stuck['claim_id']}');", succeeds=False, error_code="PT409")
    rec_stuck = json.loads(pg.sql(actor(master2, "aal2") + f"select public.reconcile_mfa_recovery_factor_reset_idempotent('{m3_auth_id}', 'Reconciliacao apos interrupcao de execucao expirada', 'k-t19-rec-stale');").splitlines()[-1])
    assert rec_stuck["old_factors_reset_status"] == "failed_retryable" and rec_stuck["outcome"] == "reconciled_failed_retryable" and rec_stuck["remaining_verified_old_factors"] == 1
    # NOTE (R1-03 honesty): In disposable PG17 there is no live GoTrue server; deleting factor_m3_old and marking auth.sessions
    # expired here simulates Auth Admin deleteFactor + natural session expiration ONLY (NOT proof of real Supabase Auth session revocation).
    # Production/DEV NEVER executes direct DML on auth.*.
    pg.sql(f"update auth.sessions set not_after = now() - interval '1 minute' where user_id='{master3}'; delete from auth.mfa_factors where id='{factor_m3_old}';")
    claim2 = json.loads(pg.sql(f"set role service_role; select public.claim_mfa_recovery_factor_reset('{m3_auth_id}', '{master1}');").splitlines()[-1])
    assert claim2["authorization_id"] == m3_auth_id
    fin_ok = json.loads(pg.sql(f"set role service_role; select public.finish_mfa_recovery_factor_reset('{m3_auth_id}', '{master1}', array['{factor_m3_old}']::uuid[], true, '{claim2['claim_id']}');").splitlines()[-1])
    assert fin_ok["old_factors_reset_status"] == "completed" and fin_ok["sessions_revocation_verified"] is True
    # Re-establish new verified AAL2 session for master3 & test expiration check before completion
    pg.sql(f"update auth.sessions set not_after = now() + interval '4 hours' where id='{sess_m3_new}';")
    # Reuse of same recovery_request_id denied (already_used)
    pg.sql(actor(master2, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{master3}','authorized_recovery','{rec_m3}',24,'Reuso de recovery id bloqueado','k-t19-reuse');", succeeds=False, error_code="PT409")
    pg.sql(f"alter table public.mfa_enrollment_authorizations disable trigger mfa_enrollment_authorizations_security_guard; update public.mfa_enrollment_authorizations set expires_at = authorized_at + interval '1 second' where id='{m3_auth_id}'; alter table public.mfa_enrollment_authorizations enable trigger mfa_enrollment_authorizations_security_guard;")
    time.sleep(1.1)
    m3_expired_status = json.loads(pg.sql(actor(master3, "aal1") + "select public.read_my_mfa_enrollment_status();").splitlines()[-1])
    assert m3_expired_status["enrollment_authorized"] is False and m3_expired_status["authorization_expired"] is True
    pg.sql(actor(master3, "aal2", sess_m3_new) + f"select public.complete_my_mfa_enrollment_idempotent('{m3_auth_id}','{factor_rec_m3}','k-t19-exp-done');", succeeds=False, error_code="55000")
    # Restore valid TTL and complete in AAL2 with bound new factor
    pg.sql(f"alter table public.mfa_enrollment_authorizations disable trigger mfa_enrollment_authorizations_security_guard; update public.mfa_enrollment_authorizations set expires_at = now() + interval '12 hours' where id='{m3_auth_id}'; alter table public.mfa_enrollment_authorizations enable trigger mfa_enrollment_authorizations_security_guard;")
    m3_done = json.loads(pg.sql(actor(master3, "aal2", sess_m3_new) + f"select public.complete_my_mfa_enrollment_idempotent('{m3_auth_id}','{factor_rec_m3}','k-t19-done');").splitlines()[-1])
    assert m3_done["status"] == "completed" and m3_done["staff_mfa_status"] == "enrolled"
    default_sessions[master3] = sess_m3_new
    assert pg.sql(f"select mfa_enrollment_status || ':' || mfa_authorized_factor_id::text from public.platform_staff where user_id='{master3}'") == f"enrolled:{factor_rec_m3}"
    pg.sql(actor(master3, "aal2", sess_m3_new) + "select public.read_master_operational_security_overview();")

    # T20 (R1-03): Revocation during active in_progress claim invalidates claim immediately, leaves account fail-closed, and blocks completion
    rec_m3_rev = json.loads(pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent(null, '{master3}', 'platform_master', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-M3-REV1', null, null, null, 'Segunda recuperacao para teste revogacao', 'k-t20-s1', 'production_recovery');").splitlines()[-1])["recovery_id"]
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_m3_rev}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-M3-REV1', 'controller_attestation', 'DOC-M3-REV2', 'Confirmacao 2o MASTER para revogacao', 'k-t20-s2');")
    rev_auth_id = json.loads(pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{master3}','authorized_recovery','{rec_m3_rev}',24,'Autorizacao a ser revogada','k-t20-auth');").splitlines()[-1])["authorization_id"]
    rev_claim = json.loads(pg.sql(f"set role service_role; select public.claim_mfa_recovery_factor_reset('{rev_auth_id}', '{master1}');").splitlines()[-1])
    assert pg.sql(f"set role service_role; select public.verify_mfa_recovery_factor_reset_claim('{rev_auth_id}', '{master1}', '{rev_claim['claim_id']}');") == "t"
    rev_res = json.loads(pg.sql(actor(master2, "aal2") + f"select public.revoke_mfa_enrollment_authorization_idempotent('{rev_auth_id}','Suspeita de comprometimento durante janela','k-t20-rev');").splitlines()[-1])
    assert rev_res["status"] == "revoked"
    assert pg.sql(f"set role service_role; select public.verify_mfa_recovery_factor_reset_claim('{rev_auth_id}', '{master1}', '{rev_claim['claim_id']}');") == "f"
    pg.sql(f"set role service_role; select public.finish_mfa_recovery_factor_reset('{rev_auth_id}', '{master1}', array['{factor_rec_m3}']::uuid[], true, '{rev_claim['claim_id']}');", succeeds=False, error_code="PT409")
    assert pg.sql(f"select mfa_enrollment_status from public.platform_staff where user_id='{master3}'") == "recovery_pending_reenroll"
    pg.sql(actor(master3, "aal2", sess_m3_new) + "select public.read_master_operational_security_overview();", succeeds=False, error_code="42501")
    pg.sql(actor(master3, "aal2", sess_m3_new) + f"select public.complete_my_mfa_enrollment_idempotent('{rev_auth_id}','{factor_rec_m3}','k-t20-done-rev');", succeeds=False, error_code="PT409")

    # T21 (MFA-05, R1-04 & real 2-connection concurrency):
    # - Non-canonical role (not r.code='ADMIN') rejected as target_account_ineligible;
    # - Multi-org identity blocked as multi_org_identity_blocked;
    # - Global containment blocks tenant access across ALL orgs for an identity in recovery_pending_reenroll WITHOUT modifying user_roles/RBAC;
    # - Single-org canonical ADMIN recovery runs 2-connection concurrency race -> 1 winner, 1 conflict (PT409), regains org_a ONLY in bound AAL2.
    admin_multi = "00000000-0000-4000-8000-000000000023"
    pg.sql(
        f"insert into auth.users(id) values ('{admin_multi}');"
        f"insert into public.user_roles(organization_id, user_id, role_id) values "
        f"('{org_a}', '{admin_multi}', (select id from public.roles where organization_id='{org_a}' and code='ADMIN')),"
        f"('{org_b}', '{admin_multi}', (select id from public.roles where organization_id='{org_b}' and code='VIEWER')),"
        f"('{org_b}', '{master3}', (select id from public.roles where organization_id='{org_b}' and code='VIEWER'));"
    )
    # R1-04 global containment: master3 is in recovery_pending_reenroll -> access in org_b is denied WITHOUT touching master3's user_roles row in org_b!
    assert pg.sql(f"select count(*) from public.user_roles where organization_id='{org_b}' and user_id='{master3}'") == "1"
    assert pg.sql(actor(master3, "aal2", sess_m3_new) + f"select private.belongs_to_org('{org_b}');") == "f"
    assert pg.sql(f"select count(*) from public.user_roles where organization_id='{org_b}' and user_id='{master3}'") == "1"
    # R1-04 multi-org block: single-org tenant_admin recovery is blocked for multi-org identity
    rec_multi = json.loads(pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_multi}', 'tenant_admin', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-MULTI-1', null, null, null, 'Identidade multi-org deve ser bloqueada', 'k-t21-multi-s1', 'production_recovery');").splitlines()[-1])["recovery_id"]
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_multi}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-MULTI-1', 'controller_attestation', 'DOC-MULTI-2', 'Aprovacao multi-org bloqueada na elegibilidade', 'k-t21-multi-s2');")
    assert pg.sql(f"select eligible::text || ':' || coalesce(ineligible_reason,'ok') from private.recovery_mfa_eligibility('{rec_multi}')") == "false:multi_org_identity_blocked"
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{admin_multi}','authorized_recovery','{rec_multi}',24,'Bloqueio multi-org obrigatorio','k-t21-multi-auth');", succeeds=False, error_code="42501")
    # R1-04 canonical ADMIN check: admin_a currently has only M05_TEST_ADMIN (not canonical ADMIN) -> target_account_ineligible
    rec_non_admin = json.loads(pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_a}', 'tenant_admin', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-NONADM-1', null, null, null, 'Papel nao canonico deve ser bloqueado', 'k-t21-nonadm-s1', 'production_recovery');").splitlines()[-1])["recovery_id"]
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_non_admin}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-NONADM-1', 'controller_attestation', 'DOC-NONADM-2', 'Aprovacao papel nao canonico', 'k-t21-nonadm-s2');")
    assert pg.sql(f"select eligible::text || ':' || coalesce(ineligible_reason,'ok') from private.recovery_mfa_eligibility('{rec_non_admin}')") == "false:target_account_ineligible"
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{admin_a}','authorized_recovery','{rec_non_admin}',24,'Papel nao ADMIN bloqueado','k-t21-nonadm-auth');", succeeds=False, error_code="42501")
    # member_a_user was seeded only with member_user_links for the data-subject RPCs.
    # Preserve that distinction: belongs_to_org requires a real RBAC link, not a member link.
    assert pg.sql(actor(member_a_user, "aal1") + f"select private.belongs_to_org('{org_a}');") == "f"
    pg.sql(f"insert into public.user_roles(organization_id, user_id, role_id) values ('{org_a}', '{member_a_user}', (select id from public.roles where organization_id='{org_a}' and code='VIEWER'));")
    assert pg.sql(actor(member_a_user, "aal1") + f"select private.belongs_to_org('{org_a}');") == "t"
    assert pg.sql(actor(member_a_user, "aal1") + f"select private.belongs_to_org('{org_b}');") == "f"
    # Grant canonical ADMIN role to admin_a in org_a (single-org) -> rec_non_admin now eligible with operational_purpose = 'production_recovery'
    pg.sql(f"insert into public.user_roles(organization_id, user_id, role_id) values ('{org_a}', '{admin_a}', (select id from public.roles where organization_id='{org_a}' and code='ADMIN'));")
    conc_auth_res = json.loads(pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{admin_a}','authorized_recovery','{rec_non_admin}',24,'Autorizacao concorrencia admin_a','k-t21-auth');").splitlines()[-1])
    conc_auth_id = conc_auth_res["authorization_id"]
    assert conc_auth_res["organization_id"] == org_a
    # admin_a is now locked in recovery_pending_reenroll for org_a; member_a_user (ordinary tenant_member) stays unaffected!
    assert pg.sql(f"select mfa_enrollment_status from public.tenant_privileged_mfa_states where organization_id='{org_a}' and user_id='{admin_a}'") == "recovery_pending_reenroll"
    pg.sql(actor(admin_a, "aal1") + f"select public.read_tenant_retention_posture('{org_a}');", succeeds=False, error_code="42501")
    assert pg.sql(actor(member_a_user, "aal1") + f"select private.belongs_to_org('{org_a}');") == "t"
    assert pg.sql(actor(member_a_user, "aal1") + f"select private.belongs_to_org('{org_b}');") == "f"
    # Seed 2 real verified TOTP factors & AAL2 sessions for the 2-connection concurrency race
    pg.sql(
        f"insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at) values "
        f"('{factor_conc_a}', '{admin_a}', 'Conc A', 'totp', 'verified', now() + interval '1 second'), "
        f"('{factor_conc_b}', '{admin_a}', 'Conc B', 'totp', 'verified', now() + interval '1 second');"
        f"insert into auth.sessions(id, user_id, aal, factor_id, not_after) values "
        f"('{sess_conc_a}', '{admin_a}', 'aal2', '{factor_conc_a}', now() + interval '4 hours'), "
        f"('{sess_conc_b}', '{admin_a}', 'aal2', '{factor_conc_b}', now() + interval '4 hours');"
    )
    conc_blocker_sql = f"begin; select id from public.mfa_enrollment_authorizations where id='{conc_auth_id}' for update; select pg_sleep(0.8); commit;"
    conc_a_sql = actor(admin_a, "aal2", sess_conc_a) + f"select public.complete_my_mfa_enrollment_idempotent('{conc_auth_id}','{factor_conc_a}','k-t21-a');"
    conc_b_sql = actor(admin_a, "aal2", sess_conc_b) + f"select public.complete_my_mfa_enrollment_idempotent('{conc_auth_id}','{factor_conc_b}','k-t21-b');"
    p_cblk = subprocess.Popen(psql_base + ["-c", conc_blocker_sql], env=env_pg, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    time.sleep(0.15)
    p_ca = subprocess.Popen(psql_base + ["-c", conc_a_sql], env=env_pg, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    p_cb = subprocess.Popen(psql_base + ["-c", conc_b_sql], env=env_pg, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    _, err_cblk = p_cblk.communicate(timeout=15)
    out_ca, err_ca = p_ca.communicate(timeout=15)
    out_cb, err_cb = p_cb.communicate(timeout=15)
    assert p_cblk.returncode == 0, f"mfa concurrency blocker failed: {err_cblk}"
    mfa_outcomes = [(p_ca.returncode, out_ca, err_ca), (p_cb.returncode, out_cb, err_cb)]
    mfa_winners = [o for o in mfa_outcomes if o[0] == 0]
    mfa_losers = [o for o in mfa_outcomes if o[0] != 0]
    assert len(mfa_winners) == 1 and len(mfa_losers) == 1, f"expected 1 winner + 1 loser, got {mfa_outcomes}"
    assert "no longer active" in mfa_losers[0][2], f"expected active conflict on loser, got: {mfa_losers[0][2]}"
    winning_payload = json.loads(mfa_winners[0][1].splitlines()[-1])
    winning_sess = winning_payload["completed_session_id"]
    losing_sess = sess_conc_b if winning_sess == sess_conc_a else sess_conc_a
    # Post-recovery MFA-05 proof: admin_a regains org_a ONLY under winning bound AAL2 session; AAL1 and losing factor session DENIED; org_b STILL DENIED!
    pg.sql(actor(admin_a, "aal2", winning_sess) + f"select public.read_tenant_retention_posture('{org_a}');")
    pg.sql(actor(admin_a, "aal1") + f"select public.read_tenant_retention_posture('{org_a}');", succeeds=False, error_code="42501")
    pg.sql(actor(admin_a, "aal2", losing_sess) + f"select public.read_tenant_retention_posture('{org_a}');", succeeds=False, error_code="42501")
    pg.sql(actor(admin_a, "aal2", winning_sess) + f"select public.read_tenant_retention_posture('{org_b}');", succeeds=False, error_code="42501")

    # T22: Secret pattern rejection, immutability, RLS, and sanitized audit verification
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{admin_a}','authorized_recovery','{rec_2}',24,'secret=JBSWY3DPEHPK3PXP proibido','k-t22-sec');", succeeds=False, error_code="22023")
    pg.sql(f"delete from public.mfa_enrollment_authorizations where id='{init_auth_id}';", succeeds=False, error_code="55000")
    pg.sql(f"update public.mfa_enrollment_authorizations set status='authorized' where id='{init_auth_id}';", succeeds=False, error_code="55000")
    assert pg.sql(actor(support, "aal2") + "select count(*) from public.mfa_enrollment_authorizations;") == "0"
    assert pg.sql(actor(master1, "aal1") + "select count(*) from public.mfa_enrollment_authorizations;") == "0"
    assert pg.sql(actor(admin_a, "aal2", winning_sess) + "select count(*) from public.mfa_enrollment_authorizations;") == "0"
    assert pg.sql(actor(master1, "aal2") + "select count(*) from public.mfa_enrollment_authorizations;") == "4"
    pg.sql(actor(master1, "aal2") + f"insert into public.mfa_enrollment_authorizations(target_user_id, flow_kind, authorized_by, expires_at, notes) values ('{master2}','initial_provisioning','{master1}', now() + interval '1 hour', 'direct insert blocked');", succeeds=False, error_code="42501")
    assert pg.sql("select count(*) from public.saas_master_audit_logs where action='access.mfa_enrollment_authorized'") == "4"
    assert pg.sql("select count(*) from public.saas_master_audit_logs where action='access.mfa_enrollment_completed'") == "3"
    assert pg.sql("select count(*) from public.saas_master_audit_logs where action='access.mfa_enrollment_revoked'") == "1"
    assert pg.sql("select count(*) from public.saas_master_audit_logs where action='access.mfa_recovery_old_factors_reset'") == "2"
    assert pg.sql("select count(*) from public.saas_master_audit_logs where action='access.mfa_recovery_reset_reconciled'") == "1"

    # 6. Incident secret leak rejection + 24h SLA creation
    pg.sql(actor(master1, "aal2") + f"select public.record_operational_incident_idempotent('{org_a}', 'high', 'auth_authz', 'Falha token', 'Vazou password=123 na sessao', 'L2_engineering', 'k-inc-sec');", succeeds=False, error_code="22023")
    pg.sql(actor(master1, "aal2") + f"select public.record_operational_incident_idempotent('{org_a}', 'high', 'auth_authz', 'Erro repetido AAL2', 'Aumento de falhas 401 no gateway em janela de QA sem PII', 'L2_engineering', 'k-inc-ok');")

    # 7. Compromised access revocation revokes role without deleting charges + supersedes post-migration dual-approved recovery (MFA-08)
    rec_admin_rev = json.loads(pg.sql(actor(master1, "aal2") + f"select public.register_privileged_recovery_decision_idempotent('{org_a}', '{admin_a}', 'tenant_admin', 'mfa_reset_review', 'pending_dual_evidence', 'identity_document_check', 'DOC-ADM-REV-1', null, null, null, 'Solicitacao que sera superada por revogacao', 'k-s7-rev-s1', 'production_recovery');").splitlines()[-1])["recovery_id"]
    pg.sql(actor(master2, "aal2") + f"select public.review_privileged_recovery_request_idempotent('{rec_admin_rev}', 'approved_awaiting_owner_mfa', 'identity_document_check', 'DOC-ADM-REV-1', 'controller_attestation', 'DOC-ADM-REV-2', 'Aprovacao antes da revogacao de acesso', 'k-s7-rev-s2');")
    # The old revocation RPC must remain callable without a recovery-purpose argument.
    # Its role checks remain unchanged; neither a VIEWER nor MASTER/AAL1 may revoke access.
    revoke_call = f"select public.revoke_compromised_tenant_access_idempotent('{org_a}', '{admin_a}', 'Conta comprometida em QA isolado', 'k-revoke-1');"
    pg.sql(actor(member_a_user, "aal1") + revoke_call, succeeds=False, error_code="42501")
    pg.sql(actor(master1, "aal1") + revoke_call, succeeds=False, error_code="42501")
    assert int(pg.sql(f"select count(*) from public.user_roles where organization_id='{org_a}' and user_id='{admin_a}'")) > 0
    revoked = json.loads(pg.sql(actor(master1, "aal2") + revoke_call).splitlines()[-1])
    revoked_id = revoked["recovery_id"]
    assert revoked["status"] == "revoked_access"
    assert pg.sql(f"select operational_purpose from public.saas_access_recovery_requests where id='{revoked_id}'") == "security_revocation"
    assert pg.sql(f"select eligible::text || ':' || coalesce(ineligible_reason,'ok') from private.recovery_mfa_eligibility('{revoked_id}')") == "false:status_not_approved"
    assert json.loads(pg.sql(actor(master1, "aal2") + revoke_call).splitlines()[-1]) == revoked
    pg.sql(f"update public.saas_access_recovery_requests set operational_purpose='production_recovery' where id='{revoked_id}';", succeeds=False, error_code="55000")
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{admin_a}','authorized_recovery','{revoked_id}',24,'Revogacao nao autoriza recadastramento','k-t22-rev-only');", succeeds=False, error_code="42501")
    assert pg.sql(f"select count(*) from public.user_roles where organization_id='{org_a}' and user_id='{admin_a}'") == "0"
    assert pg.sql(f"select count(*) from public.charges where organization_id='{org_a}'") == "1"
    assert pg.sql(f"select eligible::text || ':' || coalesce(ineligible_reason,'ok') from private.recovery_mfa_eligibility('{rec_admin_rev}')") == "false:superseded_by_revocation"
    pg.sql(actor(master1, "aal2") + f"select public.authorize_mfa_enrollment_idempotent('{admin_a}','authorized_recovery','{rec_admin_rev}',24,'Recuperacao superada por revogacao','k-t22-superseded');", succeeds=False, error_code="42501")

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
