// CashCows API config — fill in once you've created a Supabase project
// (see pipeline/schema.sql and pipeline/lookup-function.sql). Left blank,
// the extension keeps working exactly as before, using only the bundled
// local Milwaukee table in data.js.
//
// SECURITY: only ever put the Supabase ANON/PUBLIC key here, never the
// service role key. This file ships inside the extension bundle, which
// means anyone who installs the extension can read it. The service role
// key belongs only in the pipeline's own environment (e.g. GitHub Actions
// secrets) — see pipeline/pull-hud-data.ts — never here.
window.CashCows = window.CashCows || {};

CashCows.API_CONFIG = {
  supabaseUrl: "https://jlsfukxziwvtfctiuilk.supabase.co",
  supabaseAnonKey: "sb_publishable_bfI6TF6HNP-66GqKk7vYnA_FmJqqXd0" // publishable key — safe to embed, verified working end-to-end 2026-08-07
};

// A plain "icons/icon128.png" path only resolves inside the extension's own
// pages — content scripts run in the context of the HOST page, so any <img
// src> needs the full chrome-extension:// URL instead. Computed once here
// (apiConfig.js loads first) since every other file just needs an <img> of
// a given size, not to know anything about resolving extension URLs.
CashCows.LOGO_URL = chrome.runtime.getURL("icons/icon128.png");
CashCows.logoImg = (size) =>
  `<img src="${CashCows.LOGO_URL}" alt="" style="height:${size}px;width:${size}px;vertical-align:middle;flex-shrink:0;">`;
