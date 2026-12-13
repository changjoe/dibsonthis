-- Exports every list, item and comment as one JSON document, for moving to
-- the self-hosted server (see README, "Moving from Supabase to self-hosting").
-- Run with psql so the output goes to a file (the dashboard SQL editor may
-- truncate large results):
--
--   psql "$SUPABASE_DB_URL" -X -At -f supabase/export.sql > export.json
--
-- Admin keys and claim tokens are only stored as SHA-256 hashes, and those
-- hashes are copied as-is, so existing manage and share links keep working.
select jsonb_build_object(
  'format', 'wishlist-export-v1',
  'lists',    coalesce((select jsonb_agg(to_jsonb(l)) from public.lists l), '[]'::jsonb),
  'items',    coalesce((select jsonb_agg(to_jsonb(i)) from public.items i), '[]'::jsonb),
  'comments', coalesce((select jsonb_agg(to_jsonb(c)) from public.comments c), '[]'::jsonb)
)::text;
