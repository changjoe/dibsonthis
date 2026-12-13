// Pick where lists are stored. The self-hosted server ignores this file and
// serves its own config.js, so you only edit this for GitHub Pages.
//
//   backend: 'local'     Demo. Data stays in this browser; friends can't see it.
//   backend: 'supabase'  Shared lists via Supabase (free tier). Fill in both values
//                        from Supabase > Project Settings > API. The key is the
//                        public "anon" / "publishable" key, never the service_role
//                        or secret key. It is safe to commit: all data access goes
//                        through capability-checked SQL functions (see supabase/schema.sql).
//   backend: 'server'    A self-hosted server on another origin, e.g.
//                        serverUrl: 'https://wishlist.example.com'
window.WISHLIST_CONFIG = {
  backend: 'supabase',
  supabaseUrl: 'https://zkilsqccdpwmbhbazech.supabase.co',
  supabaseKey: 'sb_publishable_ZgCjkXYJ--6bFgBGNa1Jow_rTfNEPG3', // publishable key, safe to commit
  serverUrl: '',
};
