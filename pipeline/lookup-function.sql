-- CashCows payment-standard lookup — exposed automatically by Supabase as
-- an RPC endpoint (POST https://<project>.supabase.co/rest/v1/rpc/get_payment_standard
-- with JSON body {"p_zip": "53202", "p_beds": 2}). No separate API server
-- needed for the MVP — this is the whole "API layer" from the spec.
--
-- Lookup order: pha_overrides (most recent effective_date) -> payment_standards
-- (most recent fiscal_year) -> empty result set (extension treats as "no
-- data available" and falls back to its bundled table).
create or replace function get_payment_standard(p_zip text, p_beds smallint)
returns table (
  payment_standard integer,
  source text,
  pha_name text,
  fiscal_year integer
)
language sql
stable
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
    order by fiscal_year desc
    limit 1
  )
  select * from override
  union all
  select * from hud
  where not exists (select 1 from override)
  limit 1;
$$;
