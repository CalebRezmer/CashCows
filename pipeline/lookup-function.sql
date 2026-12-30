-- CashCows payment-standard lookup — exposed automatically by Supabase as
-- an RPC endpoint (POST https://<project>.supabase.co/rest/v1/rpc/get_payment_standard
-- with JSON body {"p_zip": "53202", "p_beds": 2}). No separate API server
-- needed for the MVP — this is the whole "API layer" from the spec.
--
-- Lookup order: pha_overrides (most recent effective_date) -> payment_standards,
-- most recent fiscal_year first, then within a year hud_safmr_mandatory >
-- hud_safmr_advisory > hud_fmr_county (real per-ZIP data before the flat
-- county-wide fallback). Year has to come first: with tier first, a ZIP
-- whose label changed between years (FY26 "mandatory" -> FY27 "advisory",
-- or a failed mandate lookup during the pull) kept serving last year's
-- number indefinitely -> empty result set (extension
-- treats as "no data available"; see paymentStandardApi.js/data.js for what
-- it does with that — should NOT silently substitute an unrelated ZIP's
-- local table, that was the whole bug this replaced).
create or replace function get_payment_standard(p_zip text, p_beds smallint)
returns table (
  payment_standard integer,
  source text,
  pha_name text,
  fiscal_year integer
)
language sql
stable
-- Runs as the function owner because the public key has no direct access to
-- the tables (see schema.sql). Keep this here: "create or replace" resets it
-- to invoker when omitted, and every ZIP lookup would then be denied.
security definer
set search_path = public
as $$
  with override as (
    select payment_standard, source, pha_name,
           extract(year from effective_date)::int as fiscal_year
    from pha_overrides
    where zip_code = p_zip and bedroom_size = p_beds
    order by effective_date desc
    limit 1
  ),
  hud as (
    select payment_standard, source, null::text as pha_name, fiscal_year
    from payment_standards
    where zip_code = p_zip and bedroom_size = p_beds
    order by
      fiscal_year desc,
      case source
        when 'hud_safmr_mandatory' then 1
        when 'hud_safmr_advisory'  then 2
        when 'hud_fmr_county'      then 3
        else 4
      end
    limit 1
  )
  select * from override
  union all
  select * from hud
  where not exists (select 1 from override)
  limit 1;
$$;

grant execute on function get_payment_standard(text, smallint) to anon, authenticated;
