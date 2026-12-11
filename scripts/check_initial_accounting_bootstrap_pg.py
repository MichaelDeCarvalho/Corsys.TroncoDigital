"""Disposable PostgreSQL M01/M03 Initial Accounting Bootstrap gate (Issue #92 / AC-V35-20261207-01 / ADR-0056).

Exercises:
- DDL rollback safety + production migration execution (`20261207150000_v35_m01_m03_initial_accounting_bootstrap.sql`)
- Privilege & security checks (`anon`, unauthorized `viewer`/`treasurer`, cross-tenant A/B isolation,
  suspended subscription `tenant_write_allowed = false`, `publish_accounting_plan` remains revoked)
- Tenant timezone civil date resolution (`ADR-0048`) at month boundary
- First accounting plan in current civil competence: draft creation (with idempotent replay),
  governed draft analytic account creation, category & financial account mapping, Anexo III roles,
  pre-publication preview (`bootstrap_mode = 'initial_current_competence'`), governed publication
  (with idempotent replay + audit log), post-publication immutability (`55000`), post-publication
  active category guard (`23514`), successor draft enforcement (current month blocked, future allowed)
- Positive revenue + expense operations in the current civil competence reconciled across Diário,
  Razão, and DRE Gerencial (`balanced = true`, `integral_ok = true`, `reconciles_with_diary = true`)
- First accounting plan in future competence (`bootstrap_mode = 'future_plan'`)
- Exhaustive fail-closed blocking matrix when a published plan, financial fact (charge, payment,
  member credit, payable, receivable, transfer, closed period), opening entry, or legacy record exists,
  plus unconditional rejection of retroactive (< current civil month) plans
- Real two-connection concurrency test proving `publish_validated_accounting_plan` (`organizations FOR UPDATE`)
  linearizes against an in-flight financial fact insert (`organizations FOR SHARE` trigger) and fails closed
  (`23514`) when the financial fact commits first.

Never connects to Supabase DEV or PROD. Requires local disposable PostgreSQL 17.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "supabase/migrations"

PGHOST = os.environ.get("PGHOST", "127.0.0.1")
PGPORT = os.environ.get("PGPORT", "55432")
PGUSER = os.environ.get("PGUSER", "postgres")
PGPASSWORD = os.environ.get("PGPASSWORD", "onboarding-ci")
PGDATABASE = os.environ.get("PGDATABASE", "initial_accounting_bootstrap_gate")

FORBIDDEN_TARGETS = ("supabase.co", "supabase.com", "szqkdekwhzxsoxorgvaz", "pooler")
ALLOWED_DB_SUFFIXES = ("_gate", "_test", "_trial")

SQLSTATE_RE = re.compile(r"ERROR:\s+([0-9A-Z]{5}):")


def assert_disposable_target() -> None:
    target = f"{PGHOST}:{PGPORT}/{PGDATABASE}".lower()
    for token in FORBIDDEN_TARGETS:
        if token in target:
            raise SystemExit(f"REFUSING non-disposable target containing '{token}': {target}")
    if PGHOST not in ("127.0.0.1", "localhost", "::1"):
        raise SystemExit(f"REFUSING non-local host: {PGHOST}")
    if not PGDATABASE.endswith(ALLOWED_DB_SUFFIXES):
        raise SystemExit(f"REFUSING database '{PGDATABASE}'; expected suffix in {ALLOWED_DB_SUFFIXES}")


def source(fragment: str) -> str:
    matches = sorted(MIGRATIONS.glob(f"*{fragment}*.sql"))
    if len(matches) != 1:
        raise AssertionError(f"Expected 1 migration matching '{fragment}', found {matches}")
    return matches[0].read_text(encoding="utf-8")


def extract(source_text: str, start: str, end: str) -> str:
    matches = re.findall(start + r".*?" + end, source_text, re.S)
    if len(matches) != 1:
        raise AssertionError(f"Expected 1 match for {start!r} ... {end!r}, got {len(matches)}")
    return matches[0]


def table(src: str, name: str) -> str:
    return extract(src, rf"create table public\.{name}\s*\(", r"\n\);")


def function_dollar(src: str, schema: str, name: str, delim: str = r"\$\$") -> str:
    return extract(
        src,
        rf"create (?:or replace )?function {schema}\.{name}\(",
        rf"as\s+{delim}.*?{delim};",
    )


def build_extracted_prerequisites() -> dict[str, str]:
    m_found = source("202609040001_foundation")
    m_acc = source("202609080008_post_v31_accounting_domain")
    m_cmd = source("202609080013_post_v31_commands")
    m_guard = source("20261009165809_tenant_scoped_accounting_publication_guard")
    m_tz = source("v35_tenant_timezone_financial_dates")
    m_m03 = source("v35_m03_accounting_books_and_dre")
    m_draft_acct = source("v35_m03_draft_accounting_account_command")
    m_bootstrap = source("v35_m01_m03_initial_accounting_bootstrap")
    m_period_fix = source("v35_m01_m03_bootstrap_period_event_schema")

    return {
        "fn_set_updated_at": function_dollar(m_found, "private", "set_updated_at"),
        "tbl_accounting_plans": table(m_acc, "accounting_plans"),
        "tbl_accounting_accounts": table(m_acc, "accounting_accounts"),
        "tbl_cat_mappings": table(m_acc, "financial_category_account_mappings"),
        "tbl_fin_acc_mappings": table(m_acc, "financial_account_accounting_mappings"),
        "fn_prevent_pub_struct": function_dollar(
            m_acc, "private", "prevent_published_accounting_structure_mutation"
        ),
        "fn_prevent_pub_plan": function_dollar(
            m_acc, "private", "prevent_published_accounting_plan_mutation"
        ),
        "fn_validate_cat_map": function_dollar(m_acc, "private", "validate_category_account_mapping"),
        "fn_validate_fin_acc_map": function_dollar(
            m_acc, "private", "validate_financial_account_mapping"
        ),
        "fn_plan_for_date": function_dollar(m_acc, "private", "accounting_plan_for_date"),
        "fn_create_accounting_plan": function_dollar(m_cmd, "public", "create_accounting_plan"),
        "fn_publish_accounting_plan": function_dollar(m_cmd, "public", "publish_accounting_plan"),
        "fn_set_draft_mapping": extract(
            m_guard,
            r"CREATE OR REPLACE FUNCTION public\.set_draft_accounting_mapping\(",
            r"AS \$function\$.*?\$function\$\s*;",
        ),
        "fn_valid_tz": function_dollar(m_tz, "private", "is_valid_iana_timezone"),
        "fn_tenant_date_at": function_dollar(m_tz, "private", "tenant_current_date_at"),
        "fn_tenant_date": function_dollar(m_tz, "private", "tenant_current_date"),
        "fn_guard_tenant_acct": function_dollar(m_tz, "private", "guard_tenant_accounting_change"),
        "m03_migration": m_m03,
        "m03_draft_account_migration": m_draft_acct,
        "m01_m03_bootstrap_migration": m_bootstrap + "\n" + m_period_fix,
    }


def uid(n: int) -> str:
    return f"00000000-0000-4000-9200-{n:012d}"


def psql_env(app: str) -> dict[str, str]:
    return {
        **os.environ,
        "PGHOST": PGHOST,
        "PGPORT": PGPORT,
        "PGUSER": PGUSER,
        "PGPASSWORD": PGPASSWORD,
        "PGDATABASE": PGDATABASE,
        "PGAPPNAME": app,
    }


def sql(query: str, code: str | None = None, app: str = "m01-m03-bootstrap") -> str:
    proc = subprocess.run(
        [
            "psql",
            "-XAtq",
            "-v",
            "ON_ERROR_STOP=1",
            "-v",
            "VERBOSITY=verbose",
            "-h",
            PGHOST,
            "-p",
            PGPORT,
            "-U",
            PGUSER,
            "-d",
            PGDATABASE,
        ],
        input=query,
        text=True,
        capture_output=True,
        timeout=30,
        env=psql_env(app),
    )
    match = SQLSTATE_RE.search(proc.stderr)
    sqlstate = match.group(1) if match else None
    if code is not None:
        assert proc.returncode != 0, f"[{app}] Expected error {code}, got success: {proc.stdout}"
        assert sqlstate == code or code in proc.stderr, (
            f"[{app}] Expected {code}, got {sqlstate}: {proc.stderr}"
        )
        return proc.stderr
    assert proc.returncode == 0, f"[{app}] SQL failed ({sqlstate}): {proc.stderr}"
    return proc.stdout.strip()


def as_actor(actor: str | None) -> str:
    if actor is None:
        return "set role anon;\n"
    return f"set role authenticated;\nset qa.actor = '{actor}';\n"


def run_pg_gate() -> None:
    assert_disposable_target()
    parts = build_extracted_prerequisites()

    org_fresh = uid(1)
    org_future = uid(2)
    org_suspended = uid(3)
    org_other = uid(4)
    org_race = uid(5)
    # Disqualifying matrix orgs (10..19)
    matrix_orgs = {
        "published": uid(10),
        "charge": uid(11),
        "payment": uid(12),
        "credit": uid(13),
        "payable": uid(14),
        "receivable": uid(15),
        "transfer": uid(16),
        "opening": uid(17),
        "legacy": uid(18),
        "closed_period": uid(19),
    }

    user_admin = uid(100)
    user_viewer = uid(101)
    user_treasurer = uid(102)
    user_other_admin = uid(103)

    tpl_id = uid(200)

    org_rows = ", ".join(
        [
            f"('{org_fresh}', 'Loja Nova Atual')",
            f"('{org_future}', 'Loja Nova Futura')",
            f"('{org_suspended}', 'Loja Suspensa')",
            f"('{org_other}', 'Loja B')",
            f"('{org_race}', 'Loja Concorrencia')",
            *[f"('{oid}', 'Loja Block {k}')" for k, oid in matrix_orgs.items()],
        ]
    )

    all_admin_orgs = [org_fresh, org_future, org_suspended, org_race, *matrix_orgs.values()]
    admin_org_list = ", ".join(f"'{o}'" for o in all_admin_orgs)

    sql(
        f"""
        create extension if not exists btree_gist;
        create schema if not exists private;
        create schema if not exists auth;
        do $$
        begin
          if not exists (select 1 from pg_roles where rolname = 'anon') then
            create role anon nologin;
          end if;
          if not exists (select 1 from pg_roles where rolname = 'authenticated') then
            create role authenticated nologin;
          end if;
        end $$;

        create table auth.users (id uuid primary key);
        insert into auth.users values
          ('{user_admin}'), ('{user_viewer}'), ('{user_treasurer}'), ('{user_other_admin}');

        create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('qa.actor', true), '')::uuid $$;

        create table public.organizations (
          id uuid primary key,
          name text not null
        );
        insert into public.organizations values {org_rows};

        create table public.organization_settings (
          organization_id uuid primary key references public.organizations(id) on delete cascade,
          timezone text not null default 'America/Sao_Paulo'
        );
        insert into public.organization_settings (organization_id, timezone)
        select id, 'America/Sao_Paulo' from public.organizations;

        create table public.saas_subscriptions (
          organization_id uuid primary key references public.organizations(id) on delete cascade,
          status text not null default 'active'
        );
        insert into public.saas_subscriptions (organization_id, status)
        select id, case when id = '{org_suspended}' then 'suspended' else 'active' end
        from public.organizations;

        create function private.tenant_write_allowed(p_org uuid) returns boolean
        language sql stable as $$
          select coalesce(
            (select status in ('active', 'trialing', 'past_due') from public.saas_subscriptions where organization_id = p_org),
            false
          );
        $$;

        create function private.has_permission(p_org uuid, p_perm text) returns boolean
        language sql stable as $$
          select (
            (auth.uid() = '{user_admin}' and p_org in ({admin_org_list})
              and p_perm in ('finance.read', 'accounting.manage', 'reports.read', 'settings.manage'))
            or (auth.uid() = '{user_treasurer}' and p_org = '{org_fresh}'
              and p_perm in ('finance.read', 'reports.read'))
            or (auth.uid() = '{user_viewer}' and p_org = '{org_fresh}'
              and p_perm in ('finance.read'))
            or (auth.uid() = '{user_other_admin}' and p_org = '{org_other}'
              and p_perm in ('finance.read', 'accounting.manage', 'reports.read'))
          );
        $$;

        create function private.require_permission(p_org uuid, p_perm text) returns void
        language plpgsql stable as $$
        begin
          if auth.uid() is null or not private.has_permission(p_org, p_perm) then
            raise exception 'permission denied for %', p_perm using errcode = '42501';
          end if;
          if p_perm in ('accounting.manage', 'settings.manage') and not private.tenant_write_allowed(p_org) then
            raise exception 'tenant subscription does not allow writes' using errcode = '42501';
          end if;
        end;
        $$;

        create table public.idempotency_keys (
          organization_id uuid not null,
          command_name text not null,
          idempotency_key text not null,
          payload_hash text not null,
          result_id uuid,
          primary key (organization_id, idempotency_key)
        );

        create function private.idempotency_begin(p_org uuid, p_cmd text, p_key text, p_payload jsonb)
        returns uuid language plpgsql as $$
        declare
          v_row public.idempotency_keys%rowtype;
        begin
          select * into v_row from public.idempotency_keys
          where organization_id = p_org and idempotency_key = p_key;
          if found then
            if v_row.command_name <> p_cmd or v_row.payload_hash <> md5(p_payload::text) then
              raise exception 'idempotency conflict' using errcode = '22023';
            end if;
            return v_row.result_id;
          end if;
          insert into public.idempotency_keys(organization_id, command_name, idempotency_key, payload_hash)
          values (p_org, p_cmd, p_key, md5(p_payload::text));
          return null;
        end;
        $$;

        create function private.idempotency_complete(p_org uuid, p_key text, p_result uuid)
        returns void language sql as $$
          update public.idempotency_keys
          set result_id = p_result
          where organization_id = p_org and idempotency_key = p_key;
        $$;

        {parts['fn_set_updated_at']}
        {parts['fn_valid_tz']}
        {parts['fn_tenant_date_at']}
        {parts['fn_tenant_date']}

        create table public.financial_categories (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null references public.organizations(id) on delete cascade,
          name text not null,
          domain text not null,
          active boolean not null default true,
          unique (organization_id, id)
        );

        create table public.financial_accounts (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null references public.organizations(id) on delete cascade,
          name text not null,
          active boolean not null default true,
          unique (organization_id, id)
        );

        create table public.accounting_plan_templates (
          id uuid primary key,
          name text not null,
          version integer not null default 1,
          active boolean not null default true
        );
        create table public.accounting_account_templates (
          id uuid primary key default gen_random_uuid(),
          accounting_plan_template_id uuid not null references public.accounting_plan_templates(id) on delete cascade,
          code text not null,
          parent_code text,
          description text not null,
          row_type text not null,
          nature text not null,
          operational_classification text,
          active boolean not null default true,
          display_order integer not null default 0
        );

        insert into public.accounting_plan_templates values ('{tpl_id}', 'Modelo Padrao V35', 1, true);
        insert into public.accounting_account_templates
          (accounting_plan_template_id, code, parent_code, description, row_type, nature, operational_classification, active, display_order)
        values
          ('{tpl_id}', '1', null, 'RECEITAS', 'group', 'revenue', null, true, 1),
          ('{tpl_id}', '1.01', '1', 'RECEITAS DE ANUIDADES', 'section', 'revenue', null, true, 2),
          ('{tpl_id}', '1.01.001', '1.01', 'Capitacao dos Obreiros', 'analytic', 'revenue', 'recurring', true, 3),
          ('{tpl_id}', '1.99', '1', 'DEDUCOES', 'section', 'revenue', null, true, 4),
          ('{tpl_id}', '1.99.001', '1.99', 'Descontos Concedidos', 'analytic', 'revenue', 'ad_hoc', true, 5),
          ('{tpl_id}', '3', null, 'DESPESAS OPERACIONAIS', 'group', 'expense', null, true, 6),
          ('{tpl_id}', '3.01', '3', 'DESPESAS ADMINISTRATIVAS', 'section', 'expense', null, true, 7),
          ('{tpl_id}', '3.01.001', '3.01', 'Material de Expediente', 'analytic', 'expense', 'fixed', true, 8),
          ('{tpl_id}', '3.01.002', '3.01', 'Tarifas Bancarias', 'analytic', 'expense', 'variable', true, 9),
          ('{tpl_id}', '5', null, 'CONTAS PATRIMONIAIS / FORA DO DRE', 'group', 'patrimonial', null, true, 10);

        {parts['tbl_accounting_plans']}
        {parts['tbl_accounting_accounts']}
        {parts['tbl_cat_mappings']}
        {parts['tbl_fin_acc_mappings']}
        {parts['fn_prevent_pub_struct']}
        {parts['fn_prevent_pub_plan']}
        {parts['fn_validate_cat_map']}
        {parts['fn_validate_fin_acc_map']}
        {parts['fn_plan_for_date']}
        {parts['fn_guard_tenant_acct']}

        create trigger accounting_accounts_published_guard
        before insert or update or delete on public.accounting_accounts
        for each row execute function private.prevent_published_accounting_structure_mutation();

        create trigger accounting_plans_published_guard
        before update or delete on public.accounting_plans
        for each row execute function private.prevent_published_accounting_plan_mutation();

        create trigger financial_category_account_mappings_validate
        before insert or update on public.financial_category_account_mappings
        for each row execute function private.validate_category_account_mapping();

        create trigger financial_account_accounting_mappings_validate
        before insert or update on public.financial_account_accounting_mappings
        for each row execute function private.validate_financial_account_mapping();

        create trigger accounting_tenant_change_guard
        before insert or update or delete on public.financial_categories
        for each row execute function private.guard_tenant_accounting_change();

        create trigger accounting_tenant_change_guard
        before insert or update or delete on public.financial_accounts
        for each row execute function private.guard_tenant_accounting_change();

        create trigger accounting_tenant_change_guard
        before insert or update or delete on public.accounting_accounts
        for each row execute function private.guard_tenant_accounting_change();

        create trigger accounting_tenant_change_guard
        before insert or update or delete on public.financial_category_account_mappings
        for each row execute function private.guard_tenant_accounting_change();

        create trigger accounting_tenant_change_guard
        before insert or update or delete on public.financial_account_accounting_mappings
        for each row execute function private.guard_tenant_accounting_change();

        create trigger accounting_tenant_change_guard
        before insert or update or delete on public.accounting_plans
        for each row execute function private.guard_tenant_accounting_change();

        create table public.audit_logs (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null references public.organizations(id) on delete cascade,
          actor_user_id uuid references auth.users(id),
          action text not null,
          entity_type text not null,
          entity_id uuid,
          before_data jsonb,
          after_data jsonb,
          reason text,
          created_at timestamptz not null default now()
        );

        -- All canonical financial fact tables checked by initial bootstrap status
        create table public.charges (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          accounting_plan_id uuid,
          accounting_account_id uuid,
          accounting_period date not null,
          competence date not null,
          issue_date date not null,
          source_kind text not null default 'monthly',
          supersedes_charge_id uuid,
          original_amount numeric(14,2) not null,
          description text not null,
          created_at timestamptz not null default now()
        );
        create table public.charge_adjustments (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          charge_id uuid not null,
          accounting_period date not null,
          direction text not null,
          adjustment_kind text not null,
          amount numeric(14,2) not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.charge_cancellations (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          charge_id uuid not null,
          accounting_period date not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.charge_batches (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.charge_plans (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.payments (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          financial_account_id uuid not null,
          accounting_period date not null,
          payment_date date not null,
          source_kind text not null default 'operational',
          amount numeric(14,2) not null,
          reference text,
          notes text,
          created_at timestamptz not null default now()
        );
        create table public.payment_reversals (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          payment_id uuid not null,
          accounting_period date not null,
          reversal_date date not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.receivable_allocations (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          charge_id uuid not null,
          payment_id uuid,
          member_credit_id uuid,
          accounting_period date not null,
          amount numeric(14,2) not null,
          created_at timestamptz not null default now()
        );
        create table public.allocation_reversals (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          allocation_id uuid not null,
          accounting_period date not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.member_credits (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          credit_kind text not null default 'opening_credit',
          accounting_period date not null,
          amount numeric(14,2) not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.member_credit_reversals (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          member_credit_id uuid not null,
          accounting_period date not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.institutional_payables (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          accounting_plan_id uuid,
          accounting_account_id uuid,
          accounting_period date not null,
          competence date not null,
          issue_date date not null,
          posting_status text not null default 'posted',
          amount numeric(14,2) not null,
          description text not null,
          created_at timestamptz not null default now()
        );
        create table public.institutional_payable_corrections (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          payable_id uuid not null,
          accounting_period date not null,
          previous_accounting_plan_id uuid,
          previous_accounting_account_id uuid,
          previous_competence date,
          previous_amount numeric(14,2),
          previous_description text,
          new_accounting_plan_id uuid,
          new_accounting_account_id uuid,
          new_competence date,
          new_amount numeric(14,2),
          new_description text,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.institutional_payable_cancellations (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          payable_id uuid not null,
          accounting_plan_id uuid,
          accounting_account_id uuid,
          accounting_period date not null,
          canceled_amount numeric(14,2) not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.institutional_payable_payments (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          financial_account_id uuid not null,
          accounting_period date not null,
          payment_date date not null,
          amount numeric(14,2) not null,
          reference text,
          notes text,
          created_at timestamptz not null default now()
        );
        create table public.institutional_payable_payment_allocations (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.institutional_payable_allocation_reversals (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.institutional_payable_payment_reversals (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          payment_id uuid not null,
          accounting_period date not null,
          reversal_date date not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.institutional_receivables (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          accounting_plan_id uuid,
          accounting_account_id uuid,
          accounting_period date not null,
          competence date not null,
          issue_date date not null,
          posting_status text not null default 'posted',
          amount numeric(14,2) not null,
          description text not null,
          created_at timestamptz not null default now()
        );
        create table public.institutional_receivable_corrections (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          receivable_id uuid not null,
          accounting_period date not null,
          previous_accounting_plan_id uuid,
          previous_accounting_account_id uuid,
          previous_competence date,
          previous_amount numeric(14,2),
          previous_description text,
          new_accounting_plan_id uuid,
          new_accounting_account_id uuid,
          new_competence date,
          new_amount numeric(14,2),
          new_description text,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.institutional_receivable_cancellations (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          receivable_id uuid not null,
          accounting_plan_id uuid,
          accounting_account_id uuid,
          accounting_period date not null,
          canceled_amount numeric(14,2) not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.institutional_receipts (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          financial_account_id uuid not null,
          accounting_period date not null,
          receipt_date date not null,
          amount numeric(14,2) not null,
          reference text,
          notes text,
          created_at timestamptz not null default now()
        );
        create table public.institutional_receipt_allocations (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.institutional_receipt_allocation_reversals (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.institutional_receipt_reversals (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          receipt_id uuid not null,
          accounting_period date not null,
          reversal_date date not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.financial_account_transfers (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          from_account_id uuid not null,
          to_account_id uuid not null,
          accounting_period date not null,
          transfer_date date not null,
          amount numeric(14,2) not null,
          reference text,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.financial_account_transfer_reversals (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          transfer_id uuid not null,
          accounting_period date not null,
          reversal_date date not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.fund_transfers (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.fund_transfer_reversals (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.member_debt_agreements (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.mutual_batches (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.mutual_assignments (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.bank_reconciliation_matches (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.bank_reconciliation_match_reversals (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.bank_statement_imports (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
        create table public.financial_periods (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          period date not null,
          created_at timestamptz not null default now(),
          unique (organization_id, id),
          unique (organization_id, period)
        );
        create table public.period_events (
          id uuid primary key default gen_random_uuid(),
          event_seq bigint generated always as identity unique,
          organization_id uuid not null,
          financial_period_id uuid not null,
          event_type text not null check (event_type in ('close','reopen')),
          reason text not null check (length(btrim(reason)) > 0),
          actor_user_id uuid not null references auth.users(id),
          created_at timestamptz not null default now(),
          foreign key (organization_id, financial_period_id)
            references public.financial_periods(organization_id, id)
        );
        create table public.account_opening_entries (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          financial_account_id uuid not null,
          effective_date date not null,
          amount numeric(14,2) not null,
          reason text,
          created_at timestamptz not null default now()
        );
        create table public.legacy_financial_records (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null,
          event_date date,
          competence date,
          description text not null
        );

        {parts['fn_create_accounting_plan']}
        {parts['fn_publish_accounting_plan']}
        {parts['fn_set_draft_mapping']}

        revoke all on function public.publish_accounting_plan(uuid, uuid) from public, anon, authenticated;
        revoke all on function public.set_draft_accounting_mapping(uuid, uuid, text, uuid, uuid, uuid, text, text) from public, anon, authenticated;
        grant execute on function public.set_draft_accounting_mapping(uuid, uuid, text, uuid, uuid, uuid, text, text) to authenticated;
        """
    )

    # Apply prerequisite M03 migrations
    sql("begin;\n" + parts["m03_migration"] + "\ncommit;")
    sql("begin;\n" + parts["m03_draft_account_migration"] + "\ncommit;")

    # 1. DDL Rollback test + Commit of the new M01/M03 initial bootstrap migration
    check_fn = (
        "select to_regprocedure('public.read_tenant_accounting_bootstrap_eligibility(uuid)') is not null, "
        "to_regprocedure('private.tenant_initial_accounting_bootstrap_status(uuid)') is not null;"
    )
    rb_out = sql(
        "begin;\n"
        + parts["m01_m03_bootstrap_migration"]
        + "\n"
        + check_fn
        + "\nrollback;\n"
        + check_fn
    )
    assert rb_out.splitlines() == ["t|t", "f|f"], f"DDL rollback failed: {rb_out}"
    sql("begin;\n" + parts["m01_m03_bootstrap_migration"] + "\ncommit;")

    # Verify strict grants (legacy publish_accounting_plan remains revoked; anon has zero execute)
    grants = sql(
        """
        select
          has_function_privilege('anon', 'public.read_tenant_accounting_bootstrap_eligibility(uuid)', 'execute'),
          has_function_privilege('authenticated', 'public.read_tenant_accounting_bootstrap_eligibility(uuid)', 'execute'),
          has_function_privilege('anon', 'public.create_tenant_accounting_draft(uuid,text,date,date,text,uuid,text,text)', 'execute'),
          has_function_privilege('authenticated', 'public.publish_accounting_plan(uuid,uuid)', 'execute'),
          has_function_privilege('authenticated', 'private.tenant_initial_accounting_bootstrap_status(uuid)', 'execute');
        """
    )
    assert grants == "f|t|f|f|f", f"Unexpected privilege matrix: {grants}"

    # 2. Timezone boundary check (ADR-0048)
    tz_check = sql(
        f"""
        select
          private.tenant_current_date_at('{org_fresh}', '2026-12-01T01:30:00Z'::timestamptz),
          date_trunc('month', private.tenant_current_date('{org_fresh}'))::date,
          (date_trunc('month', private.tenant_current_date('{org_fresh}')) + interval '1 month')::date,
          (date_trunc('month', private.tenant_current_date('{org_fresh}')) + interval '1 month - 1 day')::date,
          (date_trunc('month', private.tenant_current_date('{org_fresh}')) - interval '1 month')::date;
        """
    )
    tz_day, cur_month, next_month, cur_month_end, prev_month = tz_check.split("|")
    assert tz_day == "2026-11-30", f"ADR-0048 Sao Paulo boundary mismatch: {tz_day}"
    next_month_end = sql(f"select ('{next_month}'::date + interval '1 month - 1 day')::date;")

    # 3. Authorization, A/B isolation & suspended subscription checks
    for actor in (None, user_viewer, user_treasurer, user_other_admin):
        sql(as_actor(actor) + f"select public.read_tenant_accounting_bootstrap_eligibility('{org_fresh}');", "42501")
        sql(
            as_actor(actor)
            + f"select public.create_tenant_accounting_draft('{org_fresh}','Neg','{cur_month}','{cur_month_end}','template','{tpl_id}','Negativa','neg-{actor}');",
            "42501",
        )

    # Suspended tenant write block
    sql(as_actor(user_admin) + f"select public.read_tenant_accounting_bootstrap_eligibility('{org_suspended}');", "42501")
    sql(
        as_actor(user_admin)
        + f"select public.create_tenant_accounting_draft('{org_suspended}','Susp','{cur_month}','{cur_month_end}','template','{tpl_id}','Suspensa','susp-1');",
        "42501",
    )

    # 4. Positive end-to-end journey: brand-new org_fresh -> current civil competence -> full Diário/Razão/DRE
    elig = json.loads(
        sql(as_actor(user_admin) + f"select public.read_tenant_accounting_bootstrap_eligibility('{org_fresh}');")
    )
    assert elig["eligible"] is True and elig["current_competence"] == cur_month, elig
    assert elig["published_plan_count"] == 0 and elig["blocking_reasons"] == [], elig
    # An open period row without events is not financial history in the deployed schema.
    sql(f"insert into public.financial_periods (organization_id,period) values ('{org_fresh}','{cur_month}');")
    assert json.loads(sql(as_actor(user_admin) + f"select public.read_tenant_accounting_bootstrap_eligibility('{org_fresh}');"))["eligible"] is True

    # Seed active categories and active bank account BEFORE first plan publication (must succeed)
    cat_rev = uid(301)
    cat_exp = uid(302)
    fin_bank = uid(303)
    sql(
        f"""
        insert into public.financial_categories (id, organization_id, name, domain, active) values
          ('{cat_rev}', '{org_fresh}', 'Mensalidade', 'member_receivable', true),
          ('{cat_exp}', '{org_fresh}', 'Expediente', 'institutional_expense', true);
        insert into public.financial_accounts (id, organization_id, name, active) values
          ('{fin_bank}', '{org_fresh}', 'Banco Principal', true);
        """
    )

    # Retroactive start (< current month) ALWAYS rejected even on brand-new org
    sql(
        as_actor(user_admin)
        + f"select public.create_tenant_accounting_draft('{org_fresh}','Retroativo','{prev_month}','{cur_month_end}','template','{tpl_id}','Retroativo','retro-1');",
        "22023",
    )

    # Create first draft starting in current civil competence + verify idempotent replay
    plan_init_1 = sql(
        as_actor(user_admin)
        + f"select public.create_tenant_accounting_draft('{org_fresh}','Plano Inicial Corrente','{cur_month}','{cur_month_end}','template','{tpl_id}','Implantacao contabil inicial','init-draft-1');"
    )
    plan_init_2 = sql(
        as_actor(user_admin)
        + f"select public.create_tenant_accounting_draft('{org_fresh}','Plano Inicial Corrente','{cur_month}','{cur_month_end}','template','{tpl_id}','Implantacao contabil inicial','init-draft-1');"
    )
    assert plan_init_1 == plan_init_2 and plan_init_1, "Initial draft idempotent replay mismatch"

    # Preview before mappings: initial_current_competence mode, NO nonfuture_start, blocked by unmapped categories/cash
    preview_unmapped = json.loads(
        sql(as_actor(user_admin) + f"select public.preview_accounting_plan_publication('{org_fresh}','{plan_init_1}');")
    )
    assert preview_unmapped["ready"] is False
    assert preview_unmapped["bootstrap_mode"] == "initial_current_competence"
    assert "nonfuture_start" not in preview_unmapped["issues"]
    assert "categories_unmapped" in preview_unmapped["issues"]
    assert "cash_accounts_unmapped" in preview_unmapped["issues"]

    # Publishing with incomplete mappings fails closed (23514)
    sql(
        as_actor(user_admin)
        + f"select public.publish_validated_accounting_plan('{org_fresh}','{plan_init_1}','{cur_month}','{cur_month_end}','Tentativa incompleta','pub-incomp-1');",
        "23514",
    )

    # Fetch template group/analytic IDs on plan_init_1 and add patrimonial analytic accounts via governed RPC
    grp_pat = sql(f"select id from public.accounting_accounts where accounting_plan_id = '{plan_init_1}' and code = '5';")
    acc_rev = sql(f"select id from public.accounting_accounts where accounting_plan_id = '{plan_init_1}' and code = '1.01.001';")
    acc_ded = sql(f"select id from public.accounting_accounts where accounting_plan_id = '{plan_init_1}' and code = '1.99.001';")
    acc_exp = sql(f"select id from public.accounting_accounts where accounting_plan_id = '{plan_init_1}' and code = '3.01.001';")
    acc_fee = sql(f"select id from public.accounting_accounts where accounting_plan_id = '{plan_init_1}' and code = '3.01.002';")

    pat_defs = [
        ("5.03.001", "Banco Conta Movimento", "bank"),
        ("5.04.001", "Contribuicoes a Receber", "mem_rec"),
        ("5.04.002", "Recebiveis Institucionais", "inst_rec"),
        ("5.05.001", "Adiantamentos de Integrantes", "mem_adv"),
        ("5.05.002", "Obrigacoes a Pagar", "inst_pay"),
        ("5.06.001", "Contrapartida Abertura", "open_contra"),
        ("5.06.002", "Apuracao do Resultado", "closing"),
    ]
    pat_ids: dict[str, str] = {}
    for code_num, desc, key in pat_defs:
        pat_ids[key] = sql(
            as_actor(user_admin)
            + f"select public.create_draft_accounting_account_idempotent('{org_fresh}','{plan_init_1}','{grp_pat}','{code_num}','{desc}','patrimonial',null,'Implantacao patrimonial','pat-{key}');"
        )

    # Map categories, financial account, and all 8 Anexo III roles
    sql(as_actor(user_admin) + f"select public.set_draft_accounting_mapping('{org_fresh}','{plan_init_1}','category','{cat_rev}','{acc_rev}',null,'Mapear receita','map-cat-rev');")
    sql(as_actor(user_admin) + f"select public.set_draft_accounting_mapping('{org_fresh}','{plan_init_1}','category','{cat_exp}','{acc_exp}',null,'Mapear despesa','map-cat-exp');")
    sql(as_actor(user_admin) + f"select public.set_draft_accounting_mapping('{org_fresh}','{plan_init_1}','financial_account','{fin_bank}','{pat_ids['bank']}',null,'Mapear banco','map-bank');")

    role_pairs = [
        ("member_receivable_control", pat_ids["mem_rec"]),
        ("institutional_receivable_control", pat_ids["inst_rec"]),
        ("member_advance_liability", pat_ids["mem_adv"]),
        ("institutional_payable_control", pat_ids["inst_pay"]),
        ("revenue_deduction", acc_ded),
        ("financial_fee_expense", acc_fee),
        ("opening_balance_contra", pat_ids["open_contra"]),
        ("closing_result_account", pat_ids["closing"]),
    ]
    missing_roles = json.loads(sql(as_actor(user_admin) + f"select public.preview_accounting_plan_publication('{org_fresh}','{plan_init_1}');"))
    assert missing_roles["ready"] is False and missing_roles["issues"] == ["initial_roles_unmapped"], missing_roles
    sql(as_actor(user_admin) + f"select public.publish_validated_accounting_plan('{org_fresh}','{plan_init_1}','{cur_month}','{cur_month_end}','Sem papeis obrigatorios','pub-no-roles');", "23514")
    for rcode, acc_id in role_pairs:
        sql(
            as_actor(user_admin)
            + f"select public.set_accounting_plan_role_mapping_idempotent('{org_fresh}','{plan_init_1}','{rcode}','{acc_id}',null,'Papel inicial {rcode}','role-{rcode}');"
        )

    # Preview now ready = true
    preview_ready = json.loads(
        sql(as_actor(user_admin) + f"select public.preview_accounting_plan_publication('{org_fresh}','{plan_init_1}');")
    )
    assert preview_ready["ready"] is True and preview_ready["issues"] == [], preview_ready
    assert preview_ready["bootstrap_mode"] == "initial_current_competence"

    # Publish initial plan + idempotent replay + verify audit log
    pub_1 = sql(
        as_actor(user_admin)
        + f"select public.publish_validated_accounting_plan('{org_fresh}','{plan_init_1}','{cur_month}','{cur_month_end}','Publicacao inicial homologada','pub-init-1');"
    )
    pub_2 = sql(
        as_actor(user_admin)
        + f"select public.publish_validated_accounting_plan('{org_fresh}','{plan_init_1}','{cur_month}','{cur_month_end}','Publicacao inicial homologada','pub-init-1');"
    )
    assert pub_1 == pub_2 == plan_init_1
    pub_audit = sql(
        f"select after_data->>'bootstrap_mode' from public.audit_logs where organization_id = '{org_fresh}' and action = 'accounting_plan.validated_publish' and entity_id = '{plan_init_1}';"
    )
    assert pub_audit == "initial_current_competence", f"Unexpected publish audit mode: {pub_audit}"

    # Post-publication immutability (55000) & post-publication active category guard (23514)
    sql(
        as_actor(user_admin)
        + f"select public.create_draft_accounting_account_idempotent('{org_fresh}','{plan_init_1}','{grp_pat}','5.99.001','Mutacao','patrimonial',null,'Imutavel','mut-1');",
        "55000",
    )
    sql(
        f"insert into public.financial_categories (organization_id, name, domain, active) values ('{org_fresh}', 'Nova Ativa Bloqueada', 'institutional_expense', true);",
        "23514",
    )
    # Inactive category post-publication is allowed (for successor draft mapping)
    sql(
        f"insert into public.financial_categories (organization_id, name, domain, active) values ('{org_fresh}', 'Nova Inativa Sucessor', 'institutional_expense', false);"
    )

    # Now that a published plan exists, current-competence draft is BLOCKED (22023), while future successor succeeds!
    elig_after = json.loads(
        sql(as_actor(user_admin) + f"select public.read_tenant_accounting_bootstrap_eligibility('{org_fresh}');")
    )
    assert elig_after["eligible"] is False and "published_plan_exists" in elig_after["blocking_reasons"]
    sql(
        as_actor(user_admin)
        + f"select public.create_tenant_accounting_draft('{org_fresh}','Segundo Atual','{cur_month}','{cur_month_end}','template','{tpl_id}','Bloqueado','cur-block-2');",
        "22023",
    )
    successor_id = sql(
        as_actor(user_admin)
        + f"select public.create_tenant_accounting_draft('{org_fresh}','Plano Sucessor','{next_month}','{next_month_end}','duplicate','{plan_init_1}','Sucessor futuro','succ-1');"
    )
    assert successor_id

    # Positive revenue + expense operations in current competence -> Diário + Razão + DRE reconciliation!
    ch_id = uid(401)
    pay_id = uid(402)
    alloc_id = uid(403)
    pbl_id = uid(404)
    pbl_pay_id = uid(405)
    sql(
        f"""
        insert into public.charges (id, organization_id, accounting_plan_id, accounting_account_id, accounting_period, competence, issue_date, source_kind, original_amount, description)
        values ('{ch_id}', '{org_fresh}', '{plan_init_1}', '{acc_rev}', '{cur_month}', '{cur_month}', '{cur_month}', 'monthly', 250.00, 'Mensalidade Corrente');
        insert into public.payments (id, organization_id, financial_account_id, accounting_period, payment_date, source_kind, amount, reference, notes)
        values ('{pay_id}', '{org_fresh}', '{fin_bank}', '{cur_month}', '{cur_month}', 'operational', 250.00, 'PIX-250', 'Recebimento Corrente');
        insert into public.receivable_allocations (id, organization_id, charge_id, payment_id, accounting_period, amount)
        values ('{alloc_id}', '{org_fresh}', '{ch_id}', '{pay_id}', '{cur_month}', 250.00);
        insert into public.institutional_payables (id, organization_id, accounting_plan_id, accounting_account_id, accounting_period, competence, issue_date, posting_status, amount, description)
        values ('{pbl_id}', '{org_fresh}', '{plan_init_1}', '{acc_exp}', '{cur_month}', '{cur_month}', '{cur_month}', 'posted', 90.00, 'Despesa Corrente');
        insert into public.institutional_payable_payments (id, organization_id, financial_account_id, accounting_period, payment_date, amount, reference, notes)
        values ('{pbl_pay_id}', '{org_fresh}', '{fin_bank}', '{cur_month}', '{cur_month}', 90.00, 'TED-90', 'Pagamento Despesa');
        """
    )

    diary_sum = json.loads(
        sql(
            as_actor(user_admin)
            + f"select public.read_tenant_accounting_diary_summary('{org_fresh}','{cur_month}','{cur_month_end}','event_date',null,null,false);"
        )
    )
    assert diary_sum["balanced"] is True and diary_sum["integral_ok"] is True, diary_sum
    assert diary_sum["total_count"] == 5, diary_sum
    assert float(diary_sum["total_debit"]) == 930.00 and float(diary_sum["total_credit"]) == 930.00, diary_sum

    ledger_bank = json.loads(
        sql(
            as_actor(user_admin)
            + f"select public.read_tenant_accounting_ledger('{org_fresh}','{pat_ids['bank']}','{cur_month}','{cur_month_end}','event_date',0,100);"
        )
    )
    assert ledger_bank["reconciles_with_diary"] is True and ledger_bank["integral_ok"] is True, ledger_bank
    assert float(ledger_bank["closing_balance"]) == 160.00, ledger_bank

    dre = json.loads(
        sql(
            as_actor(user_admin)
            + f"select public.read_tenant_dre_gerencial('{org_fresh}','{cur_month}','{cur_month}');"
        )
    )
    assert dre["integral_ok"] is True, dre
    assert float(dre["waterfall"]["gross_revenue"]) == 250.00
    assert float(dre["waterfall"]["operational_expenses"]) == -90.00
    assert float(dre["waterfall"]["net_result"]) == 160.00

    # 5. First plan in future competence remains allowed on org_future
    plan_fut = sql(
        as_actor(user_admin)
        + f"select public.create_tenant_accounting_draft('{org_future}','Plano Inicial Futuro','{next_month}','{next_month_end}','template','{tpl_id}','Inicio futuro','fut-init-1');"
    )
    prev_fut = json.loads(
        sql(as_actor(user_admin) + f"select public.preview_accounting_plan_publication('{org_future}','{plan_fut}');")
    )
    assert prev_fut["ready"] is True and prev_fut["bootstrap_mode"] == "future_plan", prev_fut
    pub_fut = sql(
        as_actor(user_admin)
        + f"select public.publish_validated_accounting_plan('{org_future}','{plan_fut}','{next_month}','{next_month_end}','Publicacao futura','pub-fut-1');"
    )
    assert pub_fut == plan_fut

    # 6. Exhaustive fail-closed blocking matrix across all disqualifying records
    seed_matrix = {
        "published": f"insert into public.accounting_plans (organization_id, name, status, valid_from, valid_to, published_at) values ('{matrix_orgs['published']}', 'Ja Publicado', 'published', '{next_month}', '{next_month_end}', now());",
        "charge": f"insert into public.charges (organization_id, accounting_period, competence, issue_date, original_amount, description) values ('{matrix_orgs['charge']}', '{cur_month}', '{cur_month}', '{cur_month}', 10.00, 'Fato charge');",
        "payment": f"insert into public.payments (organization_id, financial_account_id, accounting_period, payment_date, amount) values ('{matrix_orgs['payment']}', '{uid(991)}', '{cur_month}', '{cur_month}', 10.00);",
        "credit": f"insert into public.member_credits (organization_id, accounting_period, amount) values ('{matrix_orgs['credit']}', '{cur_month}', 10.00);",
        "payable": f"insert into public.institutional_payables (organization_id, accounting_period, competence, issue_date, amount, description) values ('{matrix_orgs['payable']}', '{cur_month}', '{cur_month}', '{cur_month}', 10.00, 'Pagar');",
        "receivable": f"insert into public.institutional_receivables (organization_id, accounting_period, competence, issue_date, amount, description) values ('{matrix_orgs['receivable']}', '{cur_month}', '{cur_month}', '{cur_month}', 10.00, 'Receber');",
        "transfer": f"insert into public.financial_account_transfers (organization_id, from_account_id, to_account_id, accounting_period, transfer_date, amount) values ('{matrix_orgs['transfer']}', '{uid(992)}', '{uid(993)}', '{cur_month}', '{cur_month}', 10.00);",
        "opening": f"insert into public.account_opening_entries (organization_id, financial_account_id, effective_date, amount, reason) values ('{matrix_orgs['opening']}', '{uid(994)}', '{cur_month}', 100.00, 'Saldo inicial');",
        "legacy": f"insert into public.legacy_financial_records (organization_id, event_date, competence, description) values ('{matrix_orgs['legacy']}', '{cur_month}', '{cur_month}', 'Legado');",
        "closed_period": f"insert into public.financial_periods (id, organization_id, period) values ('{uid(995)}','{matrix_orgs['closed_period']}','{cur_month}'); insert into public.period_events (organization_id,financial_period_id,event_type,reason,actor_user_id) values ('{matrix_orgs['closed_period']}','{uid(995)}','close','Fechamento QA','{user_admin}');",
    }

    for label, oid in matrix_orgs.items():
        # Create draft BEFORE disqualifying fact to verify publication-time fail-closed revalidation too!
        pre_draft = sql(
            as_actor(user_admin)
            + f"select public.create_tenant_accounting_draft('{oid}','Draft Pre {label}','{cur_month}','{cur_month_end}','template','{tpl_id}','Draft pre-fato','pre-{label}');"
        )
        # Seed disqualifying fact
        sql(seed_matrix[label])
        # Eligibility must now be false
        st = json.loads(
            sql(as_actor(user_admin) + f"select public.read_tenant_accounting_bootstrap_eligibility('{oid}');")
        )
        assert st["eligible"] is False and len(st["blocking_reasons"]) >= 1, (label, st)
        # Creating a new current-month draft must fail with 22023
        sql(
            as_actor(user_admin)
            + f"select public.create_tenant_accounting_draft('{oid}','Draft Pos {label}','{cur_month}','{cur_month_end}','template','{tpl_id}','Pos fato','post-{label}');",
            "22023",
        )
        # Previewing the pre-existing current-month draft must emit nonfuture_start & ready=false
        pv = json.loads(
            sql(as_actor(user_admin) + f"select public.preview_accounting_plan_publication('{oid}','{pre_draft}');")
        )
        assert pv["ready"] is False and "nonfuture_start" in pv["issues"], (label, pv)
        assert pv["bootstrap_mode"] == "initial_current_competence_blocked", (label, pv)
        # Publishing the pre-existing current-month draft must fail closed with 23514
        sql(
            as_actor(user_admin)
            + f"select public.publish_validated_accounting_plan('{oid}','{pre_draft}','{cur_month}','{cur_month_end}','Tentativa bloqueada','pub-blk-{label}');",
            "23514",
        )

    # 7. Real TWO-CONNECTION concurrency test: financial fact insert vs initial publication
    race_plan = sql(
        as_actor(user_admin)
        + f"select public.create_tenant_accounting_draft('{org_race}','Plano Concorrencia','{cur_month}','{cur_month_end}','template','{tpl_id}','Teste concorrencia','race-draft-1');"
    )
    # Fully configure the race fixture so only the concurrent fact invalidates publication.
    race_grp = sql(f"select id from public.accounting_accounts where accounting_plan_id = '{race_plan}' and code = '5';")
    for code_num, desc, key in pat_defs:
        sql(as_actor(user_admin) + f"select public.create_draft_accounting_account_idempotent('{org_race}','{race_plan}','{race_grp}','{code_num}','{desc}','patrimonial',null,'Controle corrida','race-pat-{key}');")
    for rcode, original_account in role_pairs:
        code_num = sql(f"select code from public.accounting_accounts where accounting_plan_id = '{plan_init_1}' and id = '{original_account}';")
        race_account = sql(f"select id from public.accounting_accounts where accounting_plan_id = '{race_plan}' and code = '{code_num}';")
        sql(as_actor(user_admin) + f"select public.set_accounting_plan_role_mapping_idempotent('{org_race}','{race_plan}','{rcode}','{race_account}',null,'Papel corrida {rcode}','race-role-{rcode}');")
    race_preview = json.loads(
        sql(as_actor(user_admin) + f"select public.preview_accounting_plan_publication('{org_race}','{race_plan}');")
    )
    assert race_preview["ready"] is True, race_preview

    # Conn 1 opens a transaction and inserts a charge (trigger acquires FOR SHARE on organizations)
    conn1 = subprocess.Popen(
        [
            "psql",
            "-XAtq",
            "-v",
            "ON_ERROR_STOP=1",
            "-h",
            PGHOST,
            "-p",
            PGPORT,
            "-U",
            PGUSER,
            "-d",
            PGDATABASE,
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=psql_env("race-writer"),
    )
    assert conn1.stdin is not None and conn1.stdout is not None
    conn1.stdin.write(
        f"""
        begin;
        insert into public.charges (organization_id, accounting_period, competence, issue_date, original_amount, description)
        values ('{org_race}', '{cur_month}', '{cur_month}', '{cur_month}', 42.00, 'Fato concorrente');
        select 'WRITER_LOCKED';
        """
    )
    conn1.stdin.flush()
    marker = conn1.stdout.readline().strip()
    assert marker == "WRITER_LOCKED", f"Expected WRITER_LOCKED from conn1, got {marker!r}"

    # Conn 2 starts publish_validated_accounting_plan -> MUST block waiting for organizations FOR UPDATE
    conn2 = subprocess.Popen(
        [
            "psql",
            "-XAtq",
            "-v",
            "ON_ERROR_STOP=1",
            "-v",
            "VERBOSITY=verbose",
            "-h",
            PGHOST,
            "-p",
            PGPORT,
            "-U",
            PGUSER,
            "-d",
            PGDATABASE,
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=psql_env("race-publisher"),
    )
    assert conn2.stdin is not None
    conn2.stdin.write(
        as_actor(user_admin)
        + f"set lock_timeout = '10s';\n"
        + f"select public.publish_validated_accounting_plan('{org_race}','{race_plan}','{cur_month}','{cur_month_end}','Publicacao concorrente','race-pub-1');\n"
    )
    conn2.stdin.close()

    # Wait until conn2 is visibly waiting on a Lock in pg_stat_activity
    waiting = False
    for _ in range(40):
        state = sql(
            "select coalesce(wait_event_type,'') from pg_stat_activity where application_name = 'race-publisher' limit 1;"
        )
        if state == "Lock":
            waiting = True
            break
        time.sleep(0.1)
    assert waiting, "Expected race-publisher to block on organizations lock while financial writer holds FOR SHARE"

    # Commit conn1 -> conn2 unblocks, re-evaluates under READ COMMITTED, sees committed charge, fails closed (23514)!
    conn1.stdin.write("commit;\n")
    conn1.stdin.close()
    c1_out, c1_err = conn1.communicate(timeout=15)
    assert conn1.returncode == 0, f"conn1 commit failed: {c1_err}"

    c2_out, c2_err = conn2.communicate(timeout=15)
    assert conn2.returncode != 0, f"Expected race-publisher to fail closed after concurrent charge commit, got: {c2_out}"
    match = SQLSTATE_RE.search(c2_err)
    assert (match and match.group(1) == "23514") or "23514" in c2_err, (
        f"Expected 23514 on concurrent publication, got: {c2_err}"
    )

    final_status = sql(f"select status from public.accounting_plans where id = '{race_plan}';")
    assert final_status == "draft", f"Concurrent race plan must remain draft, got {final_status}"

    print("PASS: M01/M03 initial accounting bootstrap PG17 gate (AC-V35-20261207-01 / ADR-0056)")


if __name__ == "__main__":
    if "--self-test-extract" in sys.argv:
        extracted = build_extracted_prerequisites()
        assert len(extracted) == 20, f"Expected 20 extracted items, got {len(extracted)}"
        print(f"PASS: extracted {len(extracted)} production SQL artifacts for M01/M03 bootstrap gate")
    else:
        run_pg_gate()
