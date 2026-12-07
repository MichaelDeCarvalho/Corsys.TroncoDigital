-- Corsys Tronco Digital V35 — M03 Complementação do Plano de Contas (Issue #89)
-- Additive migration: governed, idempotent RPC to register analytic accounting accounts
-- inside draft accounting plans while preserving the 91-account standard template,
-- RLS, direct-write blocking, tenant-scoped locking, and published plan immutability.

create or replace function public.create_draft_accounting_account_idempotent(
  p_organization_id uuid,
  p_accounting_plan_id uuid,
  p_parent_account_id uuid,
  p_code text,
  p_description text,
  p_nature text,
  p_operational_classification text,
  p_reason text,
  p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text;
  v_description text;
  v_classification text;
  v_reason text;
  v_idempotency_key text;
  v_plan public.accounting_plans%rowtype;
  v_parent public.accounting_accounts%rowtype;
  v_parent_code text := null;
  v_result uuid;
begin
  perform private.require_permission(p_organization_id, 'accounting.manage');

  v_code := btrim(p_code);
  v_description := btrim(p_description);
  v_classification := nullif(btrim(p_operational_classification), '');
  v_reason := btrim(p_reason);
  v_idempotency_key := btrim(p_idempotency_key);

  if p_organization_id is null
     or p_accounting_plan_id is null
     or v_code is null
     or length(v_code) not between 1 and 40
     or v_code !~ '^[0-9]+(\.[0-9]+)*$'
     or v_description is null
     or length(v_description) not between 3 and 200
     or p_nature is null
     or p_nature not in ('revenue', 'cost', 'expense', 'financial_result', 'patrimonial')
     or v_reason is null
     or length(v_reason) not between 3 and 500
     or v_idempotency_key is null
     or length(v_idempotency_key) not between 1 and 200
  then
    raise exception 'invalid draft accounting account request'
      using errcode = '22023';
  end if;

  if p_nature = 'patrimonial' and v_classification is not null then
    raise exception 'patrimonial analytic account must not define operational classification'
      using errcode = '23514';
  end if;

  if p_nature = 'revenue'
     and (v_classification is null or v_classification not in ('recurring', 'ad_hoc'))
  then
    raise exception 'revenue analytic account requires recurring or ad_hoc operational classification'
      using errcode = '23514';
  end if;

  if p_nature in ('cost', 'expense', 'financial_result')
     and (v_classification is null or v_classification not in ('fixed', 'variable'))
  then
    raise exception 'cost, expense, or financial_result analytic account requires fixed or variable operational classification'
      using errcode = '23514';
  end if;

  v_result := private.idempotency_begin(
    p_organization_id,
    'create_draft_accounting_account_idempotent',
    v_idempotency_key,
    jsonb_build_object(
      'plan_id', p_accounting_plan_id,
      'parent_account_id', p_parent_account_id,
      'code', v_code,
      'description', v_description,
      'nature', p_nature,
      'operational_classification', v_classification,
      'reason', v_reason
    )
  );
  if v_result is not null then
    return v_result;
  end if;

  -- Coordinate with publication and mapping writers in the same tenant lock order.
  perform 1
  from public.organizations o
  where o.id = p_organization_id
  for update;

  if not found then
    raise exception 'organization not found'
      using errcode = '23503';
  end if;

  select *
    into v_plan
  from public.accounting_plans p
  where p.organization_id = p_organization_id
    and p.id = p_accounting_plan_id
  for update;

  if not found then
    raise exception 'accounting plan outside organization'
      using errcode = '23503';
  end if;

  if v_plan.status <> 'draft' then
    raise exception 'published accounting plan is immutable; create a successor plan'
      using errcode = '55000';
  end if;

  if p_parent_account_id is not null then
    select *
      into v_parent
    from public.accounting_accounts a
    where a.organization_id = p_organization_id
      and a.accounting_plan_id = p_accounting_plan_id
      and a.id = p_parent_account_id
    for share;

    if not found then
      raise exception 'parent accounting account outside draft plan'
        using errcode = '23503';
    end if;

    if v_parent.row_type not in ('group', 'section') or not v_parent.active then
      raise exception 'parent accounting account must be an active structural account (group or section)'
        using errcode = '23514';
    end if;

    if v_parent.nature is distinct from p_nature then
      raise exception 'account nature must match parent account nature'
        using errcode = '23514';
    end if;

    if not starts_with(v_code, v_parent.code || '.') then
      raise exception 'account code must respect parent account code hierarchy'
        using errcode = '23514';
    end if;

    v_parent_code := v_parent.code;
  else
    if exists (
      select 1
      from public.accounting_accounts a
      where a.organization_id = p_organization_id
        and a.accounting_plan_id = p_accounting_plan_id
        and a.nature = p_nature
        and a.row_type in ('group', 'section')
        and a.active
    ) then
      raise exception 'parent accounting account is required when draft plan has structural accounts for this nature'
        using errcode = '23514';
    end if;
  end if;

  if exists (
    select 1
    from public.accounting_accounts a
    where a.organization_id = p_organization_id
      and a.accounting_plan_id = p_accounting_plan_id
      and a.code = v_code
  ) then
    raise exception 'accounting account code already exists in draft plan'
      using errcode = '23505';
  end if;

  insert into public.accounting_accounts(
    organization_id,
    accounting_plan_id,
    parent_account_id,
    code,
    description,
    row_type,
    nature,
    operational_classification,
    active
  ) values (
    p_organization_id,
    p_accounting_plan_id,
    p_parent_account_id,
    v_code,
    v_description,
    'analytic',
    p_nature,
    v_classification,
    true
  )
  returning id into v_result;

  insert into public.audit_logs(
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    after_data,
    reason
  ) values (
    p_organization_id,
    auth.uid(),
    'accounting_plan.draft_account_created',
    'accounting_account',
    v_result,
    jsonb_build_object(
      'accounting_plan_id', p_accounting_plan_id,
      'parent_account_id', p_parent_account_id,
      'parent_code', v_parent_code,
      'code', v_code,
      'description', v_description,
      'row_type', 'analytic',
      'nature', p_nature,
      'operational_classification', v_classification,
      'active', true
    ),
    v_reason
  );

  perform private.idempotency_complete(p_organization_id, v_idempotency_key, v_result);
  return v_result;
end;
$$;

revoke all on function public.create_draft_accounting_account_idempotent(
  uuid, uuid, uuid, text, text, text, text, text, text
) from public, anon, authenticated;

grant execute on function public.create_draft_accounting_account_idempotent(
  uuid, uuid, uuid, text, text, text, text, text, text
) to authenticated;
