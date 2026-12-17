begin;

-- ============================================================================
-- Migration: 20261216120000_v35_m05_mfa_enrollment_governance.sql
-- Security Governance SEC-V35-MFA-ENROLL-001 / R1 (ADR-0058):
-- Deterministic server-side MFA lifecycle governance for:
--   - MFA-01: Safe default ('pending_initial_enrollment') on platform_staff +
--             reconciliation of existing operators against auth.mfa_factors
--   - MFA-02: Deterministic binding between identity, authorized verified TOTP
--             factor, and active AAL2 auth.sessions row across platform &
--             support helpers + independent privileged paths
--   - MFA-03: Server-side proof of auth.mfa_factors & auth.sessions on
--             enrollment completion (never trusting client UUIDs; never
--             reading TOTP secrets; zero DDL/DML on auth.*)
--   - MFA-04: Governed administrative reset of lost/existing verified factors
--             via least-privilege Edge Function + Auth Admin API + session
--             revocation verification
--   - MFA-05: Server-side MFA recovery enforcement for privileged tenant roles
--             (tenant_admin) preserving tenant isolation & regular members
--   - MFA-06: Governed operator provisioning & initial enrollment management
--   - MFA-08: Server-side recovery eligibility & expiration rules (zero
--             hardcoded UUIDs; historical & QA/H01/H02 fixtures preserved
--             untouched and ineligible)
--
-- Preserves:
--   - ADR-0037 (existing TOTP login challenge)
--   - ADR-0057 / SEC-V35-B4-001 (independent MASTER/AAL2 dual approval)
--   - Zero mutations on auth.* managed tables and zero reads of TOTP secrets
--   - Zero mutations on historical recovery records (including H01/H02)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. MFA-01: Additive MFA lifecycle columns on public.platform_staff
--    Safe default is 'pending_initial_enrollment'. Existing rows are
--    reconciled strictly against real verified TOTP evidence in
--    auth.mfa_factors (metadata only; never secret).
-- ----------------------------------------------------------------------------

alter table public.platform_staff
  add column if not exists mfa_enrollment_status text not null default 'pending_initial_enrollment',
  add column if not exists mfa_authorized_factor_id uuid,
  add column if not exists mfa_enrolled_at timestamptz,
  add column if not exists mfa_recovery_request_id uuid references public.saas_access_recovery_requests(id) on delete restrict,
  add column if not exists mfa_policy_updated_at timestamptz not null default now();

-- R1-01: Valid PostgreSQL CTE reconciliation (avoids invalid UPDATE ... FROM LATERAL
-- referencing target alias). Reconciles existing legitimate platform_staff accounts
-- that already possess a verified TOTP factor in auth.mfa_factors without altering
-- auth.* or blocking current verified MASTER accounts.
with latest_verified_totp as (
  select distinct on (f.user_id)
    f.user_id,
    f.id as factor_id,
    coalesce(f.updated_at, f.created_at, now()) as enrolled_at
  from auth.mfa_factors f
  where f.factor_type::text = 'totp'
    and f.status::text = 'verified'
  order by f.user_id,
           coalesce(f.updated_at, f.created_at) desc nulls last,
           f.created_at desc nulls last,
           f.id desc
)
update public.platform_staff s
set mfa_enrollment_status = 'enrolled',
    mfa_authorized_factor_id = vf.factor_id,
    mfa_enrolled_at = vf.enrolled_at,
    mfa_recovery_request_id = null,
    mfa_policy_updated_at = now()
from latest_verified_totp vf
where vf.user_id = s.user_id
  and s.mfa_enrollment_status = 'pending_initial_enrollment'
  and s.mfa_authorized_factor_id is null
  and s.mfa_recovery_request_id is null;

alter table public.platform_staff
  drop constraint if exists platform_staff_mfa_enrollment_status_check,
  add constraint platform_staff_mfa_enrollment_status_check
    check (
      mfa_enrollment_status in (
        'pending_initial_enrollment',
        'enrolled',
        'recovery_pending_reenroll'
      )
    );

alter table public.platform_staff
  drop constraint if exists platform_staff_mfa_status_tuple_check,
  add constraint platform_staff_mfa_status_tuple_check
    check (
      (
        mfa_enrollment_status = 'pending_initial_enrollment'
        and mfa_authorized_factor_id is null
        and mfa_enrolled_at is null
        and mfa_recovery_request_id is null
      )
      or (
        mfa_enrollment_status = 'enrolled'
        and mfa_authorized_factor_id is not null
        and mfa_enrolled_at is not null
        and mfa_recovery_request_id is null
      )
      or (
        mfa_enrollment_status = 'recovery_pending_reenroll'
        and mfa_authorized_factor_id is null
        and mfa_recovery_request_id is not null
      )
    );

-- ----------------------------------------------------------------------------
-- 2. MFA-08 / R1-05: Deterministic server-protected operational_purpose on
--    recovery requests. Existing historical rows (including QA evidence
--    eb360b7e-13ea-4c2b-b6c0-53342723d65e) default safely to
--    'legacy_unclassified' without UPDATE/DELETE and are NEVER treated as
--    'production_recovery'. New requests created post-migration receive a
--    explicit validated immutable purpose for recovery; terminal compromised-access
--    revocations are separately classified as 'security_revocation'.
-- ----------------------------------------------------------------------------

alter table public.saas_access_recovery_requests
  add column if not exists operational_purpose text not null default 'legacy_unclassified';

alter table public.saas_access_recovery_requests
  drop constraint if exists saas_access_recovery_requests_operational_purpose_check,
  add constraint saas_access_recovery_requests_operational_purpose_check
    check (
      operational_purpose in (
        'legacy_unclassified',
        'production_recovery',
        'qa_homologation_fixture',
        'security_revocation'
      )
      and (operational_purpose <> 'security_revocation'
        or (recovery_kind = 'compromised_revocation' and status = 'revoked_access'))
    );

-- ----------------------------------------------------------------------------
-- 3. MFA-05: Per-tenant MFA recovery state for privileged tenant roles
--    (tenant_admin). Preserves tenant isolation (scoped per organization_id)
--    and leaves ordinary tenant_members & non-recovered tenants untouched.
-- ----------------------------------------------------------------------------

create table if not exists public.tenant_privileged_mfa_states (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  mfa_enrollment_status text not null
    check (mfa_enrollment_status in ('enrolled', 'recovery_pending_reenroll')),
  mfa_authorized_factor_id uuid,
  mfa_enrolled_at timestamptz,
  mfa_recovery_request_id uuid references public.saas_access_recovery_requests(id) on delete restrict,
  updated_at timestamptz not null default now(),
  primary key (organization_id, user_id),
  check (
    (
      mfa_enrollment_status = 'recovery_pending_reenroll'
      and mfa_authorized_factor_id is null
      and mfa_recovery_request_id is not null
    )
    or (
      mfa_enrollment_status = 'enrolled'
      and mfa_authorized_factor_id is not null
      and mfa_enrolled_at is not null
      and mfa_recovery_request_id is null
    )
  )
);

create index if not exists tenant_privileged_mfa_states_user_idx
  on public.tenant_privileged_mfa_states (user_id, mfa_enrollment_status);

revoke all on table public.tenant_privileged_mfa_states from public, anon, authenticated;
alter table public.tenant_privileged_mfa_states enable row level security;
grant select on public.tenant_privileged_mfa_states to authenticated;

-- ----------------------------------------------------------------------------
-- 4. Single-use, time-bounded, identity-bound MFA enrollment authorizations
--    with MFA-03 session proof & MFA-04 administrative factor-reset tracking.
--    (Zero backfill from historical recovery records.)
-- ----------------------------------------------------------------------------

create table if not exists public.mfa_enrollment_authorizations (
  id uuid primary key default gen_random_uuid(),
  target_user_id uuid not null references auth.users(id),
  flow_kind text not null
    check (flow_kind in ('initial_provisioning', 'authorized_recovery')),
  status text not null default 'authorized'
    check (status in ('authorized', 'completed', 'revoked', 'expired')),
  recovery_request_id uuid references public.saas_access_recovery_requests(id) on delete restrict,
  organization_id uuid references public.organizations(id) on delete restrict,
  prior_factor_id uuid,
  expected_old_factor_ids uuid[] not null default '{}',
  old_factors_reset_status text not null default 'not_needed'
    check (
      old_factors_reset_status in (
        'not_needed',
        'pending_admin_reset',
        'in_progress',
        'completed',
        'failed_retryable'
      )
    ),
  old_factors_reset_claim_id uuid,
  old_factors_reset_claimed_at timestamptz,
  old_factors_reset_claimed_by uuid references auth.users(id),
  old_factors_reset_attempt_count integer not null default 0 check (old_factors_reset_attempt_count >= 0),
  old_factors_reset_reconciled_at timestamptz,
  old_factors_reset_last_outcome text,
  old_factors_cleared_at timestamptz,
  old_factors_cleared_by uuid references auth.users(id),
  deleted_factor_ids uuid[] not null default '{}',
  sessions_revocation_verified boolean not null default false,
  authorized_by uuid not null references auth.users(id),
  authorized_at timestamptz not null default now(),
  expires_at timestamptz not null,
  completed_at timestamptz,
  completed_factor_id uuid,
  completed_session_id uuid,
  completed_auth_aal text check (completed_auth_aal is null or completed_auth_aal = 'aal2'),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id),
  revocation_reason text
    check (revocation_reason is null or length(btrim(revocation_reason)) between 5 and 500),
  notes text not null check (length(btrim(notes)) between 5 and 500),
  check (authorized_by <> target_user_id),
  check (old_factors_cleared_by is null or old_factors_cleared_by <> target_user_id),
  check (old_factors_reset_claimed_by is null or old_factors_reset_claimed_by <> target_user_id),
  check (expires_at > authorized_at and expires_at <= authorized_at + interval '7 days'),
  check (
    (
      flow_kind = 'initial_provisioning'
      and recovery_request_id is null
      and organization_id is null
      and old_factors_reset_status = 'not_needed'
      and cardinality(expected_old_factor_ids) = 0
    )
    or (flow_kind = 'authorized_recovery' and recovery_request_id is not null)
  ),
  check (
    (
      status = 'authorized'
      and completed_at is null
      and completed_factor_id is null
      and completed_session_id is null
      and completed_auth_aal is null
      and revoked_at is null
      and revoked_by is null
      and revocation_reason is null
    )
    or (
      status = 'completed'
      and completed_at is not null
      and completed_factor_id is not null
      and completed_session_id is not null
      and completed_auth_aal = 'aal2'
      and revoked_at is null
      and revoked_by is null
      and revocation_reason is null
    )
    or (
      status = 'revoked'
      and revoked_at is not null
      and revoked_by is not null
      and revocation_reason is not null
      and completed_at is null
      and completed_factor_id is null
      and completed_session_id is null
      and completed_auth_aal is null
    )
    or (
      status = 'expired'
      and completed_at is null
      and completed_factor_id is null
      and completed_session_id is null
      and completed_auth_aal is null
      and revoked_at is null
      and revoked_by is null
      and revocation_reason is null
    )
  )
);

create unique index if not exists mfa_enrollment_authorizations_one_active_per_user_idx
  on public.mfa_enrollment_authorizations (target_user_id)
  where status = 'authorized';

create unique index if not exists mfa_enrollment_authorizations_recovery_request_uidx
  on public.mfa_enrollment_authorizations (recovery_request_id)
  where recovery_request_id is not null;

create index if not exists mfa_enrollment_authorizations_target_created_idx
  on public.mfa_enrollment_authorizations (target_user_id, authorized_at desc);

revoke all on table public.mfa_enrollment_authorizations from public, anon, authenticated;
alter table public.mfa_enrollment_authorizations enable row level security;
grant select on public.mfa_enrollment_authorizations to authenticated;

-- ----------------------------------------------------------------------------
-- 5. MFA-02 & MFA-03 Core Verification Helpers (read-only metadata on
--    auth.mfa_factors and auth.sessions; NEVER touches TOTP secrets or DDL).
-- ----------------------------------------------------------------------------

create or replace function private.current_auth_session_id()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_raw text := nullif(btrim(coalesce((select auth.jwt()) ->> 'session_id', '')), '');
begin
  if v_raw is null
     or v_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  return v_raw::uuid;
end;
$$;

revoke all on function private.current_auth_session_id() from public, anon, authenticated;

create or replace function private.has_verified_authorized_mfa_session(
  p_user_id uuid,
  p_authorized_factor_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_session_id uuid;
begin
  if p_user_id is null or p_authorized_factor_id is null then
    return false;
  end if;

  if not private.has_aal2() then
    return false;
  end if;

  v_session_id := private.current_auth_session_id();
  if v_session_id is null then
    return false;
  end if;

  return exists (
    select 1
    from auth.mfa_factors f
    join auth.sessions s
      on s.id = v_session_id
     and s.user_id = f.user_id
     and s.factor_id = f.id
    where f.id = p_authorized_factor_id
      and f.user_id = p_user_id
      and f.factor_type::text = 'totp'
      and f.status::text = 'verified'
      and s.aal::text = 'aal2'
      and (s.not_after is null or s.not_after > now())
  );
end;
$$;

revoke all on function private.has_verified_authorized_mfa_session(uuid, uuid) from public, anon, authenticated;

-- Verify a candidate newly-enrolled factor & live AAL2 session on completion
-- (MFA-03): checks existence, ownership, totp type, verified status, temporal
-- compatibility with authorization, non-reuse of prior factors, and active
-- auth.sessions(id, user_id, aal='aal2', factor_id, not_after).
create or replace function private.verify_enrollment_factor_and_session(
  p_user_id uuid,
  p_factor_id uuid,
  p_authorized_at timestamptz,
  p_flow_kind text,
  p_prior_factor_id uuid
)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_session_id uuid := private.current_auth_session_id();
  v_factor_user_id uuid;
  v_factor_type text;
  v_factor_status text;
  v_factor_created_at timestamptz;
  v_factor_updated_at timestamptz;
  v_session_user_id uuid;
  v_session_aal text;
  v_session_factor_id uuid;
  v_session_not_after timestamptz;
begin
  if p_user_id is null or p_factor_id is null then
    raise exception 'authenticated user and factor id are required' using errcode = '22023';
  end if;

  if not private.has_aal2() then
    raise exception 'AAL2 session required to complete MFA enrollment' using errcode = '42501';
  end if;

  if v_session_id is null then
    raise exception 'verified auth session identifier is required in JWT' using errcode = '42501';
  end if;

  -- Strictly non-secret metadata from auth.mfa_factors
  select
    f.user_id,
    f.factor_type::text,
    f.status::text,
    f.created_at,
    f.updated_at
  into
    v_factor_user_id,
    v_factor_type,
    v_factor_status,
    v_factor_created_at,
    v_factor_updated_at
  from auth.mfa_factors f
  where f.id = p_factor_id;

  if not found then
    raise exception 'MFA factor not found in auth provider' using errcode = '42501';
  end if;

  if v_factor_user_id <> p_user_id then
    raise exception 'MFA factor does not belong to authenticated user' using errcode = '42501';
  end if;

  if v_factor_type <> 'totp' then
    raise exception 'only TOTP MFA factors are accepted' using errcode = '22023';
  end if;

  if v_factor_status <> 'verified' then
    raise exception 'MFA factor is not verified' using errcode = '42501';
  end if;

  if v_factor_created_at is null or v_factor_created_at < p_authorized_at then
    raise exception 'MFA factor predates enrollment authorization and cannot be reused' using errcode = '42501';
  end if;

  if v_factor_updated_at is not null and v_factor_updated_at < p_authorized_at then
    raise exception 'MFA factor verification timestamp predates enrollment authorization' using errcode = '42501';
  end if;

  if p_flow_kind = 'authorized_recovery' then
    if p_prior_factor_id is not null and p_factor_id = p_prior_factor_id then
      raise exception 'recovery requires enrolling a new MFA factor distinct from the prior factor'
        using errcode = '42501';
    end if;

    if exists (
      select 1
      from public.mfa_enrollment_authorizations prior
      where prior.target_user_id = p_user_id
        and prior.completed_factor_id = p_factor_id
    ) then
      raise exception 'recovery requires a newly enrolled factor not previously completed'
        using errcode = '42501';
    end if;

    if exists (
      select 1
      from auth.mfa_factors old_f
      where old_f.user_id = p_user_id
        and old_f.id <> p_factor_id
        and old_f.status::text = 'verified'
        and old_f.created_at < p_authorized_at
    ) then
      raise exception 'previous verified MFA factor still exists and must be removed administratively first'
        using errcode = '42501';
    end if;
  end if;

  -- Strictly non-secret metadata from auth.sessions
  select
    s.user_id,
    s.aal::text,
    s.factor_id,
    s.not_after
  into
    v_session_user_id,
    v_session_aal,
    v_session_factor_id,
    v_session_not_after
  from auth.sessions s
  where s.id = v_session_id;

  if not found then
    raise exception 'active auth session not found or already revoked' using errcode = '42501';
  end if;

  if v_session_user_id <> p_user_id then
    raise exception 'auth session does not belong to authenticated user' using errcode = '42501';
  end if;

  if v_session_not_after is not null and v_session_not_after <= now() then
    raise exception 'auth session has expired' using errcode = '42501';
  end if;

  if v_session_aal <> 'aal2' or v_session_factor_id is distinct from p_factor_id then
    raise exception 'current AAL2 session is not authenticated with the target MFA factor'
      using errcode = '42501';
  end if;

  return v_session_id;
end;
$$;

revoke all on function private.verify_enrollment_factor_and_session(uuid, uuid, timestamptz, text, uuid)
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 6. MFA-02 & MFA-05: Harden Platform, Support, Onboarding-Claim & Tenant RBAC
--    predicates with deterministic authorized-factor & session binding.
-- ----------------------------------------------------------------------------

create or replace function private.is_platform_staff(p_role text default null)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.has_aal2()
    and exists (
      select 1
      from public.platform_staff s
      where s.user_id = (select auth.uid())
        and s.active
        and s.mfa_enrollment_status = 'enrolled'
        and s.mfa_authorized_factor_id is not null
        and (p_role is null or s.role = p_role)
        and private.has_verified_authorized_mfa_session(s.user_id, s.mfa_authorized_factor_id)
    );
$$;

create or replace function private.has_active_support_session(
  p_organization_id uuid,
  p_required_scope text default 'read_only'
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_required_scope = 'read_only'
    and private.has_aal2()
    and exists (
      select 1
      from public.saas_support_sessions s
      join public.platform_staff ps on ps.user_id = s.staff_user_id
      where s.organization_id = p_organization_id
        and s.staff_user_id = (select auth.uid())
        and ps.active
        and ps.mfa_enrollment_status = 'enrolled'
        and ps.mfa_authorized_factor_id is not null
        and ps.role in ('MASTER', 'SUPPORT')
        and private.has_verified_authorized_mfa_session(ps.user_id, ps.mfa_authorized_factor_id)
        and s.scope = 'read_only'
        and s.ended_at is null
        and s.started_at <= now()
        and s.expires_at > now()
    );
$$;

-- MFA-05 / R1-04 helper: global identity containment without mutating roles,
-- memberships, or RBAC permissions of other organizations.
--   1. If p_user_id is currently in recovery_pending_reenroll on ANY tenant
--      privileged state or on active platform_staff, ALL tenant access for that
--      global identity fails closed until recovery re-enrollment completes.
--   2. If p_user_id has an enrolled privileged MFA state (for this org or
--      another), requires a verified bound AAL2 session.
--   3. Ordinary tenant_members with no privileged MFA recovery/enrolled state
--      continue unaffected.
create or replace function private.tenant_user_mfa_gate_satisfied(
  p_organization_id uuid,
  p_user_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_state public.tenant_privileged_mfa_states%rowtype;
begin
  if p_organization_id is null or p_user_id is null then
    return false;
  end if;

  -- Global identity containment: block ALL tenant access while this global
  -- identity is undergoing privileged MFA recovery anywhere (platform or tenant).
  if exists (
    select 1
    from public.tenant_privileged_mfa_states st
    where st.user_id = p_user_id
      and st.mfa_enrollment_status = 'recovery_pending_reenroll'
  ) or exists (
    select 1
    from public.platform_staff ps
    where ps.user_id = p_user_id
      and ps.active = true
      and ps.mfa_enrollment_status = 'recovery_pending_reenroll'
  ) then
    return false;
  end if;

  -- Check organization-specific state first, then any other enrolled privileged
  -- tenant state bound to this global identity.
  select * into v_state
  from public.tenant_privileged_mfa_states st
  where st.user_id = p_user_id
  order by case when st.organization_id = p_organization_id then 0 else 1 end,
           st.updated_at desc
  limit 1;

  if not found then
    return true;
  end if;

  if v_state.mfa_enrollment_status <> 'enrolled'
     or v_state.mfa_authorized_factor_id is null then
    return false;
  end if;

  return private.has_verified_authorized_mfa_session(
    p_user_id,
    v_state.mfa_authorized_factor_id
  );
end;
$$;

revoke all on function private.tenant_user_mfa_gate_satisfied(uuid, uuid) from public, anon, authenticated;

create or replace function private.belongs_to_org(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    (
      exists (
        select 1
        from public.user_roles ur
        where ur.organization_id = p_organization_id
          and ur.user_id = (select auth.uid())
      )
      and private.tenant_user_mfa_gate_satisfied(p_organization_id, (select auth.uid()))
    )
    or private.has_active_support_session(p_organization_id, 'read_only');
$$;

create or replace function private.has_permission(
  p_organization_id uuid,
  p_permission text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    (
      exists (
        select 1
        from public.user_roles ur
        join public.role_permissions rp on rp.role_id = ur.role_id
        where ur.organization_id = p_organization_id
          and ur.user_id = (select auth.uid())
          and rp.permission_code = p_permission
      )
      and private.tenant_user_mfa_gate_satisfied(p_organization_id, (select auth.uid()))
    )
    or (
      p_permission in ('members.read', 'finance.read', 'reports.read')
      and private.has_active_support_session(p_organization_id, 'read_only')
    );
$$;

create or replace function private.is_tenant_user(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.user_roles ur
    where ur.organization_id = p_organization_id
      and ur.user_id = (select auth.uid())
  )
  and private.tenant_user_mfa_gate_satisfied(p_organization_id, (select auth.uid()));
$$;

-- MFA-02 independent privileged path: claim_onboarding_invite (service_role)
-- must also require enrolled status and an intact verified authorized factor.
create or replace function public.claim_onboarding_invite(p_run_id uuid, p_actor uuid)
returns table (job_id uuid, recipient text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.saas_onboarding_runs%rowtype;
  v_email text;
  v_job uuid;
  v_block text;
begin
  if not exists (
    select 1
    from public.platform_staff ps
    join auth.mfa_factors f
      on f.id = ps.mfa_authorized_factor_id
     and f.user_id = ps.user_id
    where ps.user_id = p_actor
      and ps.role = 'MASTER'
      and ps.active
      and ps.mfa_enrollment_status = 'enrolled'
      and ps.mfa_authorized_factor_id is not null
      and f.factor_type::text = 'totp'
      and f.status::text = 'verified'
  ) then
    raise exception 'active enrolled Master with verified MFA required' using errcode = '42501';
  end if;

  select * into v_run from public.saas_onboarding_runs
  where id = p_run_id for update;

  if not found or v_run.status <> 'awaiting_invite'
     or v_run.current_step <> 'invite' or v_run.organization_id is null then
    return;
  end if;

  v_email := lower(btrim(v_run.invite_email));
  if v_email is null or length(v_email) > 254
     or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    return;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('onboarding-invite-email:' || v_email, 0));

  if exists (select 1 from auth.users where lower(btrim(email)) = v_email) then
    v_block := 'invite_existing_account';
  elsif exists (
    select 1 from public.saas_jobs j
    join public.saas_onboarding_runs r on j.correlation_id = r.id::text
      and j.organization_id = r.organization_id
      and j.idempotency_key = 'onboarding-invite:' || r.id::text
    where j.job_type = 'onboarding_invite'
      and j.attempts > 0
      and lower(btrim(r.invite_email)) = v_email
  ) then
    v_block := 'invite_recipient_reserved';
  end if;

  update public.saas_jobs j
  set status = case when v_block is null then 'running' else 'failed' end,
      attempts = case when v_block is null then 1 else 0 end,
      locked_at = case when v_block is null then now() end,
      completed_at = case when v_block is not null then now() end,
      last_error_code = coalesce(v_block, 'invite_outcome_unknown')
  where j.job_type = 'onboarding_invite'
    and j.organization_id = v_run.organization_id
    and j.idempotency_key = 'onboarding-invite:' || p_run_id::text
    and j.correlation_id = p_run_id::text
    and j.sanitized_payload->>'onboarding_run_id' = p_run_id::text
    and j.status = 'queued' and j.attempts = 0 and j.run_at <= now()
  returning j.id into v_job;

  if v_job is not null then
    insert into public.saas_onboarding_step_events
      (onboarding_run_id, step, event_type, sanitized_summary, actor_user_id)
    values (p_run_id, 'invite', case when v_block is null then 'started' else 'failed' end,
      jsonb_build_object('job_id', v_job, 'outcome', coalesce(v_block, 'reserved')), p_actor);
  end if;

  if v_job is not null and v_block is null then
    return query select v_job, v_email;
  end if;
end;
$$;

revoke all on function public.claim_onboarding_invite(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_onboarding_invite(uuid, uuid) to service_role;

-- Exclude un-enrolled/recovery-locked staff from support assignment directory
create or replace function public.list_platform_support_staff()
returns table (user_id uuid, role text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;
  if not (private.is_platform_staff('MASTER') or private.is_platform_staff('SUPPORT')) then
    raise exception 'platform permission denied' using errcode = '42501';
  end if;

  return query
  select ps.user_id, ps.role
  from public.platform_staff ps
  where ps.active
    and ps.mfa_enrollment_status = 'enrolled'
    and ps.mfa_authorized_factor_id is not null
    and ps.role in ('MASTER', 'SUPPORT')
  order by ps.role, ps.user_id;
end;
$$;

revoke all on function public.list_platform_support_staff() from public, anon;
grant execute on function public.list_platform_support_staff() to authenticated;

-- RLS policies using the hardened private.is_platform_staff('MASTER')
drop policy if exists mfa_enrollment_authorizations_select on public.mfa_enrollment_authorizations;
create policy mfa_enrollment_authorizations_select
  on public.mfa_enrollment_authorizations
  for select to authenticated
  using (private.is_platform_staff('MASTER'));

drop policy if exists tenant_privileged_mfa_states_select on public.tenant_privileged_mfa_states;
create policy tenant_privileged_mfa_states_select
  on public.tenant_privileged_mfa_states
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or private.is_platform_staff('MASTER')
  );

-- ----------------------------------------------------------------------------
-- 7. MFA-08 / R1-04 / R1-05: Server-side operational_purpose protection,
--    deterministic recovery eligibility (ZERO hardcoded UUIDs), canonical
--    ADMIN verification, and multi-org/mixed-scope identity block.
-- ----------------------------------------------------------------------------

create or replace function private.m05_is_homologation_fixture_text(p_text text)
returns boolean
language sql
immutable
security definer
set search_path = ''
as $$
  select coalesce(p_text, '') ~* '(^|[^a-z0-9_])(h01|h02|homologacao|homologação|ficticio|fictício|ficticia|fictícia|fictional|fixture|qa_only|qa-only|ensaio_qa|teste_isolado)([^a-z0-9_]|$)';
$$;

revoke all on function private.m05_is_homologation_fixture_text(text) from public, anon, authenticated;

-- R1-05: Guard trigger protecting operational_purpose immutability and
-- forbidding 'legacy_unclassified' on any new post-migration INSERT.
create or replace function private.guard_saas_access_recovery_operational_purpose()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- Preserve the dedicated, already-authorized compromised-access revocation path.
    -- Its existing ADR-0057 security guard still validates the authenticated actor,
    -- permission and terminal status. A revocation is never recovery authorization.
    if new.recovery_kind = 'compromised_revocation' and new.status = 'revoked_access' then
      if new.operational_purpose is distinct from 'legacy_unclassified'
         and new.operational_purpose is distinct from 'security_revocation' then
        raise exception 'invalid purpose for terminal security revocation' using errcode = '22023';
      end if;
      new.operational_purpose := 'security_revocation';
      return new;
    end if;

    if new.operational_purpose is null or new.operational_purpose = 'legacy_unclassified' then
      raise exception 'new recovery requests must declare an explicit server-assigned operational_purpose'
        using errcode = '22023';
    end if;
    if new.operational_purpose not in ('production_recovery', 'qa_homologation_fixture') then
      raise exception 'invalid recovery operational_purpose' using errcode = '22023';
    end if;
    if new.operational_purpose = 'production_recovery'
       and (
         private.m05_is_homologation_fixture_text(new.notes)
         or private.m05_is_homologation_fixture_text(new.evidence_primary_ref)
         or private.m05_is_homologation_fixture_text(new.secondary_notes)
         or private.m05_is_homologation_fixture_text(new.evidence_secondary_ref)
       ) then
      raise exception 'homologation or fictional fixture markers cannot be classified as production_recovery'
        using errcode = '22023';
    end if;
    return new;
  end if;

  if new.operational_purpose is distinct from old.operational_purpose then
    raise exception 'recovery operational_purpose is immutable' using errcode = '55000';
  end if;

  return new;
end;
$$;

revoke all on function private.guard_saas_access_recovery_operational_purpose() from public, anon, authenticated;

drop trigger if exists saas_access_recovery_requests_purpose_guard on public.saas_access_recovery_requests;
create trigger saas_access_recovery_requests_purpose_guard
  before insert or update on public.saas_access_recovery_requests
  for each row execute function private.guard_saas_access_recovery_operational_purpose();

-- R1-05: New requests require an explicit, validated purpose from the authenticated MASTER.
-- No text heuristic or omitted purpose can grant operational recovery eligibility.
create or replace function public.register_privileged_recovery_decision_idempotent(
  p_organization_id uuid,
  p_target_user_id uuid,
  p_account_tier text,
  p_recovery_kind text,
  p_decision text,
  p_evidence_primary_type text,
  p_evidence_primary_ref text,
  p_evidence_secondary_type text,
  p_evidence_secondary_ref text,
  p_verified_by_secondary uuid,
  p_notes text,
  p_idempotency_key text,
  p_operational_purpose text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_now timestamptz := now();
  v_existing jsonb;
  v_id uuid;
  v_ev1_type text;
  v_ev1_ref text;
  v_clean_notes text;
  v_operational_purpose text;
  v_primary_fp text;
  v_result jsonb;
begin
  -- Authorization ALWAYS runs before idempotency lookup
  perform private.require_platform_staff('MASTER');

  if p_target_user_id is null then
    raise exception 'target user id required' using errcode = '22023';
  end if;
  if p_organization_id is not null
     and not exists (select 1 from public.organizations o where o.id = p_organization_id) then
    raise exception 'organization not found' using errcode = '23503';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_target_user_id) then
    raise exception 'target user not found' using errcode = '23503';
  end if;
  if p_account_tier not in ('tenant_admin', 'platform_master', 'platform_support', 'tenant_member') then
    raise exception 'invalid account tier' using errcode = '22023';
  end if;
  if p_recovery_kind not in ('mfa_reset_review', 'privileged_recovery', 'compromised_revocation') then
    raise exception 'invalid recovery kind' using errcode = '22023';
  end if;

  if p_decision = 'approved_awaiting_owner_mfa' then
    raise exception 'privileged recovery cannot be approved unilaterally; register pending_dual_evidence and complete independent second MASTER AAL2 approval'
      using errcode = '22023';
  end if;
  if p_decision not in ('pending_dual_evidence', 'rejected') then
    raise exception 'invalid initial decision status' using errcode = '22023';
  end if;

  if p_verified_by_secondary is not null then
    raise exception 'secondary operator identity cannot be self-declared on initial request; second MASTER must authenticate independently'
      using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_evidence_secondary_type, '')), '') is not null
     or nullif(btrim(coalesce(p_evidence_secondary_ref, '')), '') is not null then
    raise exception 'secondary evidence must be submitted independently by the second MASTER operator'
      using errcode = '22023';
  end if;

  v_ev1_type := btrim(coalesce(p_evidence_primary_type, ''));
  v_ev1_ref := btrim(coalesce(p_evidence_primary_ref, ''));
  v_clean_notes := btrim(coalesce(p_notes, ''));

  if length(v_ev1_type) not between 3 and 100
     or length(v_ev1_ref) not between 3 and 160 then
    raise exception 'primary evidence is required' using errcode = '22023';
  end if;
  if length(v_clean_notes) not between 5 and 500 then
    raise exception 'notes must be between 5 and 500 characters' using errcode = '22023';
  end if;
  if private.m05_has_secret_pattern(v_ev1_ref)
     or private.m05_has_secret_pattern(v_clean_notes) then
    raise exception 'recovery records cannot contain passwords, OTPs, tokens or secrets' using errcode = '22023';
  end if;

  -- The primary MASTER explicitly attests the purpose; the server validates
  -- and persists it immutably. Text checks are only a supplementary rejection.
  if p_operational_purpose is null
     or p_operational_purpose not in ('production_recovery', 'qa_homologation_fixture') then
    raise exception 'explicit operational purpose required for new recovery request' using errcode = '22023';
  end if;
  v_operational_purpose := p_operational_purpose;
  if v_operational_purpose = 'production_recovery'
     and (private.m05_is_homologation_fixture_text(v_clean_notes)
       or private.m05_is_homologation_fixture_text(v_ev1_ref)) then
    raise exception 'homologation or fictional fixture markers cannot be classified as production_recovery'
      using errcode = '22023';
  end if;

  v_existing := private.m05_idempotency_begin(
    coalesce(p_organization_id::text, 'platform'),
    'register_privileged_recovery_decision',
    p_idempotency_key,
    jsonb_build_object(
      'organization_id', p_organization_id,
      'target_user_id', p_target_user_id,
      'account_tier', p_account_tier,
      'recovery_kind', p_recovery_kind,
      'decision', p_decision,
      'operational_purpose', v_operational_purpose,
      'evidence_primary_type', v_ev1_type,
      'evidence_primary_ref', v_ev1_ref,
      'notes', v_clean_notes
    )
  );
  if v_existing is not null then
    return v_existing;
  end if;

  insert into public.saas_access_recovery_requests (
    organization_id, target_user_id, account_tier, recovery_kind, status,
    operational_purpose,
    evidence_primary_type, evidence_primary_ref,
    evidence_secondary_type, evidence_secondary_ref,
    verified_by_primary, primary_verified_at,
    verified_by_secondary, secondary_decision, secondary_verified_at, secondary_notes, secondary_auth_aal,
    dual_approval_verified, requires_owner_mfa_reenroll, notes
  ) values (
    p_organization_id, p_target_user_id, p_account_tier, p_recovery_kind, p_decision,
    v_operational_purpose,
    v_ev1_type, v_ev1_ref,
    null, null,
    v_user, v_now,
    null, null, null, null, null,
    false, true, v_clean_notes
  )
  returning id into v_id;

  v_primary_fp := private.m05_recovery_evidence_fingerprint(
    v_id,
    p_organization_id,
    p_target_user_id,
    p_account_tier,
    p_recovery_kind,
    v_ev1_type,
    v_ev1_ref,
    null,
    null
  );

  insert into public.saas_access_recovery_approvals (
    recovery_request_id, approval_stage, decision,
    approver_user_id, approver_auth_aal,
    evidence_type, evidence_ref, evidence_fingerprint,
    notes, decided_at
  ) values (
    v_id, 'primary_request', p_decision,
    v_user, 'aal2',
    v_ev1_type, v_ev1_ref, v_primary_fp,
    v_clean_notes, v_now
  );

  insert into public.saas_master_audit_logs (
    staff_user_id, organization_id, action, resource_type, resource_id, metadata
  ) values (
    v_user, p_organization_id, 'access.recovery_decision_recorded', 'saas_access_recovery_requests', v_id::text,
    jsonb_build_object(
      'stage', 'primary_request',
      'account_tier', p_account_tier,
      'recovery_kind', p_recovery_kind,
      'status', p_decision,
      'operational_purpose', v_operational_purpose,
      'verified_by_primary', v_user,
      'primary_verified_at', v_now,
      'primary_auth_aal', 'aal2',
      'evidence_fingerprint', v_primary_fp,
      'requires_owner_mfa_reenroll', true,
      'dual_approval_verified', false
    )
  );

  v_result := jsonb_build_object(
    'recovery_id', v_id,
    'status', p_decision,
    'operational_purpose', v_operational_purpose,
    'verified_by_primary', v_user,
    'primary_verified_at', v_now,
    'dual_approval_verified', false,
    'requires_owner_mfa_reenroll', true,
    'evidence_fingerprint', v_primary_fp
  );
  perform private.m05_idempotency_complete(coalesce(p_organization_id::text, 'platform'), p_idempotency_key, v_result);
  return v_result;
end;
$$;

revoke all on function public.register_privileged_recovery_decision_idempotent(
  uuid, uuid, text, text, text, text, text, text, text, uuid, text, text, text
) from public, anon;
grant execute on function public.register_privileged_recovery_decision_idempotent(
  uuid, uuid, text, text, text, text, text, text, text, uuid, text, text, text
) to authenticated;

-- Older clients must fail closed; absence of a purpose is never operational intent.
create or replace function public.register_privileged_recovery_decision_idempotent(
  p_organization_id uuid,
  p_target_user_id uuid,
  p_account_tier text,
  p_recovery_kind text,
  p_decision text,
  p_evidence_primary_type text,
  p_evidence_primary_ref text,
  p_evidence_secondary_type text,
  p_evidence_secondary_ref text,
  p_verified_by_secondary uuid,
  p_notes text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_platform_staff('MASTER');
  raise exception 'explicit operational purpose required for new recovery request' using errcode = '22023';
end;
$$;

revoke all on function public.register_privileged_recovery_decision_idempotent(
  uuid, uuid, text, text, text, text, text, text, text, uuid, text, text
) from public, anon;
grant execute on function public.register_privileged_recovery_decision_idempotent(
  uuid, uuid, text, text, text, text, text, text, text, uuid, text, text
) to authenticated;

create or replace function private.recovery_mfa_eligibility(p_recovery_id uuid)
returns table (
  eligible boolean,
  ineligible_reason text,
  approval_expires_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_req public.saas_access_recovery_requests%rowtype;
  v_expires_at timestamptz;
begin
  select * into v_req
  from public.saas_access_recovery_requests r
  where r.id = p_recovery_id;

  if not found then
    return query select false, 'not_found'::text, null::timestamptz;
    return;
  end if;

  if v_req.secondary_verified_at is not null then
    v_expires_at := v_req.secondary_verified_at + interval '72 hours';
  else
    v_expires_at := null;
  end if;

  if v_req.status <> 'approved_awaiting_owner_mfa' then
    return query select false, 'status_not_approved'::text, v_expires_at;
    return;
  end if;

  if v_req.recovery_kind not in ('mfa_reset_review', 'privileged_recovery')
     or v_req.requires_owner_mfa_reenroll is distinct from true then
    return query select false, 'recovery_kind_not_mfa'::text, v_expires_at;
    return;
  end if;

  if not private.is_privileged_recovery_dual_approved(v_req.id) then
    return query select false, 'legacy_unverified_approval'::text, v_expires_at;
    return;
  end if;

  -- R1-05 PRIMARY deterministic server classification check:
  -- Historical rows ('legacy_unclassified') and QA fixtures are NEVER eligible.
  if v_req.operational_purpose = 'legacy_unclassified' then
    return query select false, 'unclassified_historical_record'::text, v_expires_at;
    return;
  end if;

  if v_req.operational_purpose = 'qa_homologation_fixture' then
    return query select false, 'homologation_fixture'::text, v_expires_at;
    return;
  end if;

  if v_req.operational_purpose <> 'production_recovery' then
    return query select false, 'invalid_operational_purpose'::text, v_expires_at;
    return;
  end if;

  -- Complementary textual defense (secondary layer, never primary authorization)
  if private.m05_is_homologation_fixture_text(v_req.notes)
     or private.m05_is_homologation_fixture_text(v_req.secondary_notes)
     or private.m05_is_homologation_fixture_text(v_req.evidence_primary_ref)
     or private.m05_is_homologation_fixture_text(v_req.evidence_secondary_ref) then
    return query select false, 'homologation_fixture'::text, v_expires_at;
    return;
  end if;

  if v_expires_at is null or v_expires_at <= now() then
    return query select false, 'approval_expired'::text, v_expires_at;
    return;
  end if;

  if exists (
    select 1
    from public.mfa_enrollment_authorizations a
    where a.recovery_request_id = v_req.id
  ) then
    return query select false, 'already_used'::text, v_expires_at;
    return;
  end if;

  if v_req.account_tier not in ('platform_master', 'platform_support', 'tenant_admin') then
    return query select false, 'unsupported_account_tier'::text, v_expires_at;
    return;
  end if;

  if v_req.account_tier = 'platform_master' then
    if not exists (
      select 1
      from public.platform_staff s
      where s.user_id = v_req.target_user_id
        and s.active = true
        and s.role = 'MASTER'
    ) then
      return query select false, 'target_account_ineligible'::text, v_expires_at;
      return;
    end if;
  elsif v_req.account_tier = 'platform_support' then
    if not exists (
      select 1
      from public.platform_staff s
      where s.user_id = v_req.target_user_id
        and s.active = true
        and s.role = 'SUPPORT'
    ) then
      return query select false, 'target_account_ineligible'::text, v_expires_at;
      return;
    end if;
  elsif v_req.account_tier = 'tenant_admin' then
    if v_req.organization_id is null then
      return query select false, 'target_account_ineligible'::text, v_expires_at;
      return;
    end if;

    if exists (
      select 1
      from public.saas_access_recovery_requests rev
      where rev.organization_id = v_req.organization_id
        and rev.target_user_id = v_req.target_user_id
        and rev.status = 'revoked_access'
        and rev.created_at > v_req.secondary_verified_at
    ) then
      return query select false, 'superseded_by_revocation'::text, v_expires_at;
      return;
    end if;

    -- R1-04: Must hold canonical ADMIN role in the requested organization (not just any user_roles row)
    if not exists (
      select 1
      from public.user_roles ur
      join public.roles r
        on r.id = ur.role_id
       and r.organization_id = ur.organization_id
      where ur.organization_id = v_req.organization_id
        and ur.user_id = v_req.target_user_id
        and r.code = 'ADMIN'
    ) then
      return query select false, 'target_account_ineligible'::text, v_expires_at;
      return;
    end if;

    -- R1-04: Block single-org tenant_admin global Auth factor recovery when the
    -- global identity holds bindings in multiple organizations or active platform_staff
    if (
      select count(distinct ur.organization_id)
      from public.user_roles ur
      where ur.user_id = v_req.target_user_id
    ) > 1 or exists (
      select 1
      from public.platform_staff ps
      where ps.user_id = v_req.target_user_id
        and ps.active = true
    ) then
      return query select false, 'multi_org_identity_blocked'::text, v_expires_at;
      return;
    end if;
  end if;

  return query select true, null::text, v_expires_at;
end;
$$;

revoke all on function private.recovery_mfa_eligibility(uuid) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 8. Defense-in-depth Trigger Guards on mfa_enrollment_authorizations,
--    platform_staff, and tenant_privileged_mfa_states
-- ----------------------------------------------------------------------------

create or replace function private.guard_mfa_enrollment_authorizations()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_staff public.platform_staff%rowtype;
  v_req public.saas_access_recovery_requests%rowtype;
  v_elig record;
  v_verified_session_id uuid;
begin
  if tg_op = 'DELETE' then
    raise exception 'MFA enrollment authorizations are immutable and cannot be deleted'
      using errcode = '55000';
  end if;

  if private.m05_has_secret_pattern(new.notes)
     or private.m05_has_secret_pattern(new.revocation_reason) then
    raise exception 'MFA enrollment records cannot contain passwords, OTPs, tokens or secrets'
      using errcode = '22023';
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'authorized' then
      raise exception 'new MFA enrollment authorization must start in authorized status'
        using errcode = '22023';
    end if;

    if v_uid is null or v_uid <> new.authorized_by then
      raise exception 'authorizer identity must match authenticated session'
        using errcode = '42501';
    end if;

    if new.authorized_by = new.target_user_id then
      raise exception 'operator cannot self-authorize MFA enrollment'
        using errcode = '42501';
    end if;

    if not private.has_aal2() or not private.is_platform_staff('MASTER') then
      raise exception 'active MASTER with AAL2 required to authorize MFA enrollment'
        using errcode = '42501';
    end if;

    if new.expires_at <= now() then
      raise exception 'MFA enrollment authorization expiration must be in the future'
        using errcode = '22023';
    end if;

    if new.flow_kind = 'initial_provisioning' then
      if new.recovery_request_id is not null or new.organization_id is not null then
        raise exception 'initial provisioning authorization must not reference a recovery request or organization'
          using errcode = '22023';
      end if;

      select * into v_staff
      from public.platform_staff s
      where s.user_id = new.target_user_id;

      if not found
         or not v_staff.active
         or v_staff.mfa_enrollment_status <> 'pending_initial_enrollment'
         or v_staff.mfa_authorized_factor_id is not null
         or v_staff.mfa_enrolled_at is not null then
        raise exception 'initial MFA enrollment requires an active platform staff account pending initial enrollment'
          using errcode = '42501';
      end if;

      if exists (
        select 1
        from public.mfa_enrollment_authorizations prior
        where prior.target_user_id = new.target_user_id
          and prior.status = 'completed'
      ) then
        raise exception 'initial MFA enrollment cannot be re-issued for an already enrolled identity'
          using errcode = '42501';
      end if;

      if exists (
        select 1
        from auth.mfa_factors f
        where f.user_id = new.target_user_id
          and f.status::text = 'verified'
      ) then
        raise exception 'initial MFA enrollment cannot be issued when a verified MFA factor already exists'
          using errcode = '42501';
      end if;
    elsif new.flow_kind = 'authorized_recovery' then
      if new.recovery_request_id is null then
        raise exception 'authorized recovery MFA enrollment requires a dual-approved recovery request'
          using errcode = '22023';
      end if;

      select * into v_req
      from public.saas_access_recovery_requests r
      where r.id = new.recovery_request_id;

      if not found then
        raise exception 'recovery request not found' using errcode = '23503';
      end if;

      if v_req.target_user_id <> new.target_user_id then
        raise exception 'recovery request does not belong to target user'
          using errcode = '42501';
      end if;

      select * into v_elig
      from private.recovery_mfa_eligibility(v_req.id);

      if not coalesce(v_elig.eligible, false) then
        raise exception 'recovery request is not eligible for MFA re-enrollment (%)',
          coalesce(v_elig.ineligible_reason, 'ineligible')
          using errcode = '42501';
      end if;

      if v_req.account_tier = 'tenant_admin'
         and new.organization_id is distinct from v_req.organization_id then
        raise exception 'tenant recovery MFA authorization must bind to recovery organization'
          using errcode = '22023';
      end if;
    else
      raise exception 'invalid MFA enrollment flow kind' using errcode = '22023';
    end if;

    return new;
  end if;

  -- UPDATE path: strict metadata immutability and terminal state protection
  if new.id is distinct from old.id
     or new.target_user_id is distinct from old.target_user_id
     or new.flow_kind is distinct from old.flow_kind
     or new.recovery_request_id is distinct from old.recovery_request_id
     or new.organization_id is distinct from old.organization_id
     or new.prior_factor_id is distinct from old.prior_factor_id
     or new.expected_old_factor_ids is distinct from old.expected_old_factor_ids
     or new.authorized_by is distinct from old.authorized_by
     or new.authorized_at is distinct from old.authorized_at
     or new.expires_at is distinct from old.expires_at
     or new.notes is distinct from old.notes then
    raise exception 'MFA enrollment authorization metadata is immutable'
      using errcode = '55000';
  end if;

  if old.status <> 'authorized' then
    raise exception 'finalized MFA enrollment authorization is immutable'
      using errcode = '55000';
  end if;

  -- Authorized administrative factor reset / reconciliation progress update (status stays 'authorized')
  if new.status = 'authorized' then
    if old.flow_kind <> 'authorized_recovery' then
      raise exception 'factor reset updates apply only to authorized recovery flows'
        using errcode = '42501';
    end if;
    if new.old_factors_reset_status is not distinct from old.old_factors_reset_status
       and new.old_factors_reset_claim_id is not distinct from old.old_factors_reset_claim_id
       and new.old_factors_reset_claimed_at is not distinct from old.old_factors_reset_claimed_at
       and new.old_factors_reset_claimed_by is not distinct from old.old_factors_reset_claimed_by
       and new.old_factors_reset_attempt_count is not distinct from old.old_factors_reset_attempt_count
       and new.old_factors_reset_reconciled_at is not distinct from old.old_factors_reset_reconciled_at
       and new.old_factors_reset_last_outcome is not distinct from old.old_factors_reset_last_outcome
       and new.old_factors_cleared_at is not distinct from old.old_factors_cleared_at
       and new.old_factors_cleared_by is not distinct from old.old_factors_cleared_by
       and new.deleted_factor_ids is not distinct from old.deleted_factor_ids
       and new.sessions_revocation_verified is not distinct from old.sessions_revocation_verified then
      return new;
    end if;
    if old.old_factors_reset_status = 'completed' then
      raise exception 'completed factor reset metadata is immutable' using errcode = '55000';
    end if;
    if not (coalesce(new.deleted_factor_ids, '{}'::uuid[]) <@ old.expected_old_factor_ids) then
      raise exception 'deleted_factor_ids cannot include factors outside authorized expected_old_factor_ids'
        using errcode = '42501';
    end if;
    if new.old_factors_reset_status = 'completed' then
      if new.old_factors_cleared_at is null
         or new.old_factors_cleared_by is null
         or new.old_factors_cleared_by = old.target_user_id
         or new.sessions_revocation_verified is distinct from true then
        raise exception 'completed factor reset requires operator audit metadata and verified session revocation'
          using errcode = '22023';
      end if;
    end if;
    return new;
  end if;

  if new.status = 'completed' then
    if v_uid is null or v_uid <> old.target_user_id then
      raise exception 'only the authorized target user can complete MFA enrollment'
        using errcode = '42501';
    end if;

    if not private.has_aal2() then
      raise exception 'AAL2 session required to complete MFA enrollment'
        using errcode = '42501';
    end if;

    if now() > old.expires_at then
      raise exception 'MFA enrollment authorization has expired'
        using errcode = '55000';
    end if;

    if old.flow_kind = 'authorized_recovery'
       and old.old_factors_reset_status not in ('not_needed', 'completed') then
      raise exception 'old verified MFA factors must be administratively removed before completing recovery'
        using errcode = '42501';
    end if;

    if new.completed_factor_id is null
       or new.completed_session_id is null
       or new.completed_auth_aal is distinct from 'aal2'
       or new.completed_at is null then
      raise exception 'complete AAL2 factor and session confirmation metadata is required'
        using errcode = '22023';
    end if;

    v_verified_session_id := private.verify_enrollment_factor_and_session(
      old.target_user_id,
      new.completed_factor_id,
      old.authorized_at,
      old.flow_kind,
      old.prior_factor_id
    );
    if new.completed_session_id is distinct from v_verified_session_id then
      raise exception 'completed session identifier must match verified auth session'
        using errcode = '42501';
    end if;

    if old.flow_kind = 'authorized_recovery'
       and not private.is_privileged_recovery_dual_approved(old.recovery_request_id) then
      raise exception 'verified dual-approved recovery request required to complete MFA re-enrollment'
        using errcode = '42501';
    end if;
  elsif new.status = 'revoked' then
    if v_uid is null or v_uid <> new.revoked_by then
      raise exception 'revoking operator identity must match authenticated session'
        using errcode = '42501';
    end if;

    if not private.has_aal2() or not private.is_platform_staff('MASTER') then
      raise exception 'active MASTER with AAL2 required to revoke MFA enrollment authorization'
        using errcode = '42501';
    end if;

    if new.revoked_at is null
       or new.revocation_reason is null
       or length(btrim(new.revocation_reason)) not between 5 and 500 then
      raise exception 'revocation reason between 5 and 500 characters is required'
        using errcode = '22023';
    end if;
  elsif new.status = 'expired' then
    if now() <= old.expires_at then
      raise exception 'authorization cannot be marked expired before expires_at'
        using errcode = '55000';
    end if;
  else
    raise exception 'invalid MFA enrollment authorization state transition'
      using errcode = '22023';
  end if;

  return new;
end;
$$;

revoke all on function private.guard_mfa_enrollment_authorizations() from public, anon, authenticated;

drop trigger if exists mfa_enrollment_authorizations_security_guard on public.mfa_enrollment_authorizations;
create trigger mfa_enrollment_authorizations_security_guard
  before insert or update or delete on public.mfa_enrollment_authorizations
  for each row execute function private.guard_mfa_enrollment_authorizations();

-- MFA-01 & MFA-02 guard trigger on public.platform_staff (INSERT and UPDATE)
create or replace function private.guard_platform_staff_mfa_transitions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' then
    if new.mfa_enrollment_status is distinct from 'pending_initial_enrollment'
       or new.mfa_authorized_factor_id is not null
       or new.mfa_enrolled_at is not null
       or new.mfa_recovery_request_id is not null then
      raise exception 'new platform staff accounts must start in pending_initial_enrollment status'
        using errcode = '42501';
    end if;
    new.mfa_policy_updated_at := now();
    return new;
  end if;

  if new.user_id is distinct from old.user_id then
    raise exception 'platform staff user_id is immutable' using errcode = '55000';
  end if;

  -- Reactivating an enrolled operator requires their bound factor to still be verified
  if old.active = false
     and new.active = true
     and new.mfa_enrollment_status = 'enrolled' then
    if new.mfa_authorized_factor_id is null
       or not exists (
         select 1
         from auth.mfa_factors f
         where f.id = new.mfa_authorized_factor_id
           and f.user_id = new.user_id
           and f.factor_type::text = 'totp'
           and f.status::text = 'verified'
       ) then
      raise exception 'cannot reactivate enrolled platform staff without an intact verified authorized MFA factor'
        using errcode = '42501';
    end if;
  end if;

  if new.mfa_enrollment_status is not distinct from old.mfa_enrollment_status
     and new.mfa_authorized_factor_id is not distinct from old.mfa_authorized_factor_id
     and new.mfa_enrolled_at is not distinct from old.mfa_enrolled_at
     and new.mfa_recovery_request_id is not distinct from old.mfa_recovery_request_id then
    return new;
  end if;

  if old.mfa_enrollment_status <> 'pending_initial_enrollment'
     and new.mfa_enrollment_status = 'pending_initial_enrollment' then
    raise exception 'cannot downgrade platform staff MFA status back to pending_initial_enrollment'
      using errcode = '55000';
  end if;

  if old.mfa_enrollment_status = 'enrolled'
     and new.mfa_enrollment_status = 'enrolled'
     and new.mfa_authorized_factor_id is distinct from old.mfa_authorized_factor_id then
    raise exception 'cannot swap authorized MFA factor without dual-approved recovery flow'
      using errcode = '42501';
  end if;

  if new.mfa_enrollment_status = 'recovery_pending_reenroll' then
    if v_uid is null or v_uid = new.user_id then
      raise exception 'another active MASTER in AAL2 must initiate MFA recovery re-enrollment'
        using errcode = '42501';
    end if;
    if not private.has_aal2() or not private.is_platform_staff('MASTER') then
      raise exception 'active MASTER with AAL2 required to place staff account in recovery_pending_reenroll'
        using errcode = '42501';
    end if;
    if new.mfa_authorized_factor_id is not null then
      raise exception 'authorized MFA factor must be cleared during recovery_pending_reenroll'
        using errcode = '22023';
    end if;
    if new.mfa_recovery_request_id is null
       or not private.is_privileged_recovery_dual_approved(new.mfa_recovery_request_id) then
      raise exception 'verified dual-approved recovery request required for recovery_pending_reenroll'
        using errcode = '42501';
    end if;
    if not exists (
      select 1
      from public.mfa_enrollment_authorizations a
      where a.target_user_id = new.user_id
        and a.flow_kind = 'authorized_recovery'
        and a.recovery_request_id = new.mfa_recovery_request_id
        and a.status = 'authorized'
        and a.expires_at > now()
    ) then
      raise exception 'active authorized_recovery enrollment authorization required'
        using errcode = '42501';
    end if;
  elsif old.mfa_enrollment_status <> 'enrolled'
        and new.mfa_enrollment_status = 'enrolled' then
    if v_uid is null or v_uid <> new.user_id or not private.has_aal2() then
      raise exception 'target user AAL2 confirmation required to mark MFA enrolled'
        using errcode = '42501';
    end if;
    if new.mfa_enrolled_at is null
       or new.mfa_authorized_factor_id is null
       or new.mfa_recovery_request_id is not null then
      raise exception 'enrolled status requires mfa_authorized_factor_id, mfa_enrolled_at and cleared recovery reference'
        using errcode = '22023';
    end if;
    if not private.has_verified_authorized_mfa_session(new.user_id, new.mfa_authorized_factor_id) then
      raise exception 'enrolled transition requires active verified AAL2 session bound to authorized factor'
        using errcode = '42501';
    end if;
    if old.mfa_enrollment_status = 'pending_initial_enrollment' then
      if not exists (
        select 1
        from public.mfa_enrollment_authorizations a
        where a.target_user_id = new.user_id
          and a.flow_kind = 'initial_provisioning'
          and a.status = 'completed'
          and a.completed_auth_aal = 'aal2'
          and a.completed_factor_id = new.mfa_authorized_factor_id
          and a.completed_session_id = private.current_auth_session_id()
      ) then
        raise exception 'completed initial_provisioning authorization required before enrolled transition'
          using errcode = '42501';
      end if;
    elsif old.mfa_enrollment_status = 'recovery_pending_reenroll' then
      if not exists (
        select 1
        from public.mfa_enrollment_authorizations a
        where a.target_user_id = new.user_id
          and a.flow_kind = 'authorized_recovery'
          and a.recovery_request_id = old.mfa_recovery_request_id
          and a.status = 'completed'
          and a.completed_auth_aal = 'aal2'
          and a.completed_factor_id = new.mfa_authorized_factor_id
          and a.completed_session_id = private.current_auth_session_id()
      ) then
        raise exception 'completed authorized_recovery authorization required before enrolled transition'
          using errcode = '42501';
      end if;
    end if;
  end if;

  new.mfa_policy_updated_at := now();
  return new;
end;
$$;

revoke all on function private.guard_platform_staff_mfa_transitions() from public, anon, authenticated;

drop trigger if exists platform_staff_mfa_transition_guard on public.platform_staff;
create trigger platform_staff_mfa_transition_guard
  before insert or update on public.platform_staff
  for each row execute function private.guard_platform_staff_mfa_transitions();

-- MFA-05 guard trigger on public.tenant_privileged_mfa_states
create or replace function private.guard_tenant_privileged_mfa_states()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if tg_op = 'DELETE' then
    raise exception 'tenant privileged MFA governance records cannot be deleted directly'
      using errcode = '55000';
  end if;

  if tg_op = 'UPDATE'
     and (new.organization_id is distinct from old.organization_id
          or new.user_id is distinct from old.user_id) then
    raise exception 'tenant privileged MFA identity binding is immutable' using errcode = '55000';
  end if;

  if new.mfa_enrollment_status = 'recovery_pending_reenroll' then
    if v_uid is null or v_uid = new.user_id then
      raise exception 'another active MASTER in AAL2 must initiate tenant privileged MFA recovery'
        using errcode = '42501';
    end if;
    if not private.has_aal2() or not private.is_platform_staff('MASTER') then
      raise exception 'active MASTER with AAL2 required for tenant privileged MFA recovery'
        using errcode = '42501';
    end if;
    if new.mfa_authorized_factor_id is not null or new.mfa_recovery_request_id is null then
      raise exception 'recovery_pending_reenroll requires cleared factor and recovery request id'
        using errcode = '22023';
    end if;
    if not private.is_privileged_recovery_dual_approved(new.mfa_recovery_request_id) then
      raise exception 'verified dual-approved recovery request required for tenant privileged MFA recovery'
        using errcode = '42501';
    end if;
    if not exists (
      select 1
      from public.mfa_enrollment_authorizations a
      where a.target_user_id = new.user_id
        and a.organization_id = new.organization_id
        and a.flow_kind = 'authorized_recovery'
        and a.recovery_request_id = new.mfa_recovery_request_id
        and a.status = 'authorized'
        and a.expires_at > now()
    ) then
      raise exception 'active authorized_recovery enrollment authorization required for tenant admin'
        using errcode = '42501';
    end if;
  elsif new.mfa_enrollment_status = 'enrolled' then
    if tg_op = 'INSERT' then
      raise exception 'tenant privileged MFA state cannot be inserted directly as enrolled'
        using errcode = '42501';
    end if;
    if old.mfa_enrollment_status = 'enrolled'
       and new.mfa_authorized_factor_id is distinct from old.mfa_authorized_factor_id then
      raise exception 'cannot swap tenant privileged authorized MFA factor without dual-approved recovery'
        using errcode = '42501';
    end if;
    if v_uid is null or v_uid <> new.user_id or not private.has_aal2() then
      raise exception 'target tenant admin AAL2 confirmation required to complete MFA recovery'
        using errcode = '42501';
    end if;
    if not private.has_verified_authorized_mfa_session(new.user_id, new.mfa_authorized_factor_id) then
      raise exception 'tenant admin enrolled transition requires verified AAL2 session bound to authorized factor'
        using errcode = '42501';
    end if;
    if not exists (
      select 1
      from public.mfa_enrollment_authorizations a
      where a.target_user_id = new.user_id
        and a.organization_id = new.organization_id
        and a.flow_kind = 'authorized_recovery'
        and a.recovery_request_id = old.mfa_recovery_request_id
        and a.status = 'completed'
        and a.completed_auth_aal = 'aal2'
        and a.completed_factor_id = new.mfa_authorized_factor_id
        and a.completed_session_id = private.current_auth_session_id()
    ) then
      raise exception 'completed authorized_recovery authorization required before tenant admin enrolled transition'
        using errcode = '42501';
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

revoke all on function private.guard_tenant_privileged_mfa_states() from public, anon, authenticated;

drop trigger if exists tenant_privileged_mfa_states_security_guard on public.tenant_privileged_mfa_states;
create trigger tenant_privileged_mfa_states_security_guard
  before insert or update or delete on public.tenant_privileged_mfa_states
  for each row execute function private.guard_tenant_privileged_mfa_states();

-- ----------------------------------------------------------------------------
-- 9. Authenticated self-status RPC: read_my_mfa_enrollment_status
--    Reads ONLY auth.uid(). Surfaces both platform_staff and tenant_admin
--    privileged MFA states plus MFA-04 old-factor administrative reset state.
-- ----------------------------------------------------------------------------

create or replace function public.read_my_mfa_enrollment_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_now timestamptz := now();
  v_staff public.platform_staff%rowtype;
  v_has_staff boolean := false;
  v_tenant_state public.tenant_privileged_mfa_states%rowtype;
  v_has_tenant_state boolean := false;
  v_auth public.mfa_enrollment_authorizations%rowtype;
  v_has_active_auth boolean := false;
  v_auth_valid boolean := false;
  v_auth_expired boolean := false;
  v_session_factor_bound boolean := true;
  v_old_factors_reset_required boolean := false;
begin
  if v_uid is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  select * into v_staff
  from public.platform_staff s
  where s.user_id = v_uid
    and s.active = true;
  v_has_staff := found;

  select * into v_tenant_state
  from public.tenant_privileged_mfa_states st
  where st.user_id = v_uid
  order by case when st.mfa_enrollment_status = 'recovery_pending_reenroll' then 0 else 1 end,
           st.updated_at desc
  limit 1;
  v_has_tenant_state := found;

  if v_has_staff and v_staff.mfa_enrollment_status = 'enrolled' and private.has_aal2() then
    v_session_factor_bound := private.has_verified_authorized_mfa_session(
      v_uid,
      v_staff.mfa_authorized_factor_id
    );
  elsif v_has_tenant_state and v_tenant_state.mfa_enrollment_status = 'enrolled' and private.has_aal2() then
    v_session_factor_bound := private.has_verified_authorized_mfa_session(
      v_uid,
      v_tenant_state.mfa_authorized_factor_id
    );
  end if;

  select * into v_auth
  from public.mfa_enrollment_authorizations a
  where a.target_user_id = v_uid
    and a.status = 'authorized'
  order by a.authorized_at desc
  limit 1;
  v_has_active_auth := found;

  if v_has_active_auth then
    if v_auth.expires_at <= v_now then
      v_auth_expired := true;
    elsif v_auth.flow_kind = 'initial_provisioning' then
      v_auth_valid := (
        v_has_staff
        and v_staff.mfa_enrollment_status = 'pending_initial_enrollment'
        and v_staff.mfa_authorized_factor_id is null
        and v_staff.mfa_enrolled_at is null
        and not exists (
          select 1
          from public.mfa_enrollment_authorizations prior
          where prior.target_user_id = v_uid
            and prior.status = 'completed'
        )
      );
    elsif v_auth.flow_kind = 'authorized_recovery' then
      v_auth_valid := (
        v_auth.recovery_request_id is not null
        and private.is_privileged_recovery_dual_approved(v_auth.recovery_request_id)
      );
      if v_auth_valid then
        v_old_factors_reset_required := (
          v_auth.old_factors_reset_status not in ('not_needed', 'completed')
          or (
            cardinality(v_auth.expected_old_factor_ids) > 0
            and exists (
              select 1
              from auth.mfa_factors old_f
              where old_f.user_id = v_uid
                and old_f.id = any(v_auth.expected_old_factor_ids)
                and old_f.status::text = 'verified'
            )
          )
        );
      end if;
    end if;
  else
    select exists (
      select 1
      from public.mfa_enrollment_authorizations a
      where a.target_user_id = v_uid
        and a.status = 'expired'
        and not exists (
          select 1
          from public.mfa_enrollment_authorizations newer
          where newer.target_user_id = v_uid
            and newer.authorized_at > a.authorized_at
            and newer.status = 'completed'
        )
    ) into v_auth_expired;
  end if;

  return jsonb_build_object(
    'is_platform_staff', v_has_staff,
    'is_tenant_privileged_mfa', v_has_tenant_state,
    'tenant_mfa_status', case when v_has_tenant_state then v_tenant_state.mfa_enrollment_status else 'not_applicable' end,
    'tenant_organization_id', case when v_has_tenant_state then v_tenant_state.organization_id else null end,
    'mfa_required', (v_has_staff or v_has_tenant_state or v_auth_valid),
    'staff_mfa_status', case when v_has_staff then v_staff.mfa_enrollment_status else 'not_applicable' end,
    'session_factor_bound', v_session_factor_bound,
    'enrollment_authorized', v_auth_valid,
    'authorization_expired', (not v_auth_valid and v_auth_expired),
    'authorization_id', case when v_auth_valid then v_auth.id else null end,
    'authorization_flow', case when v_auth_valid then v_auth.flow_kind else null end,
    'authorization_expires_at', case when v_auth_valid then v_auth.expires_at else null end,
    'recovery_request_id', case when v_auth_valid then v_auth.recovery_request_id else null end,
    'old_factors_reset_required', (v_auth_valid and v_old_factors_reset_required),
    'old_factors_reset_status', case when v_auth_valid then v_auth.old_factors_reset_status else null end
  );
end;
$$;

revoke all on function public.read_my_mfa_enrollment_status() from public, anon;
grant execute on function public.read_my_mfa_enrollment_status() to authenticated;

-- ----------------------------------------------------------------------------
-- 10. MFA-06 & MFA-01: Governed Platform Staff Provisioning & Directory RPCs
-- ----------------------------------------------------------------------------

create or replace function public.provision_platform_staff_idempotent(
  p_target_user_id uuid,
  p_role text,
  p_notes text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_now timestamptz := now();
  v_clean_notes text := btrim(coalesce(p_notes, ''));
  v_existing jsonb;
  v_result jsonb;
begin
  perform private.require_platform_staff('MASTER');

  if p_target_user_id is null then
    raise exception 'target user id required' using errcode = '22023';
  end if;
  if p_target_user_id = v_actor then
    raise exception 'operator cannot self-provision platform staff role' using errcode = '42501';
  end if;
  if p_role not in ('MASTER', 'SUPPORT', 'BILLING') then
    raise exception 'invalid platform staff role' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_target_user_id) then
    raise exception 'target user not found' using errcode = '23503';
  end if;
  if length(v_clean_notes) not between 5 and 500 then
    raise exception 'provisioning notes must be between 5 and 500 characters' using errcode = '22023';
  end if;
  if private.m05_has_secret_pattern(v_clean_notes) then
    raise exception 'provisioning records cannot contain passwords, OTPs, tokens or secrets'
      using errcode = '22023';
  end if;

  v_existing := private.m05_idempotency_begin(
    'platform_staff_provision',
    'provision_platform_staff',
    p_idempotency_key,
    jsonb_build_object(
      'target_user_id', p_target_user_id,
      'role', p_role,
      'notes', v_clean_notes
    )
  );
  if v_existing is not null then
    return v_existing;
  end if;

  perform pg_advisory_xact_lock(hashtext('platform_staff_provision:' || p_target_user_id::text));

  if exists (select 1 from public.platform_staff s where s.user_id = p_target_user_id) then
    raise exception 'platform staff account already exists for this user' using errcode = 'PT409';
  end if;

  insert into public.platform_staff (
    user_id,
    role,
    active,
    mfa_enrollment_status
  ) values (
    p_target_user_id,
    p_role,
    true,
    'pending_initial_enrollment'
  );

  insert into public.saas_master_audit_logs (
    staff_user_id, organization_id, action, resource_type, resource_id, metadata
  ) values (
    v_actor,
    null,
    'access.platform_staff_provisioned',
    'platform_staff',
    p_target_user_id::text,
    jsonb_build_object(
      'target_user_id', p_target_user_id,
      'role', p_role,
      'mfa_enrollment_status', 'pending_initial_enrollment',
      'provisioned_by', v_actor,
      'provisioned_at', v_now
    )
  );

  v_result := jsonb_build_object(
    'user_id', p_target_user_id,
    'role', p_role,
    'active', true,
    'mfa_enrollment_status', 'pending_initial_enrollment',
    'provisioned_by', v_actor,
    'provisioned_at', v_now
  );

  perform private.m05_idempotency_complete('platform_staff_provision', p_idempotency_key, v_result);
  return v_result;
end;
$$;

revoke all on function public.provision_platform_staff_idempotent(uuid, text, text, text) from public, anon;
grant execute on function public.provision_platform_staff_idempotent(uuid, text, text, text) to authenticated;

create or replace function public.list_platform_staff_mfa_governance(p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_platform_staff('MASTER');

  return coalesce((
    select jsonb_agg(row_json order by created_at asc, user_id asc)
    from (
      select
        s.created_at,
        s.user_id,
        jsonb_build_object(
          'user_id', s.user_id,
          'role', s.role,
          'active', s.active,
          'mfa_enrollment_status', s.mfa_enrollment_status,
          'mfa_enrolled_at', s.mfa_enrolled_at,
          'mfa_recovery_request_id', s.mfa_recovery_request_id,
          'has_bound_verified_factor', (
            s.mfa_authorized_factor_id is not null
            and exists (
              select 1
              from auth.mfa_factors f
              where f.id = s.mfa_authorized_factor_id
                and f.user_id = s.user_id
                and f.factor_type::text = 'totp'
                and f.status::text = 'verified'
            )
          ),
          'active_authorization', (
            select jsonb_build_object(
              'id', a.id,
              'flow_kind', a.flow_kind,
              'expires_at', a.expires_at,
              'old_factors_reset_status', a.old_factors_reset_status
            )
            from public.mfa_enrollment_authorizations a
            where a.target_user_id = s.user_id
              and a.status = 'authorized'
              and a.expires_at > now()
            order by a.authorized_at desc
            limit 1
          ),
          'created_at', s.created_at
        ) as row_json
      from public.platform_staff s
      order by s.created_at asc, s.user_id asc
      limit least(greatest(coalesce(p_limit, 50), 1), 100)
    ) q
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.list_platform_staff_mfa_governance(integer) from public, anon;
grant execute on function public.list_platform_staff_mfa_governance(integer) to authenticated;

-- ----------------------------------------------------------------------------
-- 11. MASTER/AAL2 RPC: authorize_mfa_enrollment_idempotent
--     Enforces MFA-01, MFA-04 (old factor detection), MFA-05 (tenant_admin),
--     and MFA-08 (eligibility & 72h validity window).
-- ----------------------------------------------------------------------------

create or replace function public.authorize_mfa_enrollment_idempotent(
  p_target_user_id uuid,
  p_flow_kind text,
  p_recovery_request_id uuid,
  p_expires_hours integer,
  p_notes text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_now timestamptz := now();
  v_ttl_hours integer := coalesce(p_expires_hours, 24);
  v_clean_notes text := btrim(coalesce(p_notes, ''));
  v_expires_at timestamptz;
  v_existing jsonb;
  v_staff public.platform_staff%rowtype;
  v_has_staff boolean := false;
  v_tenant_state public.tenant_privileged_mfa_states%rowtype;
  v_req public.saas_access_recovery_requests%rowtype;
  v_elig record;
  v_active_auth public.mfa_enrollment_authorizations%rowtype;
  v_prior_factor_id uuid := null;
  v_expected_old_factor_ids uuid[] := '{}'::uuid[];
  v_verified_factor_count integer := 0;
  v_reset_status text := 'not_needed';
  v_auth_org_id uuid := null;
  v_auth_id uuid;
  v_result jsonb;
begin
  -- Authorization ALWAYS runs before idempotency lookup or data reads
  perform private.require_platform_staff('MASTER');

  if p_target_user_id is null then
    raise exception 'target user id required' using errcode = '22023';
  end if;
  if p_target_user_id = v_actor then
    raise exception 'operator cannot self-authorize MFA enrollment' using errcode = '42501';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_target_user_id) then
    raise exception 'target user not found' using errcode = '23503';
  end if;
  if p_flow_kind not in ('initial_provisioning', 'authorized_recovery') then
    raise exception 'invalid MFA enrollment flow kind' using errcode = '22023';
  end if;
  if v_ttl_hours < 1 or v_ttl_hours > 168 then
    raise exception 'authorization TTL must be between 1 and 168 hours' using errcode = '22023';
  end if;
  if length(v_clean_notes) not between 5 and 500 then
    raise exception 'authorization notes must be between 5 and 500 characters' using errcode = '22023';
  end if;
  if private.m05_has_secret_pattern(v_clean_notes) then
    raise exception 'MFA enrollment records cannot contain passwords, OTPs, tokens or secrets'
      using errcode = '22023';
  end if;

  if p_flow_kind = 'initial_provisioning' and p_recovery_request_id is not null then
    raise exception 'initial provisioning authorization must not reference a recovery request'
      using errcode = '22023';
  end if;
  if p_flow_kind = 'authorized_recovery' and p_recovery_request_id is null then
    raise exception 'authorized recovery MFA enrollment requires a recovery request id'
      using errcode = '22023';
  end if;

  v_existing := private.m05_idempotency_begin(
    'mfa_enrollment_auth',
    'authorize_mfa_enrollment',
    p_idempotency_key,
    jsonb_build_object(
      'target_user_id', p_target_user_id,
      'flow_kind', p_flow_kind,
      'recovery_request_id', p_recovery_request_id,
      'expires_hours', v_ttl_hours,
      'notes', v_clean_notes
    )
  );
  if v_existing is not null then
    return v_existing;
  end if;

  -- Serialize concurrent authorizations per target identity
  perform pg_advisory_xact_lock(hashtext('mfa_enrollment_target:' || p_target_user_id::text));

  select * into v_staff
  from public.platform_staff s
  where s.user_id = p_target_user_id
  for update;
  v_has_staff := found;

  if p_flow_kind = 'initial_provisioning' then
    if not v_has_staff
       or not v_staff.active
       or v_staff.mfa_enrollment_status <> 'pending_initial_enrollment'
       or v_staff.mfa_authorized_factor_id is not null
       or v_staff.mfa_enrolled_at is not null then
      raise exception 'initial MFA enrollment requires an active platform staff account pending initial enrollment'
        using errcode = '42501';
    end if;
    if exists (
      select 1
      from public.mfa_enrollment_authorizations prior
      where prior.target_user_id = p_target_user_id
        and prior.status = 'completed'
    ) then
      raise exception 'initial MFA enrollment cannot be re-issued for an already enrolled identity'
        using errcode = '42501';
    end if;
    if exists (
      select 1
      from auth.mfa_factors f
      where f.user_id = p_target_user_id
        and f.status::text = 'verified'
    ) then
      raise exception 'target already has a verified MFA factor; use dual-approved recovery flow instead'
        using errcode = '42501';
    end if;
  else
    select * into v_req
    from public.saas_access_recovery_requests r
    where r.id = p_recovery_request_id
    for update;

    if not found then
      raise exception 'recovery request not found' using errcode = '23503';
    end if;
    if v_req.target_user_id <> p_target_user_id then
      raise exception 'recovery request does not belong to target user' using errcode = '42501';
    end if;

    select * into v_elig
    from private.recovery_mfa_eligibility(v_req.id);

    if not coalesce(v_elig.eligible, false) then
      if v_elig.ineligible_reason = 'already_used' then
        raise exception 'recovery request already used to issue an MFA enrollment authorization'
          using errcode = 'PT409';
      end if;
      raise exception 'recovery request is not eligible for MFA re-enrollment (%)',
        coalesce(v_elig.ineligible_reason, 'ineligible')
        using errcode = '42501';
    end if;

    if v_req.account_tier in ('platform_master', 'platform_support') then
      v_prior_factor_id := v_staff.mfa_authorized_factor_id;
    elsif v_req.account_tier = 'tenant_admin' then
      v_auth_org_id := v_req.organization_id;
      select * into v_tenant_state
      from public.tenant_privileged_mfa_states st
      where st.organization_id = v_req.organization_id
        and st.user_id = p_target_user_id
      for update;
      if found then
        v_prior_factor_id := v_tenant_state.mfa_authorized_factor_id;
      end if;
    end if;

    -- MFA-04 & R1-02: Capture immutable snapshot of existing factors covered by this authorization
    select coalesce(array_agg(f.id order by f.created_at asc, f.id asc), '{}'::uuid[]),
           count(*) filter (where f.status::text = 'verified')::integer
    into v_expected_old_factor_ids, v_verified_factor_count
    from auth.mfa_factors f
    where f.user_id = p_target_user_id;

    if v_verified_factor_count > 0 then
      v_reset_status := 'pending_admin_reset';
    else
      v_reset_status := 'not_needed';
      v_expected_old_factor_ids := '{}'::uuid[];
    end if;
  end if;

  -- Expire any stale authorized row before checking active uniqueness
  select * into v_active_auth
  from public.mfa_enrollment_authorizations a
  where a.target_user_id = p_target_user_id
    and a.status = 'authorized'
  for update;

  if found then
    if v_active_auth.expires_at <= v_now then
      update public.mfa_enrollment_authorizations
      set status = 'expired',
          old_factors_reset_claim_id = null,
          old_factors_reset_last_outcome = case
            when old_factors_reset_status = 'in_progress' then 'expired'
            else old_factors_reset_last_outcome
          end
      where id = v_active_auth.id;
    else
      raise exception 'an active MFA enrollment authorization already exists for this user'
        using errcode = 'PT409';
    end if;
  end if;

  v_expires_at := v_now + make_interval(hours => v_ttl_hours);

  insert into public.mfa_enrollment_authorizations (
    target_user_id,
    flow_kind,
    status,
    recovery_request_id,
    organization_id,
    prior_factor_id,
    expected_old_factor_ids,
    old_factors_reset_status,
    authorized_by,
    authorized_at,
    expires_at,
    notes
  ) values (
    p_target_user_id,
    p_flow_kind,
    'authorized',
    p_recovery_request_id,
    v_auth_org_id,
    v_prior_factor_id,
    v_expected_old_factor_ids,
    v_reset_status,
    v_actor,
    v_now,
    v_expires_at,
    v_clean_notes
  )
  returning id into v_auth_id;

  if p_flow_kind = 'authorized_recovery' then
    if v_req.account_tier in ('platform_master', 'platform_support') and v_has_staff then
      update public.platform_staff
      set mfa_enrollment_status = 'recovery_pending_reenroll',
          mfa_authorized_factor_id = null,
          mfa_recovery_request_id = p_recovery_request_id
      where user_id = p_target_user_id;
    elsif v_req.account_tier = 'tenant_admin' and v_auth_org_id is not null then
      insert into public.tenant_privileged_mfa_states (
        organization_id,
        user_id,
        mfa_enrollment_status,
        mfa_authorized_factor_id,
        mfa_enrolled_at,
        mfa_recovery_request_id
      ) values (
        v_auth_org_id,
        p_target_user_id,
        'recovery_pending_reenroll',
        null,
        null,
        p_recovery_request_id
      )
      on conflict (organization_id, user_id) do update
        set mfa_enrollment_status = 'recovery_pending_reenroll',
            mfa_authorized_factor_id = null,
            mfa_recovery_request_id = excluded.mfa_recovery_request_id;
    end if;
  end if;

  insert into public.saas_master_audit_logs (
    staff_user_id, organization_id, action, resource_type, resource_id, metadata
  ) values (
    v_actor,
    v_auth_org_id,
    'access.mfa_enrollment_authorized',
    'mfa_enrollment_authorizations',
    v_auth_id::text,
    jsonb_build_object(
      'target_user_id', p_target_user_id,
      'flow_kind', p_flow_kind,
      'recovery_request_id', p_recovery_request_id,
      'organization_id', v_auth_org_id,
      'old_factors_reset_status', v_reset_status,
      'existing_verified_factor_count', v_verified_factor_count,
      'expected_old_factor_count', coalesce(array_length(v_expected_old_factor_ids, 1), 0),
      'authorized_by', v_actor,
      'authorized_at', v_now,
      'expires_at', v_expires_at
    )
  );

  v_result := jsonb_build_object(
    'authorization_id', v_auth_id,
    'target_user_id', p_target_user_id,
    'flow_kind', p_flow_kind,
    'status', 'authorized',
    'recovery_request_id', p_recovery_request_id,
    'organization_id', v_auth_org_id,
    'old_factors_reset_status', v_reset_status,
    'expected_old_factor_count', coalesce(array_length(v_expected_old_factor_ids, 1), 0),
    'authorized_by', v_actor,
    'authorized_at', v_now,
    'expires_at', v_expires_at
  );

  perform private.m05_idempotency_complete('mfa_enrollment_auth', p_idempotency_key, v_result);
  return v_result;
end;
$$;

revoke all on function public.authorize_mfa_enrollment_idempotent(
  uuid, text, uuid, integer, text, text
) from public, anon;
grant execute on function public.authorize_mfa_enrollment_idempotent(
  uuid, text, uuid, integer, text, text
) to authenticated;

-- ----------------------------------------------------------------------------
-- 12. MFA-04, R1-02 & R1-03 Administrative Factor Reset & Reconciliation RPCs
--     Consumed by least-privilege Edge Function `mfa-recovery-reset` (using
--     official Supabase Auth Admin API; zero service_role in browser; zero DML
--     on auth.*) and by MASTER/AAL2 operator reconciliation.
-- ----------------------------------------------------------------------------

create or replace function public.authorize_mfa_recovery_factor_reset(
  p_authorization_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_auth public.mfa_enrollment_authorizations%rowtype;
begin
  perform private.require_platform_staff('MASTER');

  if p_authorization_id is null then
    raise exception 'authorization id required' using errcode = '22023';
  end if;

  select * into v_auth
  from public.mfa_enrollment_authorizations a
  where a.id = p_authorization_id;

  if not found then
    raise exception 'MFA enrollment authorization not found' using errcode = '23503';
  end if;
  if v_auth.flow_kind <> 'authorized_recovery' then
    raise exception 'factor reset applies only to authorized recovery flows' using errcode = '42501';
  end if;
  if v_auth.target_user_id = v_actor then
    raise exception 'operator cannot execute administrative factor reset for own account' using errcode = '42501';
  end if;
  if v_auth.status <> 'authorized' or v_auth.expires_at <= now() then
    raise exception 'MFA enrollment authorization is not active' using errcode = 'PT409';
  end if;
  if not private.is_privileged_recovery_dual_approved(v_auth.recovery_request_id) then
    raise exception 'verified dual-approved recovery request required' using errcode = '42501';
  end if;
  if v_auth.old_factors_reset_status not in ('pending_admin_reset', 'failed_retryable') then
    raise exception 'administrative factor reset is not pending for this authorization' using errcode = 'PT409';
  end if;

  return jsonb_build_object(
    'actor_user_id', v_actor,
    'authorization_id', v_auth.id,
    'target_user_id', v_auth.target_user_id,
    'recovery_request_id', v_auth.recovery_request_id,
    'organization_id', v_auth.organization_id,
    'old_factors_reset_status', v_auth.old_factors_reset_status,
    'expected_old_factor_count', coalesce(array_length(v_auth.expected_old_factor_ids, 1), 0)
  );
end;
$$;

revoke all on function public.authorize_mfa_recovery_factor_reset(uuid) from public, anon;
grant execute on function public.authorize_mfa_recovery_factor_reset(uuid) to authenticated;

create or replace function public.claim_mfa_recovery_factor_reset(
  p_authorization_id uuid,
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_claim_id uuid := gen_random_uuid();
  v_auth public.mfa_enrollment_authorizations%rowtype;
begin
  if p_authorization_id is null or p_actor_user_id is null then
    raise exception 'authorization id and actor user id are required' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.platform_staff ps
    join auth.mfa_factors f
      on f.id = ps.mfa_authorized_factor_id
     and f.user_id = ps.user_id
    where ps.user_id = p_actor_user_id
      and ps.role = 'MASTER'
      and ps.active
      and ps.mfa_enrollment_status = 'enrolled'
      and ps.mfa_authorized_factor_id is not null
      and f.factor_type::text = 'totp'
      and f.status::text = 'verified'
  ) then
    raise exception 'active enrolled MASTER actor required' using errcode = '42501';
  end if;

  select * into v_auth
  from public.mfa_enrollment_authorizations a
  where a.id = p_authorization_id
  for update;

  if not found
     or v_auth.flow_kind <> 'authorized_recovery'
     or v_auth.status <> 'authorized'
     or v_auth.expires_at <= v_now
     or v_auth.target_user_id = p_actor_user_id
     or not private.is_privileged_recovery_dual_approved(v_auth.recovery_request_id)
     or v_auth.old_factors_reset_status not in ('pending_admin_reset', 'failed_retryable') then
    return null;
  end if;

  update public.mfa_enrollment_authorizations
  set old_factors_reset_status = 'in_progress',
      old_factors_reset_claim_id = v_claim_id,
      old_factors_reset_claimed_at = v_now,
      old_factors_reset_claimed_by = p_actor_user_id,
      old_factors_reset_attempt_count = old_factors_reset_attempt_count + 1,
      old_factors_reset_last_outcome = 'claimed'
  where id = v_auth.id;

  return jsonb_build_object(
    'claim_id', v_claim_id,
    'authorization_id', v_auth.id,
    'target_user_id', v_auth.target_user_id,
    'recovery_request_id', v_auth.recovery_request_id,
    'organization_id', v_auth.organization_id,
    'expires_at', v_auth.expires_at,
    'expected_old_factor_ids', to_jsonb(coalesce(v_auth.expected_old_factor_ids, '{}'::uuid[]))
  );
end;
$$;

revoke all on function public.claim_mfa_recovery_factor_reset(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_mfa_recovery_factor_reset(uuid, uuid) to service_role;

-- R1-03: Revalidate active claim, authorization status, expiration, actor, and
-- dual-approval immediately before each irreversible Auth Admin deleteFactor call.
create or replace function public.verify_mfa_recovery_factor_reset_claim(
  p_authorization_id uuid,
  p_actor_user_id uuid,
  p_claim_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_authorization_id is null or p_actor_user_id is null or p_claim_id is null then
    return false;
  end if;

  if not exists (
    select 1
    from public.platform_staff ps
    join auth.mfa_factors f
      on f.id = ps.mfa_authorized_factor_id
     and f.user_id = ps.user_id
    where ps.user_id = p_actor_user_id
      and ps.role = 'MASTER'
      and ps.active
      and ps.mfa_enrollment_status = 'enrolled'
      and ps.mfa_authorized_factor_id is not null
      and f.factor_type::text = 'totp'
      and f.status::text = 'verified'
  ) then
    return false;
  end if;

  return exists (
    select 1
    from public.mfa_enrollment_authorizations a
    where a.id = p_authorization_id
      and a.flow_kind = 'authorized_recovery'
      and a.status = 'authorized'
      and a.expires_at > now()
      and a.target_user_id <> p_actor_user_id
      and a.old_factors_reset_status = 'in_progress'
      and a.old_factors_reset_claim_id = p_claim_id
      and a.old_factors_reset_claimed_by = p_actor_user_id
      and a.old_factors_reset_claimed_at > now() - interval '2 minutes'
      and private.is_privileged_recovery_dual_approved(a.recovery_request_id)
  );
end;
$$;

revoke all on function public.verify_mfa_recovery_factor_reset_claim(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.verify_mfa_recovery_factor_reset_claim(uuid, uuid, uuid) to service_role;

create or replace function public.finish_mfa_recovery_factor_reset(
  p_authorization_id uuid,
  p_actor_user_id uuid,
  p_deleted_factor_ids uuid[],
  p_admin_api_ok boolean,
  p_claim_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_auth public.mfa_enrollment_authorizations%rowtype;
  v_requested_deleted uuid[];
  v_merged_deleted uuid[];
  v_remaining_verified integer := 0;
  v_remaining_aal2_sessions integer := 0;
  v_verified_complete boolean := false;
  v_next_status text;
  v_outcome text;
begin
  if p_authorization_id is null or p_actor_user_id is null then
    raise exception 'authorization id and actor user id are required' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.platform_staff ps
    join auth.mfa_factors f
      on f.id = ps.mfa_authorized_factor_id
     and f.user_id = ps.user_id
    where ps.user_id = p_actor_user_id
      and ps.role = 'MASTER'
      and ps.active
      and ps.mfa_enrollment_status = 'enrolled'
      and ps.mfa_authorized_factor_id is not null
      and f.factor_type::text = 'totp'
      and f.status::text = 'verified'
  ) then
    raise exception 'active enrolled MASTER actor required' using errcode = '42501';
  end if;

  select * into v_auth
  from public.mfa_enrollment_authorizations a
  where a.id = p_authorization_id
  for update;

  if not found
     or v_auth.status <> 'authorized'
     or v_auth.expires_at <= v_now
     or v_auth.old_factors_reset_status <> 'in_progress'
     or v_auth.target_user_id = p_actor_user_id
     or v_auth.old_factors_reset_claim_id is null
     or p_claim_id is distinct from v_auth.old_factors_reset_claim_id
     or v_auth.old_factors_reset_claimed_by is distinct from p_actor_user_id
     or v_auth.old_factors_reset_claimed_at is null
     or v_auth.old_factors_reset_claimed_at <= v_now - interval '2 minutes'
     or not private.is_privileged_recovery_dual_approved(v_auth.recovery_request_id) then
    raise exception 'factor reset claim is not active' using errcode = 'PT409';
  end if;

  -- R1-02: Reject any reported deletion outside the immutable authorized snapshot
  v_requested_deleted := coalesce(p_deleted_factor_ids, '{}'::uuid[]);
  if not (v_requested_deleted <@ coalesce(v_auth.expected_old_factor_ids, '{}'::uuid[])) then
    raise exception 'deleted factor ids outside authorized expected_old_factor_ids scope'
      using errcode = '42501';
  end if;

  select coalesce(array_agg(distinct x order by x), '{}'::uuid[])
  into v_merged_deleted
  from unnest(coalesce(v_auth.deleted_factor_ids, '{}'::uuid[]) || v_requested_deleted) as x;

  -- Server-side verification strictly against expected_old_factor_ids & auth.sessions metadata
  select count(*)::integer into v_remaining_verified
  from auth.mfa_factors f
  where f.user_id = v_auth.target_user_id
    and f.id = any(coalesce(v_auth.expected_old_factor_ids, '{}'::uuid[]))
    and f.status::text = 'verified';

  select count(*)::integer into v_remaining_aal2_sessions
  from auth.sessions s
  where s.user_id = v_auth.target_user_id
    and s.aal::text = 'aal2'
    and (s.not_after is null or s.not_after > v_now);

  v_verified_complete := (
    coalesce(p_admin_api_ok, false)
    and v_remaining_verified = 0
    and v_remaining_aal2_sessions = 0
  );
  v_next_status := case when v_verified_complete then 'completed' else 'failed_retryable' end;
  v_outcome := case
    when v_verified_complete then 'completed'
    when v_remaining_verified = 0 and v_remaining_aal2_sessions > 0 then 'awaiting_session_expiry'
    when not coalesce(p_admin_api_ok, false) then 'partial_or_api_error'
    else 'factors_still_present'
  end;

  update public.mfa_enrollment_authorizations
  set old_factors_reset_status = v_next_status,
      old_factors_reset_claim_id = null,
      old_factors_reset_last_outcome = v_outcome,
      old_factors_cleared_at = case when v_verified_complete then v_now else null end,
      old_factors_cleared_by = case when v_verified_complete then p_actor_user_id else null end,
      deleted_factor_ids = v_merged_deleted,
      sessions_revocation_verified = (v_remaining_aal2_sessions = 0)
  where id = v_auth.id;

  insert into public.saas_master_audit_logs (
    staff_user_id, organization_id, action, resource_type, resource_id, metadata
  ) values (
    p_actor_user_id,
    v_auth.organization_id,
    'access.mfa_recovery_old_factors_reset',
    'mfa_enrollment_authorizations',
    v_auth.id::text,
    jsonb_build_object(
      'target_user_id', v_auth.target_user_id,
      'recovery_request_id', v_auth.recovery_request_id,
      'claim_id', p_claim_id,
      'old_factors_reset_status', v_next_status,
      'outcome', v_outcome,
      'deleted_factor_count', coalesce(array_length(v_merged_deleted, 1), 0),
      'remaining_verified_old_factors', v_remaining_verified,
      'remaining_active_aal2_sessions', v_remaining_aal2_sessions,
      'sessions_revocation_verified', (v_remaining_aal2_sessions = 0),
      'verified_at', v_now
    )
  );

  return jsonb_build_object(
    'authorization_id', v_auth.id,
    'old_factors_reset_status', v_next_status,
    'outcome', v_outcome,
    'deleted_factor_count', coalesce(array_length(v_merged_deleted, 1), 0),
    'remaining_verified_old_factors', v_remaining_verified,
    'remaining_active_aal2_sessions', v_remaining_aal2_sessions,
    'sessions_revocation_verified', (v_remaining_aal2_sessions = 0)
  );
end;
$$;

revoke all on function public.finish_mfa_recovery_factor_reset(uuid, uuid, uuid[], boolean, uuid) from public, anon, authenticated;
grant execute on function public.finish_mfa_recovery_factor_reset(uuid, uuid, uuid[], boolean, uuid) to service_role;

-- R1-03: Audited, idempotent, concurrency-safe reconciliation of interrupted,
-- stale in_progress, or awaiting-session-expiry factor reset authorizations.
-- Performs read-only inspection of auth.mfa_factors and auth.sessions (ZERO DML on auth.*).
create or replace function public.reconcile_mfa_recovery_factor_reset_idempotent(
  p_authorization_id uuid,
  p_notes text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_now timestamptz := now();
  v_clean_notes text := btrim(coalesce(p_notes, ''));
  v_existing jsonb;
  v_auth public.mfa_enrollment_authorizations%rowtype;
  v_observed_absent uuid[];
  v_merged_deleted uuid[];
  v_remaining_verified integer := 0;
  v_remaining_aal2_sessions integer := 0;
  v_next_auth_status text;
  v_next_reset_status text;
  v_outcome text;
  v_result jsonb;
begin
  perform private.require_platform_staff('MASTER');

  if p_authorization_id is null then
    raise exception 'authorization id required' using errcode = '22023';
  end if;
  if length(v_clean_notes) not between 5 and 500 then
    raise exception 'reconciliation notes must be between 5 and 500 characters' using errcode = '22023';
  end if;
  if private.m05_has_secret_pattern(v_clean_notes) then
    raise exception 'MFA enrollment records cannot contain passwords, OTPs, tokens or secrets'
      using errcode = '22023';
  end if;

  v_existing := private.m05_idempotency_begin(
    'mfa_recovery_reset_reconcile',
    'reconcile_mfa_recovery_factor_reset',
    p_idempotency_key,
    jsonb_build_object(
      'authorization_id', p_authorization_id,
      'notes', v_clean_notes
    )
  );
  if v_existing is not null then
    return v_existing;
  end if;

  select * into v_auth
  from public.mfa_enrollment_authorizations a
  where a.id = p_authorization_id
  for update;

  if not found then
    raise exception 'MFA enrollment authorization not found' using errcode = '23503';
  end if;
  if v_auth.flow_kind <> 'authorized_recovery' then
    raise exception 'factor reset reconciliation applies only to authorized recovery flows'
      using errcode = '42501';
  end if;
  if v_auth.target_user_id = v_actor then
    raise exception 'operator cannot reconcile factor reset for own account' using errcode = '42501';
  end if;
  if v_auth.status <> 'authorized' then
    raise exception 'MFA enrollment authorization is already finalized' using errcode = 'PT409';
  end if;
  if v_auth.old_factors_reset_status not in ('in_progress', 'failed_retryable', 'pending_admin_reset') then
    raise exception 'factor reset does not require reconciliation' using errcode = 'PT409';
  end if;

  -- Active lease guard protects a live in-flight reset worker from concurrent takeover
  if v_auth.old_factors_reset_status = 'in_progress'
     and v_auth.expires_at > v_now
     and v_auth.old_factors_reset_claimed_at is not null
     and v_auth.old_factors_reset_claimed_at > v_now - interval '2 minutes' then
    raise exception 'factor reset claim lease is still active; wait before reconciling'
      using errcode = 'PT409';
  end if;

  -- Read-only ground-truth inspection of auth.mfa_factors and auth.sessions (zero DML on auth.*)
  select coalesce(array_agg(exp_id order by exp_id), '{}'::uuid[])
  into v_observed_absent
  from unnest(coalesce(v_auth.expected_old_factor_ids, '{}'::uuid[])) as exp_id
  where not exists (
    select 1
    from auth.mfa_factors f
    where f.id = exp_id
      and f.user_id = v_auth.target_user_id
  );

  select coalesce(array_agg(distinct x order by x), '{}'::uuid[])
  into v_merged_deleted
  from unnest(coalesce(v_auth.deleted_factor_ids, '{}'::uuid[]) || v_observed_absent) as x;

  select count(*)::integer into v_remaining_verified
  from auth.mfa_factors f
  where f.user_id = v_auth.target_user_id
    and f.id = any(coalesce(v_auth.expected_old_factor_ids, '{}'::uuid[]))
    and f.status::text = 'verified';

  select count(*)::integer into v_remaining_aal2_sessions
  from auth.sessions s
  where s.user_id = v_auth.target_user_id
    and s.aal::text = 'aal2'
    and (s.not_after is null or s.not_after > v_now);

  if v_auth.expires_at <= v_now then
    v_next_auth_status := 'expired';
    v_next_reset_status := v_auth.old_factors_reset_status;
    v_outcome := 'expired';

    update public.mfa_enrollment_authorizations
    set status = 'expired',
        old_factors_reset_claim_id = null,
        old_factors_reset_reconciled_at = v_now,
        old_factors_reset_last_outcome = v_outcome
    where id = v_auth.id;
  elsif not private.is_privileged_recovery_dual_approved(v_auth.recovery_request_id) then
    v_next_auth_status := 'authorized';
    v_next_reset_status := 'failed_retryable';
    v_outcome := 'dual_approval_invalid';

    update public.mfa_enrollment_authorizations
    set old_factors_reset_status = 'failed_retryable',
        old_factors_reset_claim_id = null,
        old_factors_reset_reconciled_at = v_now,
        old_factors_reset_last_outcome = v_outcome,
        deleted_factor_ids = v_merged_deleted,
        sessions_revocation_verified = (v_remaining_aal2_sessions = 0)
    where id = v_auth.id;
  elsif v_remaining_verified = 0 and v_remaining_aal2_sessions = 0 then
    v_next_auth_status := 'authorized';
    v_next_reset_status := 'completed';
    v_outcome := 'reconciled_completed';

    update public.mfa_enrollment_authorizations
    set old_factors_reset_status = 'completed',
        old_factors_reset_claim_id = null,
        old_factors_reset_reconciled_at = v_now,
        old_factors_reset_last_outcome = v_outcome,
        old_factors_cleared_at = v_now,
        old_factors_cleared_by = v_actor,
        deleted_factor_ids = v_merged_deleted,
        sessions_revocation_verified = true
    where id = v_auth.id;
  else
    v_next_auth_status := 'authorized';
    v_next_reset_status := 'failed_retryable';
    v_outcome := case
      when v_remaining_verified = 0 and v_remaining_aal2_sessions > 0 then 'reconciled_awaiting_session_expiry'
      else 'reconciled_failed_retryable'
    end;

    update public.mfa_enrollment_authorizations
    set old_factors_reset_status = 'failed_retryable',
        old_factors_reset_claim_id = null,
        old_factors_reset_reconciled_at = v_now,
        old_factors_reset_last_outcome = v_outcome,
        deleted_factor_ids = v_merged_deleted,
        sessions_revocation_verified = (v_remaining_aal2_sessions = 0)
    where id = v_auth.id;
  end if;

  insert into public.saas_master_audit_logs (
    staff_user_id, organization_id, action, resource_type, resource_id, metadata
  ) values (
    v_actor,
    v_auth.organization_id,
    'access.mfa_recovery_reset_reconciled',
    'mfa_enrollment_authorizations',
    v_auth.id::text,
    jsonb_build_object(
      'target_user_id', v_auth.target_user_id,
      'recovery_request_id', v_auth.recovery_request_id,
      'previous_reset_status', v_auth.old_factors_reset_status,
      'new_reset_status', v_next_reset_status,
      'authorization_status', v_next_auth_status,
      'outcome', v_outcome,
      'observed_deleted_factor_count', coalesce(array_length(v_merged_deleted, 1), 0),
      'remaining_verified_old_factors', v_remaining_verified,
      'remaining_active_aal2_sessions', v_remaining_aal2_sessions,
      'sessions_revocation_verified', (v_remaining_aal2_sessions = 0),
      'reconciled_by', v_actor,
      'reconciled_at', v_now
    )
  );

  v_result := jsonb_build_object(
    'authorization_id', v_auth.id,
    'authorization_status', v_next_auth_status,
    'previous_reset_status', v_auth.old_factors_reset_status,
    'old_factors_reset_status', v_next_reset_status,
    'outcome', v_outcome,
    'observed_deleted_factor_count', coalesce(array_length(v_merged_deleted, 1), 0),
    'remaining_verified_old_factors', v_remaining_verified,
    'remaining_active_aal2_sessions', v_remaining_aal2_sessions,
    'sessions_revocation_verified', (v_remaining_aal2_sessions = 0),
    'reconciled_by', v_actor,
    'reconciled_at', v_now
  );

  perform private.m05_idempotency_complete('mfa_recovery_reset_reconcile', p_idempotency_key, v_result);
  return v_result;
end;
$$;

revoke all on function public.reconcile_mfa_recovery_factor_reset_idempotent(uuid, text, text) from public, anon;
grant execute on function public.reconcile_mfa_recovery_factor_reset_idempotent(uuid, text, text) to authenticated;

-- ----------------------------------------------------------------------------
-- 13. MASTER/AAL2 RPC: revoke_mfa_enrollment_authorization_idempotent
--     Revokes an active authorization without ever unlocking MFA status.
--     R1-03: Clears any active factor-reset claim so in-flight workers halt.
-- ----------------------------------------------------------------------------

create or replace function public.revoke_mfa_enrollment_authorization_idempotent(
  p_authorization_id uuid,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_now timestamptz := now();
  v_clean_reason text := btrim(coalesce(p_reason, ''));
  v_existing jsonb;
  v_auth public.mfa_enrollment_authorizations%rowtype;
  v_result jsonb;
begin
  perform private.require_platform_staff('MASTER');

  if p_authorization_id is null then
    raise exception 'authorization id required' using errcode = '22023';
  end if;
  if length(v_clean_reason) not between 5 and 500 then
    raise exception 'revocation reason must be between 5 and 500 characters' using errcode = '22023';
  end if;
  if private.m05_has_secret_pattern(v_clean_reason) then
    raise exception 'MFA enrollment records cannot contain passwords, OTPs, tokens or secrets'
      using errcode = '22023';
  end if;

  v_existing := private.m05_idempotency_begin(
    'mfa_enrollment_revoke',
    'revoke_mfa_enrollment_authorization',
    p_idempotency_key,
    jsonb_build_object(
      'authorization_id', p_authorization_id,
      'reason', v_clean_reason
    )
  );
  if v_existing is not null then
    return v_existing;
  end if;

  select * into v_auth
  from public.mfa_enrollment_authorizations a
  where a.id = p_authorization_id
  for update;

  if not found then
    raise exception 'MFA enrollment authorization not found' using errcode = '23503';
  end if;
  if v_auth.status <> 'authorized' then
    raise exception 'MFA enrollment authorization is already finalized' using errcode = 'PT409';
  end if;

  update public.mfa_enrollment_authorizations
  set status = 'revoked',
      revoked_at = v_now,
      revoked_by = v_actor,
      revocation_reason = v_clean_reason,
      old_factors_reset_claim_id = null,
      old_factors_reset_last_outcome = case
        when old_factors_reset_status = 'in_progress' then 'revoked_during_reset'
        else old_factors_reset_last_outcome
      end
  where id = v_auth.id;

  insert into public.saas_master_audit_logs (
    staff_user_id, organization_id, action, resource_type, resource_id, metadata
  ) values (
    v_actor,
    v_auth.organization_id,
    'access.mfa_enrollment_revoked',
    'mfa_enrollment_authorizations',
    v_auth.id::text,
    jsonb_build_object(
      'target_user_id', v_auth.target_user_id,
      'flow_kind', v_auth.flow_kind,
      'recovery_request_id', v_auth.recovery_request_id,
      'was_reset_in_progress', (v_auth.old_factors_reset_status = 'in_progress'),
      'revoked_by', v_actor,
      'revoked_at', v_now
    )
  );

  v_result := jsonb_build_object(
    'authorization_id', v_auth.id,
    'target_user_id', v_auth.target_user_id,
    'status', 'revoked',
    'revoked_by', v_actor,
    'revoked_at', v_now
  );

  perform private.m05_idempotency_complete('mfa_enrollment_revoke', p_idempotency_key, v_result);
  return v_result;
end;
$$;

revoke all on function public.revoke_mfa_enrollment_authorization_idempotent(
  uuid, text, text
) from public, anon;
grant execute on function public.revoke_mfa_enrollment_authorization_idempotent(
  uuid, text, text
) to authenticated;

-- ----------------------------------------------------------------------------
-- 14. Target-user AAL2 RPC: complete_my_mfa_enrollment_idempotent
--     MFA-03: Server-side proof of auth.mfa_factors & auth.sessions.
--     MFA-04: Requires old verified factors administratively cleared first.
--     MFA-05: Completes both platform_staff and tenant_privileged_mfa_states.
-- ----------------------------------------------------------------------------

create or replace function public.complete_my_mfa_enrollment_idempotent(
  p_authorization_id uuid,
  p_factor_id uuid,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_now timestamptz := now();
  v_auth public.mfa_enrollment_authorizations%rowtype;
  v_staff public.platform_staff%rowtype;
  v_has_staff boolean := false;
  v_has_tenant_state boolean := false;
  v_verified_session_id uuid;
  v_existing jsonb;
  v_result jsonb;
begin
  -- Auth & AAL2 ALWAYS checked before idempotency lookup or state reads
  if v_uid is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;
  if not private.has_aal2() then
    raise exception 'AAL2 session required to complete MFA enrollment' using errcode = '42501';
  end if;
  if p_authorization_id is null or p_factor_id is null then
    raise exception 'authorization id and verified factor id are required' using errcode = '22023';
  end if;

  select * into v_auth
  from public.mfa_enrollment_authorizations a
  where a.id = p_authorization_id
  for update;

  if not found or v_auth.target_user_id <> v_uid then
    raise exception 'MFA enrollment authorization not available for authenticated user'
      using errcode = '42501';
  end if;

  v_existing := private.m05_idempotency_begin(
    'mfa_enrollment_complete',
    'complete_my_mfa_enrollment',
    p_idempotency_key,
    jsonb_build_object(
      'authorization_id', p_authorization_id,
      'factor_id', p_factor_id
    )
  );
  if v_existing is not null then
    if v_auth.status <> 'completed'
       or v_auth.completed_factor_id is distinct from p_factor_id
       or not private.has_verified_authorized_mfa_session(v_uid, p_factor_id) then
      raise exception 'idempotency replay does not match verified completed enrollment state'
        using errcode = 'PT409';
    end if;
    return v_existing;
  end if;

  if v_auth.status <> 'authorized' then
    raise exception 'MFA enrollment authorization is no longer active' using errcode = 'PT409';
  end if;

  if v_now > v_auth.expires_at then
    raise exception 'MFA enrollment authorization has expired' using errcode = '55000';
  end if;

  if v_auth.flow_kind = 'authorized_recovery' then
    if not private.is_privileged_recovery_dual_approved(v_auth.recovery_request_id) then
      raise exception 'verified dual-approved recovery request required to complete MFA re-enrollment'
        using errcode = '42501';
    end if;
    if v_auth.old_factors_reset_status not in ('not_needed', 'completed') then
      raise exception 'old verified MFA factors must be administratively removed before completing recovery'
        using errcode = '42501';
    end if;
    if p_factor_id = any(coalesce(v_auth.expected_old_factor_ids, '{}'::uuid[])) then
      raise exception 'authorized recovery requires enrolling a new MFA factor'
        using errcode = '42501';
    end if;
    if cardinality(v_auth.expected_old_factor_ids) > 0
       and exists (
         select 1
         from auth.mfa_factors old_f
         where old_f.user_id = v_uid
           and old_f.id = any(v_auth.expected_old_factor_ids)
           and old_f.status::text = 'verified'
       ) then
      raise exception 'old verified MFA factors must be administratively removed before completing recovery'
        using errcode = '42501';
    end if;
  end if;

  -- MFA-03: Authoritative server-side proof of factor & active AAL2 session
  v_verified_session_id := private.verify_enrollment_factor_and_session(
    v_uid,
    p_factor_id,
    v_auth.authorized_at,
    v_auth.flow_kind,
    v_auth.prior_factor_id
  );

  select * into v_staff
  from public.platform_staff s
  where s.user_id = v_uid
  for update;
  v_has_staff := found;

  if v_auth.flow_kind = 'initial_provisioning' then
    if not v_has_staff
       or not v_staff.active
       or v_staff.mfa_enrollment_status <> 'pending_initial_enrollment'
       or v_staff.mfa_authorized_factor_id is not null
       or v_staff.mfa_enrolled_at is not null then
      raise exception 'initial MFA enrollment state is no longer eligible'
        using errcode = '42501';
    end if;
  end if;

  update public.mfa_enrollment_authorizations
  set status = 'completed',
      completed_at = v_now,
      completed_factor_id = p_factor_id,
      completed_session_id = v_verified_session_id,
      completed_auth_aal = 'aal2'
  where id = v_auth.id;

  if v_has_staff and (v_auth.organization_id is null or v_staff.mfa_enrollment_status <> 'enrolled') then
    update public.platform_staff
    set mfa_enrollment_status = 'enrolled',
        mfa_authorized_factor_id = p_factor_id,
        mfa_enrolled_at = v_now,
        mfa_recovery_request_id = null
    where user_id = v_uid;
  end if;

  if v_auth.flow_kind = 'authorized_recovery' and v_auth.organization_id is not null then
    update public.tenant_privileged_mfa_states
    set mfa_enrollment_status = 'enrolled',
        mfa_authorized_factor_id = p_factor_id,
        mfa_enrolled_at = v_now,
        mfa_recovery_request_id = null
    where organization_id = v_auth.organization_id
      and user_id = v_uid;
    v_has_tenant_state := found;
  end if;

  insert into public.saas_master_audit_logs (
    staff_user_id, organization_id, action, resource_type, resource_id, metadata
  ) values (
    v_uid,
    v_auth.organization_id,
    'access.mfa_enrollment_completed',
    'mfa_enrollment_authorizations',
    v_auth.id::text,
    jsonb_build_object(
      'target_user_id', v_uid,
      'flow_kind', v_auth.flow_kind,
      'recovery_request_id', v_auth.recovery_request_id,
      'organization_id', v_auth.organization_id,
      'completed_factor_id', p_factor_id,
      'completed_session_id', v_verified_session_id,
      'completed_auth_aal', 'aal2',
      'completed_at', v_now,
      'authorized_by', v_auth.authorized_by
    )
  );

  v_result := jsonb_build_object(
    'authorization_id', v_auth.id,
    'flow_kind', v_auth.flow_kind,
    'status', 'completed',
    'completed_factor_id', p_factor_id,
    'completed_session_id', v_verified_session_id,
    'completed_auth_aal', 'aal2',
    'completed_at', v_now,
    'staff_mfa_status', case when v_has_staff then 'enrolled' else 'not_applicable' end,
    'tenant_mfa_status', case when v_has_tenant_state then 'enrolled' else 'not_applicable' end
  );

  perform private.m05_idempotency_complete('mfa_enrollment_complete', p_idempotency_key, v_result);
  return v_result;
end;
$$;

revoke all on function public.complete_my_mfa_enrollment_idempotent(
  uuid, uuid, text
) from public, anon;
grant execute on function public.complete_my_mfa_enrollment_idempotent(
  uuid, uuid, text
) to authenticated;

-- ----------------------------------------------------------------------------
-- 15. Updated MASTER/AAL2 Read RPCs: list_mfa_enrollment_authorizations and
--     list_access_recovery_requests (exposes MFA-04/R1-02/R1-03 reset &
--     reconciliation state + MFA-08/R1-04/R1-05 server-side eligibility)
-- ----------------------------------------------------------------------------

create or replace function public.list_mfa_enrollment_authorizations(p_limit integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_platform_staff('MASTER');

  return coalesce((
    select jsonb_agg(row_json order by authorized_at desc)
    from (
      select
        a.authorized_at,
        jsonb_build_object(
          'id', a.id,
          'target_user_id', a.target_user_id,
          'flow_kind', a.flow_kind,
          'status', a.status,
          'is_expired', (a.status = 'authorized' and a.expires_at <= now()),
          'recovery_request_id', a.recovery_request_id,
          'organization_id', a.organization_id,
          'expected_old_factor_count', coalesce(array_length(a.expected_old_factor_ids, 1), 0),
          'old_factors_reset_status', a.old_factors_reset_status,
          'old_factors_reset_claimed_at', a.old_factors_reset_claimed_at,
          'old_factors_reset_attempt_count', a.old_factors_reset_attempt_count,
          'old_factors_reset_reconciled_at', a.old_factors_reset_reconciled_at,
          'old_factors_reset_last_outcome', a.old_factors_reset_last_outcome,
          'old_factors_cleared_at', a.old_factors_cleared_at,
          'sessions_revocation_verified', a.sessions_revocation_verified,
          'authorized_by', a.authorized_by,
          'authorized_at', a.authorized_at,
          'expires_at', a.expires_at,
          'completed_at', a.completed_at,
          'completed_factor_id', a.completed_factor_id,
          'completed_session_id', a.completed_session_id,
          'completed_auth_aal', a.completed_auth_aal,
          'revoked_at', a.revoked_at,
          'revoked_by', a.revoked_by,
          'revocation_reason', a.revocation_reason,
          'notes', a.notes
        ) as row_json
      from public.mfa_enrollment_authorizations a
      order by a.authorized_at desc
      limit least(greatest(coalesce(p_limit, 30), 1), 100)
    ) q
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.list_mfa_enrollment_authorizations(integer) from public, anon;
grant execute on function public.list_mfa_enrollment_authorizations(integer) to authenticated;

create or replace function public.list_access_recovery_requests(p_limit integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_platform_staff('MASTER');

  return coalesce((
    select jsonb_agg(row_json order by created_at desc)
    from (
      select
        r.created_at,
        jsonb_build_object(
          'id', r.id,
          'organization_id', r.organization_id,
          'target_user_id', r.target_user_id,
          'account_tier', r.account_tier,
          'recovery_kind', r.recovery_kind,
          'status', r.status,
          'operational_purpose', r.operational_purpose,
          'evidence_primary_type', r.evidence_primary_type,
          'evidence_primary_ref', r.evidence_primary_ref,
          'evidence_secondary_type', r.evidence_secondary_type,
          'evidence_secondary_ref', r.evidence_secondary_ref,
          'verified_by_primary', r.verified_by_primary,
          'primary_verified_at', coalesce(r.primary_verified_at, r.created_at),
          'verified_by_secondary', r.verified_by_secondary,
          'secondary_decision', r.secondary_decision,
          'secondary_verified_at', r.secondary_verified_at,
          'secondary_notes', r.secondary_notes,
          'secondary_auth_aal', r.secondary_auth_aal,
          'dual_approval_verified', private.is_privileged_recovery_dual_approved(r.id),
          'legacy_unverified_approval', (
            r.status = 'approved_awaiting_owner_mfa'
            and not private.is_privileged_recovery_dual_approved(r.id)
          ),
          'mfa_reenroll_eligible', elig.eligible,
          'mfa_reenroll_ineligible_reason', elig.ineligible_reason,
          'mfa_approval_expires_at', elig.approval_expires_at,
          'mfa_authorization_id', auth_row.id,
          'mfa_authorization_status', auth_row.status,
          'mfa_authorization_expires_at', auth_row.expires_at,
          'old_factors_reset_status', auth_row.old_factors_reset_status,
          'old_factors_reset_claimed_at', auth_row.old_factors_reset_claimed_at,
          'old_factors_reset_last_outcome', auth_row.old_factors_reset_last_outcome,
          'sessions_revocation_verified', auth_row.sessions_revocation_verified,
          'requires_owner_mfa_reenroll', r.requires_owner_mfa_reenroll,
          'notes', r.notes,
          'created_at', r.created_at,
          'updated_at', r.updated_at
        ) as row_json
      from public.saas_access_recovery_requests r
      cross join lateral private.recovery_mfa_eligibility(r.id) elig
      left join public.mfa_enrollment_authorizations auth_row
        on auth_row.recovery_request_id = r.id
      order by r.created_at desc
      limit least(greatest(coalesce(p_limit, 30), 1), 100)
    ) q
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.list_access_recovery_requests(integer) from public, anon;
grant execute on function public.list_access_recovery_requests(integer) to authenticated;

notify pgrst, 'reload schema';

commit;
