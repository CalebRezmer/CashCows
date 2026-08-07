-- Seeds pha_overrides from the HACM data already in src/data.js.
--
-- IMPORTANT: this is the SAME partial table already flagged in
-- README.md ("PARTIAL exception table — encode the full PDF before
-- shipping publicly") — it only covers the 6 ZIPs that had known
-- exception rates, not a full Milwaukee coverage map. HACM's *base*
-- rate (used for every other Milwaukee ZIP) isn't seeded here at all,
-- because it isn't tied to specific ZIPs in the current data — doing so
-- would mean guessing which ZIPs fall under HACM's jurisdiction, which
-- isn't something to fabricate. Those ZIPs will simply fall through to
-- the national HUD SAFMR number via get_payment_standard() until the
-- full HACM chart is encoded (still an open TODO, unrelated to this
-- pipeline).
insert into pha_overrides (zip_code, bedroom_size, payment_standard, pha_name, effective_date)
values
  ('53202', 2, 2211, 'HACM', '2026-01-01'),
  ('53202', 3, 2728, 'HACM', '2026-01-01'),
  ('53203', 2, 2211, 'HACM', '2026-01-01'),
  ('53203', 3, 2728, 'HACM', '2026-01-01'),
  ('53217', 2, 2013, 'HACM', '2026-01-01'),
  ('53217', 3, 2475, 'HACM', '2026-01-01'),
  ('53211', 2, 1804, 'HACM', '2026-01-01'),
  ('53211', 3, 2222, 'HACM', '2026-01-01'),
  ('53207', 2, 1496, 'HACM', '2026-01-01'),
  ('53207', 3, 1837, 'HACM', '2026-01-01'),
  ('53154', 2, 1947, 'HACM', '2026-01-01'),
  ('53154', 3, 2398, 'HACM', '2026-01-01')
on conflict (zip_code, bedroom_size, pha_name)
do update set
  payment_standard = excluded.payment_standard,
  effective_date = excluded.effective_date,
  source = 'pha_verified';
