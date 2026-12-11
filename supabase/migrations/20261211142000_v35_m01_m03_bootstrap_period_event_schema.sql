-- Forward fix for DEV schema mismatch (42703) after the initial bootstrap migration.
-- financial_periods has no status column; period_events is the authoritative history.
-- Keep existing authorization, guards, and eligibility predicates unchanged.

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
    -- Period state is event-sourced; a period row alone is not financial history.
    -- Any close/reopen event disqualifies initial current-competence bootstrap.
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
