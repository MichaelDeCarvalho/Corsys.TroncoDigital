begin;

-- ============================================================================
-- Migration: 20261215120000_v35_m05_privileged_recovery_dual_approval.sql
-- Security Hotfix SEC-V35-B4-001 (ADR-0057):
-- Enforces independent authenticated MASTER/AAL2 dual authorization for
-- privileged access recovery requests, preserving historical records without
-- retroactively marking legacy rows as dual-approved.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Additive columns & constraints on public.saas_access_recovery_requests
--    (Zero mutations to historical rows; legacy rows default to
--    dual_approval_verified = false.)
-- ----------------------------------------------------------------------------

alter table public.saas_access_recovery_requests
  add column if not exists primary_verified_at timestamptz,
  add column if not exists secondary_decision text,
  add column if not exists secondary_verified_at timestamptz,
  add column if not exists secondary_notes text,
  add column if not exists secondary_auth_aal text,
  add column if not exists dual_approval_verified boolean not null default false;

alter table public.saas_access_recovery_requests
  alter column primary_verified_at set default now();

alter table public.saas_access_recovery_requests
  drop constraint if exists saas_access_recovery_requests_secondary_decision_check,
  add constraint saas_access_recovery_requests_secondary_decision_check
    check (
      secondary_decision is null
      or secondary_decision in ('approved_awaiting_owner_mfa', 'rejected')
    );

alter table public.saas_access_recovery_requests
  drop constraint if exists saas_access_recovery_requests_secondary_notes_check,
  add constraint saas_access_recovery_requests_secondary_notes_check
    check (
      secondary_notes is null
      or length(btrim(secondary_notes)) between 5 and 500
    );

alter table public.saas_access_recovery_requests
  drop constraint if exists saas_access_recovery_requests_secondary_auth_aal_check,
  add constraint saas_access_recovery_requests_secondary_auth_aal_check
    check (
      secondary_auth_aal is null
      or secondary_auth_aal = 'aal2'
    );

alter table public.saas_access_recovery_requests
  drop constraint if exists saas_access_recovery_requests_secondary_tuple_check,
  add constraint saas_access_recovery_requests_secondary_tuple_check
    check (
      (
        secondary_decision is null
        and secondary_verified_at is null
        and secondary_auth_aal is null
        and secondary_notes is null
      )
      or (
        secondary_decision is not null
        and secondary_verified_at is not null
        and secondary_auth_aal = 'aal2'
        and secondary_notes is not null
        and verified_by_secondary is not null
        and verified_by_secondary <> verified_by_primary
      )
    );

alter table public.saas_access_recovery_requests
  drop constraint if exists saas_access_recovery_requests_dual_approval_check,
  add constraint saas_access_recovery_requests_dual_approval_check
    check (
      not dual_approval_verified
      or (
        status = 'approved_awaiting_owner_mfa'
        and verified_by_secondary is not null
        and verified_by_secondary <> verified_by_primary
        and secondary_decision = 'approved_awaiting_owner_mfa'
        and secondary_verified_at is not null
        and secondary_auth_aal = 'aal2'
        and secondary_notes is not null
        and evidence_secondary_type is not null
        and length(btrim(evidence_secondary_type)) between 3 and 100
        and evidence_secondary_ref is not null
        and length(btrim(evidence_secondary_ref)) between 3 and 160
        and lower(btrim(evidence_secondary_ref)) <> lower(btrim(evidence_primary_ref))
        and requires_owner_mfa_reenroll = true
      )
    );

-- ----------------------------------------------------------------------------
-- 2. Canonical evidence fingerprint helper (binds approval to exact request &
--    evidences; prevents cross-request reuse or evidence substitution)
-- ----------------------------------------------------------------------------

create or replace function private.m05_recovery_evidence_fingerprint(
  p_recovery_id uuid,
  p_organization_id uuid,
  p_target_user_id uuid,
  p_account_tier text,
  p_recovery_kind text,
  p_evidence_primary_type text,
  p_evidence_primary_ref text,
  p_evidence_secondary_type text default null,
  p_evidence_secondary_ref text default null
)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select private.m05_sha256_hex(
    jsonb_build_object(
      'recovery_id', p_recovery_id,
      'organization_id', p_organization_id,
      'target_user_id', p_target_user_id,
      'account_tier', p_account_tier,
      'recovery_kind', p_recovery_kind,
      'evidence_primary_type', btrim(coalesce(p_evidence_primary_type, '')),
      'evidence_primary_ref', btrim(coalesce(p_evidence_primary_ref, '')),
      'evidence_secondary_type', nullif(btrim(coalesce(p_evidence_secondary_type, '')), ''),
      'evidence_secondary_ref', nullif(btrim(coalesce(p_evidence_secondary_ref, '')), '')
    )::text
  );
$$;

revoke all on function private.m05_recovery_evidence_fingerprint(
  uuid, uuid, uuid, text, text, text, text, text, text
) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Immutable per-operator approval ledger (public.saas_access_recovery_approvals)
-- ----------------------------------------------------------------------------

create table if not exists public.saas_access_recovery_approvals (
  id uuid primary key default gen_random_uuid(),
  recovery_request_id uuid not null references public.saas_access_recovery_requests(id) on delete restrict,
  approval_stage text not null
    check (approval_stage in ('primary_request', 'secondary_decision')),
  decision text not null
    check (decision in ('pending_dual_evidence', 'approved_awaiting_owner_mfa', 'rejected')),
  approver_user_id uuid not null references auth.users(id),
  approver_auth_aal text not null check (approver_auth_aal = 'aal2'),
  evidence_type text,
  evidence_ref text,
  evidence_fingerprint text not null check (evidence_fingerprint ~ '^[0-9a-f]{64}$'),
  notes text not null check (length(btrim(notes)) between 5 and 500),
  decided_at timestamptz not null default now(),
  unique (recovery_request_id, approval_stage),
  unique (recovery_request_id, approver_user_id),
  check (
    (
      approval_stage = 'primary_request'
      and decision in ('pending_dual_evidence', 'rejected')
      and evidence_type is not null
      and length(btrim(evidence_type)) between 3 and 100
      and evidence_ref is not null
      and length(btrim(evidence_ref)) between 3 and 160
    )
    or (
      approval_stage = 'secondary_decision'
      and decision = 'approved_awaiting_owner_mfa'
      and evidence_type is not null
      and length(btrim(evidence_type)) between 3 and 100
      and evidence_ref is not null
      and length(btrim(evidence_ref)) between 3 and 160
    )
    or (
      approval_stage = 'secondary_decision'
      and decision = 'rejected'
      and (evidence_type is null or length(btrim(evidence_type)) between 3 and 100)
      and (evidence_ref is null or length(btrim(evidence_ref)) between 3 and 160)
    )
  )
);

revoke all on table public.saas_access_recovery_approvals from public, anon, authenticated;
alter table public.saas_access_recovery_approvals enable row level security;
grant select on public.saas_access_recovery_approvals to authenticated;

drop policy if exists saas_access_recovery_approvals_select on public.saas_access_recovery_approvals;
create policy saas_access_recovery_approvals_select
  on public.saas_access_recovery_approvals
  for select to authenticated
  using (private.is_platform_staff('MASTER'));

-- ----------------------------------------------------------------------------
-- 4. Defense-in-depth trigger guards on approvals and recovery requests
-- ----------------------------------------------------------------------------

create or replace function private.guard_saas_access_recovery_approvals()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_req public.saas_access_recovery_requests%rowtype;
  v_primary_fp text;
  v_expected_fp text;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    raise exception 'privileged recovery approvals are immutable' using errcode = '55000';
  end if;

  if v_uid is null or v_uid <> new.approver_user_id then
    raise exception 'approver identity must match authenticated session' using errcode = '42501';
  end if;

  if not private.has_aal2() or not private.is_platform_staff('MASTER') then
    raise exception 'active MASTER with AAL2 required for privileged recovery approval' using errcode = '42501';
  end if;

  if new.approver_auth_aal <> 'aal2' then
    raise exception 'AAL2 session required for privileged recovery approval' using errcode = '42501';
  end if;

  if private.m05_has_secret_pattern(new.evidence_ref)
     or private.m05_has_secret_pattern(new.notes) then
    raise exception 'recovery records cannot contain passwords, OTPs, tokens or secrets' using errcode = '22023';
  end if;

  select * into v_req
  from public.saas_access_recovery_requests r
  where r.id = new.recovery_request_id;

  if not found then
    raise exception 'recovery request not found' using errcode = '23503';
  end if;

  if new.approval_stage = 'primary_request' then
    if v_req.verified_by_primary <> new.approver_user_id then
      raise exception 'primary approval must match request initiator' using errcode = '42501';
    end if;
    if v_req.status <> new.decision or new.decision not in ('pending_dual_evidence', 'rejected') then
      raise exception 'invalid primary recovery stage decision' using errcode = '22023';
    end if;
    if btrim(coalesce(new.evidence_type, '')) <> v_req.evidence_primary_type
       or btrim(coalesce(new.evidence_ref, '')) <> v_req.evidence_primary_ref then
      raise exception 'primary approval evidence must match request primary evidence' using errcode = '22023';
    end if;

    v_expected_fp := private.m05_recovery_evidence_fingerprint(
      v_req.id,
      v_req.organization_id,
      v_req.target_user_id,
      v_req.account_tier,
      v_req.recovery_kind,
      v_req.evidence_primary_type,
      v_req.evidence_primary_ref,
      null,
      null
    );
    if new.evidence_fingerprint <> v_expected_fp then
      raise exception 'primary evidence fingerprint mismatch' using errcode = '22023';
    end if;
  elsif new.approval_stage = 'secondary_decision' then
    if v_req.status <> 'pending_dual_evidence' then
      raise exception 'recovery request is not awaiting secondary approval' using errcode = 'PT409';
    end if;
    if v_req.verified_by_primary = new.approver_user_id then
      raise exception 'second approval must be performed by a different active MASTER operator' using errcode = '42501';
    end if;

    v_primary_fp := private.m05_recovery_evidence_fingerprint(
      v_req.id,
      v_req.organization_id,
      v_req.target_user_id,
      v_req.account_tier,
      v_req.recovery_kind,
      v_req.evidence_primary_type,
      v_req.evidence_primary_ref,
      null,
      null
    );

    if not exists (
      select 1
      from public.saas_access_recovery_approvals p
      where p.recovery_request_id = v_req.id
        and p.approval_stage = 'primary_request'
        and p.decision = 'pending_dual_evidence'
        and p.approver_user_id = v_req.verified_by_primary
        and p.approver_user_id <> new.approver_user_id
        and p.approver_auth_aal = 'aal2'
        and btrim(coalesce(p.evidence_type, '')) = v_req.evidence_primary_type
        and btrim(coalesce(p.evidence_ref, '')) = v_req.evidence_primary_ref
        and p.evidence_fingerprint = v_primary_fp
    ) then
      raise exception 'verified primary approval record required before secondary decision' using errcode = '42501';
    end if;

    if new.decision = 'approved_awaiting_owner_mfa' then
      if new.evidence_type is null or length(btrim(new.evidence_type)) not between 3 and 100
         or new.evidence_ref is null or length(btrim(new.evidence_ref)) not between 3 and 160 then
        raise exception 'two distinct evidences are required for privileged recovery approval' using errcode = '22023';
      end if;
      if lower(btrim(new.evidence_ref)) = lower(btrim(v_req.evidence_primary_ref)) then
        raise exception 'secondary evidence must differ from primary evidence' using errcode = '22023';
      end if;
    end if;

    v_expected_fp := private.m05_recovery_evidence_fingerprint(
      v_req.id,
      v_req.organization_id,
      v_req.target_user_id,
      v_req.account_tier,
      v_req.recovery_kind,
      v_req.evidence_primary_type,
      v_req.evidence_primary_ref,
      new.evidence_type,
      new.evidence_ref
    );
    if new.evidence_fingerprint <> v_expected_fp then
      raise exception 'secondary evidence fingerprint mismatch' using errcode = '22023';
    end if;
  else
    raise exception 'invalid approval stage' using errcode = '22023';
  end if;

  return new;
end;
$$;

revoke all on function private.guard_saas_access_recovery_approvals() from public, anon, authenticated;

drop trigger if exists saas_access_recovery_approvals_security_guard on public.saas_access_recovery_approvals;
create trigger saas_access_recovery_approvals_security_guard
  before insert or update or delete on public.saas_access_recovery_approvals
  for each row execute function private.guard_saas_access_recovery_approvals();

create or replace function private.guard_saas_access_recovery_requests()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_primary_fp text;
  v_expected_fp text;
begin
  if tg_op = 'DELETE' then
    raise exception 'access recovery records cannot be deleted' using errcode = '55000';
  end if;

  if tg_op = 'INSERT' then
    if new.requires_owner_mfa_reenroll is distinct from true then
      raise exception 'owner MFA reenrollment is mandatory' using errcode = '22023';
    end if;
    if private.m05_has_secret_pattern(new.evidence_primary_ref)
       or private.m05_has_secret_pattern(new.notes) then
      raise exception 'recovery records cannot contain passwords, OTPs, tokens or secrets' using errcode = '22023';
    end if;
    if new.verified_by_secondary is not null
       or new.evidence_secondary_type is not null
       or new.evidence_secondary_ref is not null
       or new.secondary_decision is not null
       or new.secondary_verified_at is not null
       or new.secondary_auth_aal is not null
       or new.secondary_notes is not null
       or new.dual_approval_verified is distinct from false then
      raise exception 'secondary operator and secondary evidence cannot be self-declared on initial request' using errcode = '22023';
    end if;

    if new.status = 'revoked_access' and new.recovery_kind = 'compromised_revocation' then
      if v_uid is null or v_uid <> new.verified_by_primary then
        raise exception 'revocation actor must match authenticated session' using errcode = '42501';
      end if;
      if not (
        private.is_platform_staff('MASTER')
        or private.has_permission(new.organization_id, 'users.manage')
      ) then
        raise exception 'access denied' using errcode = '42501';
      end if;
    else
      if new.status not in ('pending_dual_evidence', 'rejected') then
        raise exception 'privileged recovery cannot be approved on initial request; independent second MASTER AAL2 approval is required' using errcode = '22023';
      end if;
      if v_uid is null or v_uid <> new.verified_by_primary then
        raise exception 'primary operator must match authenticated session' using errcode = '42501';
      end if;
      if not private.has_aal2() or not private.is_platform_staff('MASTER') then
        raise exception 'active MASTER with AAL2 required' using errcode = '42501';
      end if;
    end if;

    new.primary_verified_at := coalesce(new.primary_verified_at, now());
    return new;
  end if;

  -- UPDATE path: enforce strict immutability and authenticated second MASTER transition
  if new.id is distinct from old.id
     or new.organization_id is distinct from old.organization_id
     or new.target_user_id is distinct from old.target_user_id
     or new.account_tier is distinct from old.account_tier
     or new.recovery_kind is distinct from old.recovery_kind
     or new.evidence_primary_type is distinct from old.evidence_primary_type
     or new.evidence_primary_ref is distinct from old.evidence_primary_ref
     or new.verified_by_primary is distinct from old.verified_by_primary
     or new.primary_verified_at is distinct from old.primary_verified_at
     or new.requires_owner_mfa_reenroll is distinct from old.requires_owner_mfa_reenroll
     or new.notes is distinct from old.notes
     or new.created_at is distinct from old.created_at then
    raise exception 'privileged recovery metadata and primary evidence are immutable' using errcode = '55000';
  end if;

  if old.status <> 'pending_dual_evidence' then
    raise exception 'finalized or legacy access recovery records are immutable' using errcode = '55000';
  end if;

  if new.status not in ('approved_awaiting_owner_mfa', 'rejected') then
    raise exception 'invalid secondary recovery transition' using errcode = '22023';
  end if;

  if new.verified_by_secondary is null or new.verified_by_secondary = old.verified_by_primary then
    raise exception 'second approval must be performed by a different active MASTER operator' using errcode = '42501';
  end if;

  if v_uid is null or v_uid <> new.verified_by_secondary then
    raise exception 'second approver identity must match authenticated session' using errcode = '42501';
  end if;

  if not private.has_aal2() or not private.is_platform_staff('MASTER') then
    raise exception 'active MASTER with AAL2 required for secondary recovery decision' using errcode = '42501';
  end if;

  if new.secondary_decision is distinct from new.status
     or new.secondary_verified_at is null
     or new.secondary_auth_aal is distinct from 'aal2'
     or new.secondary_notes is null
     or length(btrim(new.secondary_notes)) not between 5 and 500 then
    raise exception 'complete secondary verification metadata is required' using errcode = '22023';
  end if;

  if private.m05_has_secret_pattern(new.evidence_secondary_ref)
     or private.m05_has_secret_pattern(new.secondary_notes) then
    raise exception 'recovery records cannot contain passwords, OTPs, tokens or secrets' using errcode = '22023';
  end if;

  if new.dual_approval_verified is distinct from (new.status = 'approved_awaiting_owner_mfa') then
    raise exception 'dual_approval_verified flag inconsistent with decision' using errcode = '22023';
  end if;

  if new.status = 'approved_awaiting_owner_mfa' then
    if new.evidence_secondary_type is null or length(btrim(new.evidence_secondary_type)) not between 3 and 100
       or new.evidence_secondary_ref is null or length(btrim(new.evidence_secondary_ref)) not between 3 and 160 then
      raise exception 'two distinct evidences are required for privileged recovery approval' using errcode = '22023';
    end if;
    if lower(btrim(new.evidence_secondary_ref)) = lower(btrim(old.evidence_primary_ref)) then
      raise exception 'secondary evidence must differ from primary evidence' using errcode = '22023';
    end if;
  end if;

  v_primary_fp := private.m05_recovery_evidence_fingerprint(
    new.id,
    new.organization_id,
    new.target_user_id,
    new.account_tier,
    new.recovery_kind,
    new.evidence_primary_type,
    new.evidence_primary_ref,
    null,
    null
  );

  if not exists (
    select 1
    from public.saas_access_recovery_approvals p
    where p.recovery_request_id = new.id
      and p.approval_stage = 'primary_request'
      and p.decision = 'pending_dual_evidence'
      and p.approver_user_id = old.verified_by_primary
      and p.approver_user_id <> new.verified_by_secondary
      and p.approver_auth_aal = 'aal2'
      and btrim(coalesce(p.evidence_type, '')) = old.evidence_primary_type
      and btrim(coalesce(p.evidence_ref, '')) = old.evidence_primary_ref
      and p.evidence_fingerprint = v_primary_fp
  ) then
    raise exception 'verified primary approval record required before transition' using errcode = '42501';
  end if;

  v_expected_fp := private.m05_recovery_evidence_fingerprint(
    new.id,
    new.organization_id,
    new.target_user_id,
    new.account_tier,
    new.recovery_kind,
    new.evidence_primary_type,
    new.evidence_primary_ref,
    new.evidence_secondary_type,
    new.evidence_secondary_ref
  );

  if not exists (
    select 1
    from public.saas_access_recovery_approvals a
    where a.recovery_request_id = new.id
      and a.approval_stage = 'secondary_decision'
      and a.decision = new.status
      and a.approver_user_id = new.verified_by_secondary
      and a.approver_user_id <> old.verified_by_primary
      and a.approver_auth_aal = 'aal2'
      and nullif(btrim(coalesce(a.evidence_type, '')), '') is not distinct from new.evidence_secondary_type
      and nullif(btrim(coalesce(a.evidence_ref, '')), '') is not distinct from new.evidence_secondary_ref
      and a.evidence_fingerprint = v_expected_fp
  ) then
    raise exception 'authenticated secondary approval record required before transition' using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function private.guard_saas_access_recovery_requests() from public, anon, authenticated;

drop trigger if exists saas_access_recovery_requests_security_guard on public.saas_access_recovery_requests;
create trigger saas_access_recovery_requests_security_guard
  before insert or update or delete on public.saas_access_recovery_requests
  for each row execute function private.guard_saas_access_recovery_requests();

-- ----------------------------------------------------------------------------
-- 5. Deterministic server-side verification helper (never trusts legacy rows
--    that lack BOTH authenticated primary_request and secondary_decision
--    approval ledger entries)
-- ----------------------------------------------------------------------------

create or replace function private.is_privileged_recovery_dual_approved(p_recovery_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.saas_access_recovery_requests r
    join public.saas_access_recovery_approvals p
      on p.recovery_request_id = r.id
     and p.approval_stage = 'primary_request'
    join public.saas_access_recovery_approvals s
      on s.recovery_request_id = r.id
     and s.approval_stage = 'secondary_decision'
    where r.id = p_recovery_id
      and r.status = 'approved_awaiting_owner_mfa'
      and r.dual_approval_verified = true
      and r.requires_owner_mfa_reenroll = true
      and r.verified_by_secondary is not null
      and r.verified_by_secondary <> r.verified_by_primary
      and r.secondary_decision = 'approved_awaiting_owner_mfa'
      and r.secondary_verified_at is not null
      and r.secondary_auth_aal = 'aal2'
      and r.evidence_secondary_type is not null
      and r.evidence_secondary_ref is not null
      and lower(btrim(r.evidence_secondary_ref)) <> lower(btrim(r.evidence_primary_ref))
      and p.decision = 'pending_dual_evidence'
      and p.approver_user_id = r.verified_by_primary
      and p.approver_user_id <> r.verified_by_secondary
      and p.approver_auth_aal = 'aal2'
      and btrim(coalesce(p.evidence_type, '')) = r.evidence_primary_type
      and btrim(coalesce(p.evidence_ref, '')) = r.evidence_primary_ref
      and p.evidence_fingerprint = private.m05_recovery_evidence_fingerprint(
        r.id,
        r.organization_id,
        r.target_user_id,
        r.account_tier,
        r.recovery_kind,
        r.evidence_primary_type,
        r.evidence_primary_ref,
        null,
        null
      )
      and s.decision = 'approved_awaiting_owner_mfa'
      and s.approver_user_id = r.verified_by_secondary
      and s.approver_user_id <> r.verified_by_primary
      and s.approver_user_id <> p.approver_user_id
      and s.approver_auth_aal = 'aal2'
      and btrim(coalesce(s.evidence_type, '')) = r.evidence_secondary_type
      and btrim(coalesce(s.evidence_ref, '')) = r.evidence_secondary_ref
      and s.evidence_fingerprint = private.m05_recovery_evidence_fingerprint(
        r.id,
        r.organization_id,
        r.target_user_id,
        r.account_tier,
        r.recovery_kind,
        r.evidence_primary_type,
        r.evidence_primary_ref,
        r.evidence_secondary_type,
        r.evidence_secondary_ref
      )
  );
$$;

revoke all on function private.is_privileged_recovery_dual_approved(uuid) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 6. Hardened Stage-1 RPC: register_privileged_recovery_decision_idempotent
--    (Preserves exact signature; strictly blocks unilateral approval and
--    arbitrary/self-declared second operator UUIDs or secondary evidences.)
-- ----------------------------------------------------------------------------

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
declare
  v_user uuid := (select auth.uid());
  v_now timestamptz := now();
  v_existing jsonb;
  v_id uuid;
  v_ev1_type text;
  v_ev1_ref text;
  v_clean_notes text;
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
    evidence_primary_type, evidence_primary_ref,
    evidence_secondary_type, evidence_secondary_ref,
    verified_by_primary, primary_verified_at,
    verified_by_secondary, secondary_decision, secondary_verified_at, secondary_notes, secondary_auth_aal,
    dual_approval_verified, requires_owner_mfa_reenroll, notes
  ) values (
    p_organization_id, p_target_user_id, p_account_tier, p_recovery_kind, p_decision,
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
  uuid, uuid, text, text, text, text, text, text, text, uuid, text, text
) from public, anon;
grant execute on function public.register_privileged_recovery_decision_idempotent(
  uuid, uuid, text, text, text, text, text, text, text, uuid, text, text
) to authenticated;

-- ----------------------------------------------------------------------------
-- 7. Stage-2 RPC: review_privileged_recovery_request_idempotent
--    Executed exclusively by a SECOND distinct active MASTER in AAL2.
-- ----------------------------------------------------------------------------

create or replace function public.review_privileged_recovery_request_idempotent(
  p_recovery_id uuid,
  p_decision text,
  p_expected_primary_evidence_type text,
  p_expected_primary_evidence_ref text,
  p_evidence_secondary_type text,
  p_evidence_secondary_ref text,
  p_notes text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_now timestamptz := now();
  v_req public.saas_access_recovery_requests%rowtype;
  v_primary_approval public.saas_access_recovery_approvals%rowtype;
  v_expected_primary_type text;
  v_expected_primary_ref text;
  v_sec_type text;
  v_sec_ref text;
  v_clean_notes text;
  v_expected_primary_fp text;
  v_secondary_fp text;
  v_existing jsonb;
  v_result jsonb;
begin
  -- Authorization ALWAYS runs before idempotency lookup or state reads
  perform private.require_platform_staff('MASTER');

  if p_recovery_id is null then
    raise exception 'recovery request id required' using errcode = '22023';
  end if;
  if p_decision not in ('approved_awaiting_owner_mfa', 'rejected') then
    raise exception 'invalid secondary recovery decision' using errcode = '22023';
  end if;

  v_expected_primary_type := btrim(coalesce(p_expected_primary_evidence_type, ''));
  v_expected_primary_ref := btrim(coalesce(p_expected_primary_evidence_ref, ''));
  v_sec_type := nullif(btrim(coalesce(p_evidence_secondary_type, '')), '');
  v_sec_ref := nullif(btrim(coalesce(p_evidence_secondary_ref, '')), '');
  v_clean_notes := btrim(coalesce(p_notes, ''));

  if length(v_expected_primary_type) not between 3 and 100
     or length(v_expected_primary_ref) not between 3 and 160 then
    raise exception 'expected primary evidence binding is required' using errcode = '22023';
  end if;
  if length(v_clean_notes) not between 5 and 500 then
    raise exception 'secondary decision notes must be between 5 and 500 characters' using errcode = '22023';
  end if;
  if private.m05_has_secret_pattern(v_expected_primary_ref)
     or private.m05_has_secret_pattern(v_sec_ref)
     or private.m05_has_secret_pattern(v_clean_notes) then
    raise exception 'recovery records cannot contain passwords, OTPs, tokens or secrets' using errcode = '22023';
  end if;

  if p_decision = 'approved_awaiting_owner_mfa' then
    if v_sec_type is null or length(v_sec_type) not between 3 and 100
       or v_sec_ref is null or length(v_sec_ref) not between 3 and 160 then
      raise exception 'two distinct evidences are required for privileged recovery approval' using errcode = '22023';
    end if;
  else
    if (v_sec_type is not null and length(v_sec_type) not between 3 and 100)
       or (v_sec_ref is not null and length(v_sec_ref) not between 3 and 160) then
      raise exception 'secondary evidence format is invalid' using errcode = '22023';
    end if;
  end if;

  -- Row-level lock serializes concurrent secondary approvals (T10)
  select * into v_req
  from public.saas_access_recovery_requests r
  where r.id = p_recovery_id
  for update;

  if not found then
    raise exception 'recovery request not found' using errcode = '23503';
  end if;

  -- Requester can NEVER approve or reject own request as second operator (T02)
  if v_req.verified_by_primary = v_user then
    raise exception 'second approval must be performed by a different active MASTER operator' using errcode = '42501';
  end if;

  -- Bind review strictly to this request's immutable primary evidence (T08 / T14)
  if v_expected_primary_type <> v_req.evidence_primary_type
     or v_expected_primary_ref <> v_req.evidence_primary_ref then
    raise exception 'primary evidence mismatch for recovery request' using errcode = '22023';
  end if;

  if p_decision = 'approved_awaiting_owner_mfa'
     and lower(v_sec_ref) = lower(btrim(v_req.evidence_primary_ref)) then
    raise exception 'secondary evidence must differ from primary evidence' using errcode = '22023';
  end if;

  -- Idempotency scope 'privileged_recovery' prevents reusing same key on another request (T09 / T14)
  v_existing := private.m05_idempotency_begin(
    'privileged_recovery',
    'review_privileged_recovery_request',
    p_idempotency_key,
    jsonb_build_object(
      'recovery_id', v_req.id,
      'decision', p_decision,
      'expected_primary_evidence_type', v_expected_primary_type,
      'expected_primary_evidence_ref', v_expected_primary_ref,
      'evidence_secondary_type', v_sec_type,
      'evidence_secondary_ref', v_sec_ref,
      'notes', v_clean_notes
    )
  );
  if v_existing is not null then
    if (v_existing->>'recovery_id')::uuid <> v_req.id
       or v_req.verified_by_secondary is distinct from v_user then
      raise exception 'idempotency replay does not match verified request state' using errcode = 'PT409';
    end if;
    if p_decision = 'approved_awaiting_owner_mfa'
       and not private.is_privileged_recovery_dual_approved(v_req.id) then
      raise exception 'dual approval integrity verification failed' using errcode = '55000';
    end if;
    return v_existing;
  end if;

  -- Must still be awaiting secondary approval (blocks duplicate / concurrent / legacy finalized approvals)
  if v_req.status <> 'pending_dual_evidence' then
    raise exception 'recovery request is already finalized' using errcode = 'PT409';
  end if;

  -- Unconditionally require a verified primary_request approval ledger record (blocks legacy pending rows without primary ledger)
  select * into v_primary_approval
  from public.saas_access_recovery_approvals a
  where a.recovery_request_id = v_req.id
    and a.approval_stage = 'primary_request';

  if not found then
    raise exception 'verified primary approval record required before secondary decision' using errcode = '42501';
  end if;

  v_expected_primary_fp := private.m05_recovery_evidence_fingerprint(
    v_req.id,
    v_req.organization_id,
    v_req.target_user_id,
    v_req.account_tier,
    v_req.recovery_kind,
    v_req.evidence_primary_type,
    v_req.evidence_primary_ref,
    null,
    null
  );
  if v_primary_approval.decision <> 'pending_dual_evidence'
     or v_primary_approval.approver_user_id <> v_req.verified_by_primary
     or v_primary_approval.approver_user_id = v_user
     or v_primary_approval.approver_auth_aal <> 'aal2'
     or btrim(coalesce(v_primary_approval.evidence_type, '')) <> v_req.evidence_primary_type
     or btrim(coalesce(v_primary_approval.evidence_ref, '')) <> v_req.evidence_primary_ref
     or v_primary_approval.evidence_fingerprint <> v_expected_primary_fp then
    raise exception 'primary recovery evidence integrity verification failed' using errcode = '55000';
  end if;

  v_secondary_fp := private.m05_recovery_evidence_fingerprint(
    v_req.id,
    v_req.organization_id,
    v_req.target_user_id,
    v_req.account_tier,
    v_req.recovery_kind,
    v_req.evidence_primary_type,
    v_req.evidence_primary_ref,
    v_sec_type,
    v_sec_ref
  );

  insert into public.saas_access_recovery_approvals (
    recovery_request_id, approval_stage, decision,
    approver_user_id, approver_auth_aal,
    evidence_type, evidence_ref, evidence_fingerprint,
    notes, decided_at
  ) values (
    v_req.id, 'secondary_decision', p_decision,
    v_user, 'aal2',
    v_sec_type, v_sec_ref, v_secondary_fp,
    v_clean_notes, v_now
  );

  update public.saas_access_recovery_requests
  set status = p_decision,
      evidence_secondary_type = v_sec_type,
      evidence_secondary_ref = v_sec_ref,
      verified_by_secondary = v_user,
      secondary_decision = p_decision,
      secondary_verified_at = v_now,
      secondary_notes = v_clean_notes,
      secondary_auth_aal = 'aal2',
      dual_approval_verified = (p_decision = 'approved_awaiting_owner_mfa')
  where id = v_req.id;

  insert into public.saas_master_audit_logs (
    staff_user_id, organization_id, action, resource_type, resource_id, metadata
  ) values (
    v_user, v_req.organization_id, 'access.recovery_secondary_decision_recorded', 'saas_access_recovery_requests', v_req.id::text,
    jsonb_build_object(
      'stage', 'secondary_decision',
      'account_tier', v_req.account_tier,
      'recovery_kind', v_req.recovery_kind,
      'status', p_decision,
      'verified_by_primary', v_req.verified_by_primary,
      'primary_verified_at', coalesce(v_req.primary_verified_at, v_req.created_at),
      'verified_by_secondary', v_user,
      'secondary_decision', p_decision,
      'secondary_verified_at', v_now,
      'secondary_auth_aal', 'aal2',
      'evidence_fingerprint', v_secondary_fp,
      'requires_owner_mfa_reenroll', true,
      'dual_approval_verified', (p_decision = 'approved_awaiting_owner_mfa')
    )
  );

  v_result := jsonb_build_object(
    'recovery_id', v_req.id,
    'status', p_decision,
    'verified_by_primary', v_req.verified_by_primary,
    'primary_verified_at', coalesce(v_req.primary_verified_at, v_req.created_at),
    'verified_by_secondary', v_user,
    'secondary_decision', p_decision,
    'secondary_verified_at', v_now,
    'secondary_auth_aal', 'aal2',
    'dual_approval_verified', (p_decision = 'approved_awaiting_owner_mfa'),
    'requires_owner_mfa_reenroll', true,
    'evidence_fingerprint', v_secondary_fp
  );
  perform private.m05_idempotency_complete('privileged_recovery', p_idempotency_key, v_result);
  return v_result;
end;
$$;

revoke all on function public.review_privileged_recovery_request_idempotent(
  uuid, text, text, text, text, text, text, text
) from public, anon;
grant execute on function public.review_privileged_recovery_request_idempotent(
  uuid, text, text, text, text, text, text, text
) to authenticated;

-- ----------------------------------------------------------------------------
-- 8. Updated read RPC: list_access_recovery_requests (surfaces operator
--    identities, timestamps, dual_approval_verified & legacy warning)
-- ----------------------------------------------------------------------------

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
          'requires_owner_mfa_reenroll', r.requires_owner_mfa_reenroll,
          'notes', r.notes,
          'created_at', r.created_at,
          'updated_at', r.updated_at
        ) as row_json
      from public.saas_access_recovery_requests r
      order by r.created_at desc
      limit least(greatest(coalesce(p_limit, 30), 1), 100)
    ) q
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.list_access_recovery_requests(integer) from public, anon;
grant execute on function public.list_access_recovery_requests(integer) to authenticated;

commit;
