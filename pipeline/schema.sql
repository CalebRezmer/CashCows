-- CashCows HUD payment standards pipeline — Postgres schema.
-- Run this once against your Supabase project (SQL Editor, or `psql` /
-- `supabase db push` if you're using the CLI + migrations).

create table if not exists payment_standards (
  id bigserial primary key,
  zip_code text not null,
  bedroom_size smallint not null, -- 0=studio ... 6
  payment_standard integer not null, -- dollars
  fiscal_year integer not null,
  source text not null default 'hud_fmr_county', -- 'hud_fmr_county' (flat, county-wide) | 'hud_safmr_advisory' (real per-ZIP, not legally mandated for this metro) | 'hud_safmr_mandatory' (real per-ZIP, legally required standard)
  updated_at timestamptz not null default now(),
  unique (zip_code, bedroom_size, fiscal_year)
);

create table if not exists pha_overrides (
  id bigserial primary key,
  zip_code text not null,
  bedroom_size smallint not null,
  payment_standard integer not null,
  pha_name text not null, -- e.g. 'HACM'
  effective_date date not null,
  source text not null default 'pha_verified',
  unique (zip_code, bedroom_size, pha_name)
);

create index if not exists idx_ps_zip on payment_standards (zip_code);
create index if not exists idx_override_zip on pha_overrides (zip_code);

-- The publishable key ships inside the extension, so treat it as public: it
-- may call get_payment_standard() (lookup-function.sql) and nothing else.
-- The pipeline writes with the service role key, which this does not affect.
alter table payment_standards enable row level security;
alter table pha_overrides enable row level security;
revoke all on payment_standards, pha_overrides from public, anon, authenticated;
