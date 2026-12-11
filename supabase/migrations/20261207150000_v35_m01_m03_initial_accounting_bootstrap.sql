-- M01/M03 Initial Accounting Bootstrap (Issue #92 / Decision AC-V35-20261207-01 / ADR-0056).
-- Allows a newly provisioned organization to create and publish its FIRST accounting plan
-- starting on the 1st day of the tenant's current civil month (ADR-0048) ONLY when:
--   1. No published accounting plan exists in the organization;
--   2. No canonical financial fact or closed/evented financial period exists in the organization;
--   3. No account opening balance or impeding legacy financial record exists in the organization;
--   4. Caller holds accounting.manage and tenant subscription allows writes (require_permission);
--   5. All publication controls pass under transactional lock revalidation.
-- Strict future competence (> current civil month) remains mandatory for all other scenarios.
-- Never widens legacy RPC grants; never alters existing migrations or published history.

create or replace function private.tenant_initial_accounting_bootstrap_status(
  p_organization_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_current_month date;
  v_next_month date;
  v_published_count integer := 0;
  v_has_financial_facts boolean := false;
  v_has_opening_entries boolean := false;
  v_has_legacy_records boolean := false;
  v_blocking_reasons jsonb := '[]'::jsonb;
  v_eligible boolean := false;
begin
  if p_organization_id is null then
    raise exception 'organization is required' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.organizations o
    where o.id = p_organization_id
  ) then
    raise exception 'organization not found' using errcode = '23503';
  end if;

  v_today := private.tenant_current_date(p_organization_id);
  v_current_month := date_trunc('month', v_today)::date;
  v_next_month := (v_current_month + interval '1 month')::date;

  select count(*)::integer
    into v_published_count
  from public.accounting_plans p
  where p.organization_id = p_organization_id
    and p.status = 'published';

  select exists (
    select 1 from public.account_opening_entries e where e.organization_id = p_organization_id
  ) into v_has_opening_entries;

  select exists (
    select 1 from public.legacy_financial_records l where l.organization_id = p_organization_id
  ) into v_has_legacy_records;

  select (
    exists (select 1 from public.charges where organization_id = p_organization_id)
    or exists (select 1 from public.charge_adjustments where organization_id = p_organization_id)
    or exists (select 1 from public.charge_cancellations where organization_id = p_organization_id)
    or exists (select 1 from public.charge_batches where organization_id = p_organization_id)
    or exists (select 1 from public.charge_plans where organization_id = p_organization_id)
    or exists (select 1 from public.payments where organization_id = p_organization_id)
    or exists (select 1 from public.payment_reversals where organization_id = p_organization_id)
    or exists (select 1 from public.member_credits where organization_id = p_organization_id)
    or exists (select 1 from public.member_credit_reversals where organization_id = p_organization_id)
    or exists (select 1 from public.receivable_allocations where organization_id = p_organization_id)
    or exists (select 1 from public.allocation_reversals where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_payables where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_payable_corrections where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_payable_cancellations where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_payable_payments where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_payable_payment_allocations where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_payable_allocation_reversals where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_payable_payment_reversals where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_receivables where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_receivable_corrections where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_receivable_cancellations where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_receipts where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_receipt_allocations where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_receipt_allocation_reversals where organization_id = p_organization_id)
    or exists (select 1 from public.institutional_receipt_reversals where organization_id = p_organization_id)
    or exists (select 1 from public.financial_account_transfers where organization_id = p_organization_id)
    or exists (select 1 from public.financial_account_transfer_reversals where organization_id = p_organization_id)
    or exists (select 1 from public.fund_transfers where organization_id = p_organization_id)
    or exists (select 1 from public.fund_transfer_reversals where organization_id = p_organization_id)
    or exists (select 1 from public.member_debt_agreements where organization_id = p_organization_id)
    or exists (select 1 from public.mutual_batches where organization_id = p_organization_id)
    or exists (select 1 from public.mutual_assignments where organization_id = p_organization_id)
    or exists (select 1 from public.bank_reconciliation_matches where organization_id = p_organization_id)
    or exists (select 1 from public.bank_reconciliation_match_reversals where organization_id = p_organization_id)
    or exists (select 1 from public.bank_statement_imports where organization_id = p_organization_id)
    or exists (select 1 from public.financial_periods where organization_id = p_organization_id and status <> 'open')
    or exists (select 1 from public.period_events where organization_id = p_organization_id)
  ) into v_has_financial_facts;

  if v_published_count > 0 then
    v_blocking_reasons := v_blocking_reasons || '["published_plan_exists"]'::jsonb;
  end if;
  if v_has_financial_facts then
    v_blocking_reasons := v_blocking_reasons || '["financial_facts_exist"]'::jsonb;
  end if;
  if v_has_opening_entries then
    v_blocking_reasons := v_blocking_reasons || '["opening_entries_exist"]'::jsonb;
  end if;
  if v_has_legacy_records then
    v_blocking_reasons := v_blocking_reasons || '["legacy_records_exist"]'::jsonb;
  end if;

  v_eligible :=
    v_published_count = 0
    and not v_has_financial_facts
    and not v_has_opening_entries
    and not v_has_legacy_records;

  return jsonb_build_object(
    'organization_id', p_organization_id,
    'eligible', v_eligible,
    'current_competence', v_current_month,
    'next_future_competence', v_next_month,
    'published_plan_count', v_published_count,
    'has_financial_facts', v_has_financial_facts,
    'has_opening_entries', v_has_opening_entries,
    'has_legacy_records', v_has_legacy_records,
    'blocking_reasons', v_blocking_reasons
  );
end;
$$;

revoke all on function private.tenant_initial_accounting_bootstrap_status(uuid)
  from public, anon, authenticated;

-- Concurrency barrier between real financial fact writers (FOR SHARE on organizations)
-- and initial accounting bootstrap draft/publication (FOR UPDATE on organizations).
-- Concurrent financial writes remain mutually compatible (FOR SHARE + FOR SHARE),
-- while initial publication strictly linearizes against any in-flight financial write.
create or replace function private.guard_tenant_financial_fact_vs_accounting_bootstrap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.organization_id is null then
    raise exception 'organization is required for financial fact' using errcode = '23503';
  end if;

  perform 1
  from public.organizations o
  where o.id = new.organization_id
  for share;

  if not found then
    raise exception 'organization not found' using errcode = '23503';
  end if;

  return new;
end;
$$;

revoke all on function private.guard_tenant_financial_fact_vs_accounting_bootstrap()
  from public, anon, authenticated;

drop trigger if exists charges_accounting_bootstrap_guard on public.charges;
create trigger charges_accounting_bootstrap_guard
  before insert on public.charges
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists payments_accounting_bootstrap_guard on public.payments;
create trigger payments_accounting_bootstrap_guard
  before insert on public.payments
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists member_credits_accounting_bootstrap_guard on public.member_credits;
create trigger member_credits_accounting_bootstrap_guard
  before insert on public.member_credits
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists account_opening_entries_accounting_bootstrap_guard on public.account_opening_entries;
create trigger account_opening_entries_accounting_bootstrap_guard
  before insert on public.account_opening_entries
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists legacy_financial_records_accounting_bootstrap_guard on public.legacy_financial_records;
create trigger legacy_financial_records_accounting_bootstrap_guard
  before insert on public.legacy_financial_records
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists institutional_payables_accounting_bootstrap_guard on public.institutional_payables;
create trigger institutional_payables_accounting_bootstrap_guard
  before insert on public.institutional_payables
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists institutional_payable_payments_accounting_bootstrap_guard on public.institutional_payable_payments;
create trigger institutional_payable_payments_accounting_bootstrap_guard
  before insert on public.institutional_payable_payments
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists institutional_receivables_accounting_bootstrap_guard on public.institutional_receivables;
create trigger institutional_receivables_accounting_bootstrap_guard
  before insert on public.institutional_receivables
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists institutional_receipts_accounting_bootstrap_guard on public.institutional_receipts;
create trigger institutional_receipts_accounting_bootstrap_guard
  before insert on public.institutional_receipts
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists financial_account_transfers_accounting_bootstrap_guard on public.financial_account_transfers;
create trigger financial_account_transfers_accounting_bootstrap_guard
  before insert on public.financial_account_transfers
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists fund_transfers_accounting_bootstrap_guard on public.fund_transfers;
create trigger fund_transfers_accounting_bootstrap_guard
  before insert on public.fund_transfers
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists member_debt_agreements_accounting_bootstrap_guard on public.member_debt_agreements;
create trigger member_debt_agreements_accounting_bootstrap_guard
  before insert on public.member_debt_agreements
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists mutual_batches_accounting_bootstrap_guard on public.mutual_batches;
create trigger mutual_batches_accounting_bootstrap_guard
  before insert on public.mutual_batches
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists bank_statement_imports_accounting_bootstrap_guard on public.bank_statement_imports;
create trigger bank_statement_imports_accounting_bootstrap_guard
  before insert on public.bank_statement_imports
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

drop trigger if exists period_events_accounting_bootstrap_guard on public.period_events;
create trigger period_events_accounting_bootstrap_guard
  before insert on public.period_events
  for each row execute function private.guard_tenant_financial_fact_vs_accounting_bootstrap();

-- Authorized read-only diagnostic RPC so UI can surface deterministic initial bootstrap
-- eligibility without guessing on the client.
create or replace function public.read_tenant_accounting_bootstrap_eligibility(
  p_organization_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_permission(p_organization_id, 'accounting.manage');
  return private.tenant_initial_accounting_bootstrap_status(p_organization_id);
end;
$$;

revoke all on function public.read_tenant_accounting_bootstrap_eligibility(uuid)
  from public, anon, authenticated;
grant execute on function public.read_tenant_accounting_bootstrap_eligibility(uuid)
  to authenticated;

-- Updated governed draft creation: allows current civil competence (ADR-0048) ONLY
-- when AC-V35-20261207-01 initial bootstrap conditions hold under tenant lock;
-- strictly enforces future competence (> current civil month) in all other scenarios.
create or replace function public.create_tenant_accounting_draft(
  p_organization_id uuid,
  p_name text,
  p_valid_from date,
  p_valid_to date,
  p_source_kind text,
  p_source_id uuid,
  p_reason text,
  p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_result uuid;
  v_today date;
  v_current_month date;
  v_bootstrap jsonb;
  v_bootstrap_mode text := 'future_plan';
begin
  perform private.require_permission(p_organization_id, 'accounting.manage');
  v_today := private.tenant_current_date(p_organization_id);
  v_current_month := date_trunc('month', v_today)::date;

  if p_name is null or length(btrim(p_name)) not between 3 and 120
    or p_valid_from is null or p_valid_to is null
    or extract(day from p_valid_from) <> 1
    or p_valid_from < v_current_month
    or p_valid_to < p_valid_from
    or p_valid_to <> (date_trunc('month', p_valid_to) + interval '1 month - 1 day')::date
    or p_source_kind is null or p_source_kind not in ('blank', 'template', 'duplicate')
    or (p_source_kind = 'blank' and p_source_id is not null)
    or (p_source_kind <> 'blank' and p_source_id is null)
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or p_idempotency_key is null or length(btrim(p_idempotency_key)) not between 1 and 200
  then
    raise exception 'invalid future accounting draft request' using errcode = '22023';
  end if;

  v_result := private.idempotency_begin(
    p_organization_id,
    'create_tenant_accounting_draft',
    p_idempotency_key,
    jsonb_build_object(
      'name', btrim(p_name),
      'from', p_valid_from,
      'to', p_valid_to,
      'source_kind', p_source_kind,
      'source_id', p_source_id,
      'reason', btrim(p_reason)
    )
  );
  if v_result is not null then
    return v_result;
  end if;

  if p_valid_from = v_current_month then
    perform 1 from public.organizations where id = p_organization_id for update;
    if not found then
      raise exception 'organization not found' using errcode = '23503';
    end if;

    v_bootstrap := private.tenant_initial_accounting_bootstrap_status(p_organization_id);
    if v_bootstrap is null or v_bootstrap->>'eligible' is distinct from 'true' then
      raise exception 'current-competence accounting draft requires initial bootstrap without published plans or financial history: %',
        coalesce(v_bootstrap->'blocking_reasons', '[]'::jsonb)
        using errcode = '22023';
    end if;
    v_bootstrap_mode := 'initial_current_competence';
  end if;

  v_result := public.create_accounting_plan(
    p_organization_id,
    btrim(p_name),
    p_valid_from,
    p_valid_to,
    p_source_kind,
    p_source_id
  );

  insert into public.audit_logs(
    organization_id, actor_user_id, action, entity_type, entity_id, after_data, reason
  ) values (
    p_organization_id,
    auth.uid(),
    'accounting_plan.draft_request',
    'accounting_plan',
    v_result,
    jsonb_build_object(
      'source_kind', p_source_kind,
      'source_id', p_source_id,
      'valid_from', p_valid_from,
      'valid_to', p_valid_to,
      'bootstrap_mode', v_bootstrap_mode,
      'current_competence', v_current_month
    ),
    btrim(p_reason)
  );

  perform private.idempotency_complete(p_organization_id, p_idempotency_key, v_result);
  return v_result;
end;
$function$;

revoke all on function public.create_tenant_accounting_draft(uuid, text, date, date, text, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.create_tenant_accounting_draft(uuid, text, date, date, text, uuid, text, text)
  to authenticated;

-- Updated pre-publication validation: authorizes valid_from = current civil competence ONLY
-- when initial bootstrap eligibility is proven; preserves all existing controls and issue codes.
create or replace function public.preview_accounting_plan_publication(
  p_organization_id uuid,
  p_plan_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_plan public.accounting_plans%rowtype;
  v_accounts integer;
  v_analytic integer;
  v_category_total integer;
  v_cash_total integer;
  v_missing_categories integer;
  v_missing_cash integer;
  v_invalid_category integer;
  v_invalid_cash integer;
  v_bad_hierarchy integer;
  v_cycles integer;
  v_overlap integer;
  v_issues jsonb := '[]'::jsonb;
  v_today date;
  v_current_month date;
  v_bootstrap jsonb;
  v_bootstrap_eligible boolean := false;
  v_bootstrap_mode text := 'future_plan';
begin
  perform private.require_permission(p_organization_id, 'accounting.manage');

  if p_plan_id is null then
    raise exception 'accounting plan is required' using errcode = '22023';
  end if;

  v_today := private.tenant_current_date(p_organization_id);
  v_current_month := date_trunc('month', v_today)::date;

  select * into v_plan
  from public.accounting_plans p
  where p.organization_id = p_organization_id and p.id = p_plan_id;

  if not found then
    raise exception 'accounting plan outside organization' using errcode = '23503';
  end if;

  v_bootstrap := private.tenant_initial_accounting_bootstrap_status(p_organization_id);
  v_bootstrap_eligible := coalesce((v_bootstrap->>'eligible')::boolean, false);

  select count(*), count(*) filter (where row_type = 'analytic' and active)
    into v_accounts, v_analytic
  from public.accounting_accounts
  where organization_id = p_organization_id and accounting_plan_id = p_plan_id;

  select count(*) into v_bad_hierarchy
  from public.accounting_accounts child
  join public.accounting_accounts parent
    on parent.organization_id = child.organization_id
    and parent.accounting_plan_id = child.accounting_plan_id
    and parent.id = child.parent_account_id
  where child.organization_id = p_organization_id
    and child.accounting_plan_id = p_plan_id
    and (parent.row_type = 'analytic' or parent.nature <> child.nature);

  with recursive ancestry as (
    select a.id root_id, a.parent_account_id, a.id as current_id,
      array[a.id] path, false is_cycle
    from public.accounting_accounts a
    where a.organization_id = p_organization_id and a.accounting_plan_id = p_plan_id
    union all
    select ancestry.root_id, parent.parent_account_id, parent.id,
      ancestry.path || parent.id, parent.id = any(ancestry.path)
    from ancestry
    join public.accounting_accounts parent
      on parent.organization_id = p_organization_id
     and parent.accounting_plan_id = p_plan_id
     and parent.id = ancestry.parent_account_id
    where not ancestry.is_cycle
  )
  select count(distinct root_id) filter (where is_cycle) into v_cycles from ancestry;

  select count(*),
    count(*) filter (where not exists (
      select 1 from public.financial_category_account_mappings m
      where m.organization_id = c.organization_id and m.accounting_plan_id = p_plan_id
        and m.category_id = c.id
    ))
  into v_category_total, v_missing_categories
  from public.financial_categories c
  where c.organization_id = p_organization_id and c.active;

  select count(*),
    count(*) filter (where not exists (
      select 1 from public.financial_account_accounting_mappings m
      where m.organization_id = a.organization_id and m.accounting_plan_id = p_plan_id
        and m.financial_account_id = a.id
    ))
  into v_cash_total, v_missing_cash
  from public.financial_accounts a
  where a.organization_id = p_organization_id and a.active;

  select count(*) into v_invalid_category
  from public.financial_category_account_mappings m
  join public.financial_categories c
    on c.organization_id = m.organization_id and c.id = m.category_id
  join public.accounting_accounts a
    on a.organization_id = m.organization_id and a.accounting_plan_id = m.accounting_plan_id
    and a.id = m.accounting_account_id
  where m.organization_id = p_organization_id and m.accounting_plan_id = p_plan_id
    and (not a.active or a.row_type <> 'analytic'
      or (c.domain in ('member_receivable', 'institutional_revenue') and a.nature <> 'revenue')
      or (c.domain = 'institutional_expense' and a.nature not in ('cost', 'expense', 'financial_result'))
      or c.domain not in ('member_receivable', 'institutional_revenue', 'institutional_expense'));

  select count(*) into v_invalid_cash
  from public.financial_account_accounting_mappings m
  join public.accounting_accounts a
    on a.organization_id = m.organization_id and a.accounting_plan_id = m.accounting_plan_id
    and a.id = m.accounting_account_id
  where m.organization_id = p_organization_id and m.accounting_plan_id = p_plan_id
    and (not a.active or a.row_type <> 'analytic' or a.nature <> 'patrimonial');

  select count(*) into v_overlap
  from public.accounting_plans other
  where other.organization_id = p_organization_id and other.id <> p_plan_id
    and other.status = 'published'
    and other.valid_from <= v_plan.valid_to and other.valid_to >= v_plan.valid_from;

  if v_plan.status <> 'draft' then
    v_issues := v_issues || '["not_draft"]'::jsonb;
  end if;

  if v_plan.valid_from > v_current_month then
    v_bootstrap_mode := 'future_plan';
  elsif v_plan.valid_from = v_current_month and v_bootstrap_eligible then
    v_bootstrap_mode := 'initial_current_competence';
  else
    v_bootstrap_mode := case
      when v_plan.valid_from = v_current_month then 'initial_current_competence_blocked'
      else 'retroactive_blocked'
    end;
    v_issues := v_issues || '["nonfuture_start"]'::jsonb;
  end if;

  -- Initial current-competence publication must include all eight Anexo III roles.
  -- The existing role constraint guarantees exactly eight allowed unique role codes;
  -- recheck active analytic targets and their compatible nature at publication.
  if v_bootstrap_mode = 'initial_current_competence' and (
    select count(*)
    from public.accounting_plan_role_mappings m
    join public.accounting_accounts a
      on a.organization_id = m.organization_id
      and a.accounting_plan_id = m.accounting_plan_id
      and a.id = m.accounting_account_id
    where m.organization_id = p_organization_id
      and m.accounting_plan_id = p_plan_id
      and a.active and a.row_type = 'analytic'
      and (
        (m.role_code = 'revenue_deduction' and a.nature = 'revenue')
        or (m.role_code = 'financial_fee_expense' and a.nature in ('expense', 'financial_result'))
        or (m.role_code in ('member_receivable_control', 'institutional_receivable_control',
          'member_advance_liability', 'institutional_payable_control',
          'opening_balance_contra', 'closing_result_account') and a.nature = 'patrimonial')
      )
  ) <> 8 then
    v_issues := v_issues || '["initial_roles_unmapped"]'::jsonb;
  end if;

  if v_overlap > 0 then v_issues := v_issues || '["published_overlap"]'::jsonb; end if;
  if v_accounts = 0 then v_issues := v_issues || '["empty_chart"]'::jsonb; end if;
  if v_analytic = 0 then v_issues := v_issues || '["no_active_analytic"]'::jsonb; end if;
  if v_bad_hierarchy > 0 then v_issues := v_issues || '["invalid_hierarchy"]'::jsonb; end if;
  if v_cycles > 0 then v_issues := v_issues || '["hierarchy_cycle"]'::jsonb; end if;
  if v_missing_categories > 0 then v_issues := v_issues || '["categories_unmapped"]'::jsonb; end if;
  if v_missing_cash > 0 then v_issues := v_issues || '["cash_accounts_unmapped"]'::jsonb; end if;
  if v_invalid_category > 0 then v_issues := v_issues || '["invalid_category_mappings"]'::jsonb; end if;
  if v_invalid_cash > 0 then v_issues := v_issues || '["invalid_cash_mappings"]'::jsonb; end if;

  return jsonb_build_object(
    'plan_id', v_plan.id,
    'status', v_plan.status,
    'ready', jsonb_array_length(v_issues) = 0,
    'issues', v_issues,
    'account_count', v_accounts,
    'analytic_account_count', v_analytic,
    'active_category_count', v_category_total,
    'missing_category_count', v_missing_categories,
    'active_financial_account_count', v_cash_total,
    'missing_financial_account_count', v_missing_cash,
    'invalid_category_mapping_count', v_invalid_category,
    'invalid_financial_mapping_count', v_invalid_cash,
    'invalid_hierarchy_count', v_bad_hierarchy,
    'hierarchy_cycle_count', v_cycles,
    'overlapping_published_plan_count', v_overlap,
    'current_competence', v_current_month,
    'bootstrap_mode', v_bootstrap_mode,
    'initial_bootstrap_eligible', v_bootstrap_eligible,
    'published_plan_count', coalesce((v_bootstrap->>'published_plan_count')::integer, 0),
    'has_financial_facts', coalesce((v_bootstrap->>'has_financial_facts')::boolean, true),
    'has_opening_entries', coalesce((v_bootstrap->>'has_opening_entries')::boolean, true),
    'has_legacy_records', coalesce((v_bootstrap->>'has_legacy_records')::boolean, true),
    'bootstrap_blocking_reasons', coalesce(v_bootstrap->'blocking_reasons', '[]'::jsonb),
    'checked_at', clock_timestamp()
  );
end;
$function$;

revoke all on function public.preview_accounting_plan_publication(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.preview_accounting_plan_publication(uuid, uuid)
  to authenticated;

-- Updated governed publication: preserves PT409 concurrency conflict codes, acquires
-- organizations FOR UPDATE (linearized against financial fact FOR SHARE guards),
-- and explicitly revalidates initial bootstrap eligibility at publication time (fail-closed).
create or replace function public.publish_validated_accounting_plan(
  p_organization_id uuid,
  p_plan_id uuid,
  p_expected_valid_from date,
  p_expected_valid_to date,
  p_reason text,
  p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_plan public.accounting_plans%rowtype;
  v_id uuid;
  v_check jsonb;
  v_bootstrap jsonb;
  v_today date;
  v_current_month date;
begin
  perform private.require_permission(p_organization_id, 'accounting.manage');

  if p_plan_id is null or p_expected_valid_from is null or p_expected_valid_to is null
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or p_idempotency_key is null or length(btrim(p_idempotency_key)) not between 1 and 200
  then
    raise exception 'invalid accounting publication request' using errcode = '22023';
  end if;

  v_id := private.idempotency_begin(
    p_organization_id,
    'publish_validated_accounting_plan',
    p_idempotency_key,
    jsonb_build_object(
      'plan', p_plan_id,
      'from', p_expected_valid_from,
      'to', p_expected_valid_to,
      'reason', btrim(p_reason)
    )
  );
  if v_id is not null then
    return v_id;
  end if;

  -- Synchronize tenant-scoped publication against configuration edits and concurrent financial writers.
  perform 1 from public.organizations where id = p_organization_id for update;
  if not found then
    raise exception 'organization not found' using errcode = '23503';
  end if;

  select * into v_plan
  from public.accounting_plans
  where organization_id = p_organization_id and id = p_plan_id
  for update;

  if not found then
    raise exception 'accounting plan outside organization' using errcode = '23503';
  end if;
  if v_plan.status <> 'draft' then
    raise exception 'accounting plan is no longer a draft' using errcode = 'PT409';
  end if;
  if v_plan.valid_from is distinct from p_expected_valid_from
    or v_plan.valid_to is distinct from p_expected_valid_to
  then
    raise exception 'accounting plan dates changed; reload before publishing' using errcode = 'PT409';
  end if;

  v_today := private.tenant_current_date(p_organization_id);
  v_current_month := date_trunc('month', v_today)::date;
  v_bootstrap := private.tenant_initial_accounting_bootstrap_status(p_organization_id);

  -- Explicit fail-closed revalidation under lock for current-competence initial bootstrap.
  if v_plan.valid_from <= v_current_month then
    if v_plan.valid_from <> v_current_month
      or v_bootstrap is null
      or v_bootstrap->>'eligible' is distinct from 'true'
    then
      raise exception 'accounting plan lost initial current-competence bootstrap eligibility: %',
        coalesce(v_bootstrap->'blocking_reasons', '["nonfuture_start"]'::jsonb)
        using errcode = '23514';
    end if;
  end if;

  v_check := public.preview_accounting_plan_publication(p_organization_id, p_plan_id);
  if v_check is null or v_check->>'ready' is distinct from 'true' then
    raise exception 'accounting plan is not ready for publication: %',
      coalesce(v_check->'issues', '[]'::jsonb)
      using errcode = '23514';
  end if;

  v_id := public.publish_accounting_plan(p_organization_id, p_plan_id);

  insert into public.audit_logs(
    organization_id, actor_user_id, action, entity_type, entity_id, after_data, reason
  ) values (
    p_organization_id,
    auth.uid(),
    'accounting_plan.validated_publish',
    'accounting_plan',
    v_id,
    jsonb_build_object(
      'status', 'published',
      'validated_from', v_plan.valid_from,
      'validated_to', v_plan.valid_to,
      'active_categories', v_check->'active_category_count',
      'active_financial_accounts', v_check->'active_financial_account_count',
      'bootstrap_mode', coalesce(v_check->>'bootstrap_mode', 'future_plan'),
      'current_competence', v_current_month,
      'initial_bootstrap_eligible', coalesce((v_bootstrap->>'eligible')::boolean, false)
    ),
    btrim(p_reason)
  );

  perform private.idempotency_complete(p_organization_id, p_idempotency_key, v_id);
  return v_id;
end;
$function$;

revoke all on function public.publish_validated_accounting_plan(uuid, uuid, date, date, text, text)
  from public, anon, authenticated;
grant execute on function public.publish_validated_accounting_plan(uuid, uuid, date, date, text, text)
  to authenticated;

-- Preserve revoked direct execution on legacy publish_accounting_plan (defense in depth).
revoke execute on function public.publish_accounting_plan(uuid, uuid)
  from public, anon, authenticated;
