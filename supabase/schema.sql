-- Wishlist app: Postgres schema + RPC API (Supabase / any Postgres + PostgREST).
--
-- Security model
--   * No user accounts. A list has two capabilities:
--       - admin_key  : secret held by the creator (only its SHA-256 is stored)
--       - share_id   : unguessable id given to friends and family
--   * Every table has RLS enabled with NO policies, and table privileges are
--     revoked from anon/authenticated, so the public API key cannot read or
--     write tables directly.
--   * All access goes through the SECURITY DEFINER functions below, which
--     check the capability for each call. This is the whole API surface.
--
-- Run this whole file once in the Supabase SQL editor (it is idempotent:
-- safe to re-run after pulling a newer version).

create table if not exists public.lists (
  id              uuid primary key default gen_random_uuid(),
  share_id        text not null unique,
  admin_key_hash  text not null,
  title           text not null check (char_length(title) between 1 and 200),
  occasion        text not null default 'other' check (char_length(occasion) <= 40),
  event_date      date,
  owner_name      text check (char_length(owner_name) <= 100),
  description     text check (char_length(description) <= 2000),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table if not exists public.items (
  id                uuid primary key default gen_random_uuid(),
  list_id           uuid not null references public.lists(id) on delete cascade,
  position          integer not null default 0,
  name              text not null check (char_length(name) between 1 and 300),
  url               text check (url is null or (url ~* '^https?://' and char_length(url) <= 2000)),
  -- An https URL, or a client-compressed data URL (kept small on purpose).
  image             text check (image is null or (
                      (image ~* '^https://' and char_length(image) <= 2000) or
                      (image ~ '^data:image/(png|jpeg|webp|gif);base64,' and octet_length(image) <= 1500000))),
  notes             text check (char_length(notes) <= 2000),
  claimed_at        timestamptz,
  claim_token_hash  text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists items_list_idx on public.items(list_id, position);

create table if not exists public.comments (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null references public.items(id) on delete cascade,
  list_id     uuid not null references public.lists(id) on delete cascade,
  body        text not null check (char_length(body) between 1 and 1000),
  is_owner    boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists comments_item_idx on public.comments(item_id, created_at);

-- Automatic deletion (added after the first release, so it is an ALTER):
-- a list is deleted a month after its date, or 3 months after creation if it
-- has no date. Same rule as web/js/retention.js.
alter table public.lists add column if not exists delete_on date;

alter table public.lists    enable row level security;
alter table public.items    enable row level security;
alter table public.comments enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on public.lists, public.items, public.comments from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on public.lists, public.items, public.comments from authenticated';
  end if;
end $$;

-- ---------------------------------------------------------------- helpers

create or replace function public._wl_today() returns date
language sql stable set search_path = public, pg_temp as $$
  select (now() at time zone 'UTC')::date
$$;

create or replace function public._wl_delete_on(p_created timestamptz, p_event date) returns date
language sql stable set search_path = public, pg_temp as $$
  select greatest(
    case when p_event is not null then (p_event + interval '1 month')::date
         else ((p_created at time zone 'UTC')::date + interval '3 months')::date end,
    public._wl_today() + 1)
$$;

update public.lists set delete_on = public._wl_delete_on(created_at, event_date) where delete_on is null;
alter table public.lists alter column delete_on set not null;
create index if not exists lists_delete_on_idx on public.lists(delete_on);

create or replace function public._wl_hash(p text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select encode(sha256(convert_to(p, 'UTF8')), 'hex')
$$;

create or replace function public._wl_token(p_hex_len int) returns text
language sql volatile set search_path = public, pg_temp as $$
  select substr(replace(gen_random_uuid()::text, '-', '') ||
                replace(gen_random_uuid()::text, '-', ''), 1, p_hex_len)
$$;

create or replace function public._wl_nz(p text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select nullif(btrim(p), '')
$$;

-- Returns the list row if the admin key matches, else raises 'forbidden'.
create or replace function public._wl_admin(p_list_id uuid, p_admin_key text)
returns public.lists
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r public.lists;
begin
  select * into r from public.lists
   where id = p_list_id and admin_key_hash = public._wl_hash(coalesce(p_admin_key, ''));
  if not found then
    raise exception 'forbidden' using errcode = 'P0001';
  end if;
  -- Past its delete_on day the list is gone, even before the purge runs.
  if r.delete_on <= public._wl_today() then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return r;
end $$;

create or replace function public._wl_shared(p_share_id text)
returns public.lists
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r public.lists;
begin
  select * into r from public.lists where share_id = p_share_id and delete_on > public._wl_today();
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return r;
end $$;

-- Full list document. p_admin adds the fields only the creator needs.
create or replace function public._wl_doc(p_list public.lists, p_admin boolean)
returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'list', jsonb_build_object(
        'share_id', p_list.share_id, 'title', p_list.title, 'occasion', p_list.occasion,
        'event_date', p_list.event_date, 'owner_name', p_list.owner_name,
        'description', p_list.description, 'updated_at', p_list.updated_at,
        'delete_on', p_list.delete_on)
      || case when p_admin then jsonb_build_object('id', p_list.id, 'created_at', p_list.created_at)
              else '{}'::jsonb end,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', i.id, 'position', i.position, 'name', i.name, 'url', i.url,
          'image', i.image, 'notes', i.notes,
          'claimed', i.claimed_at is not null, 'claimed_at', i.claimed_at,
          'comments', coalesce((
             select jsonb_agg(jsonb_build_object(
                 'id', c.id, 'body', c.body, 'is_owner', c.is_owner, 'created_at', c.created_at)
               order by c.created_at, c.id)
               from public.comments c where c.item_id = i.id), '[]'::jsonb))
        order by i.position, i.created_at)
        from public.items i where i.list_id = p_list.id), '[]'::jsonb))
$$;

create or replace function public._wl_item_json(p_item public.items)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('id', p_item.id, 'position', p_item.position, 'name', p_item.name,
    'url', p_item.url, 'image', p_item.image, 'notes', p_item.notes,
    'claimed', p_item.claimed_at is not null, 'claimed_at', p_item.claimed_at,
    'comments', '[]'::jsonb)
$$;

-- ------------------------------------------------------------ creator API

create or replace function public.create_list(
  p_title text, p_occasion text default 'other', p_event_date date default null,
  p_owner_name text default null, p_description text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_key text := public._wl_token(48);
  v_share text := public._wl_token(16);
  v_id uuid;
begin
  if public._wl_nz(p_title) is null then raise exception 'title_required' using errcode = 'P0001'; end if;
  insert into public.lists(share_id, admin_key_hash, title, occasion, event_date, owner_name, description, delete_on)
  values (v_share, public._wl_hash(v_key), btrim(p_title), coalesce(public._wl_nz(p_occasion), 'other'),
          p_event_date, public._wl_nz(p_owner_name), public._wl_nz(p_description),
          public._wl_delete_on(now(), p_event_date))
  returning id into v_id;
  return jsonb_build_object('list_id', v_id, 'share_id', v_share, 'admin_key', v_key);
end $$;

create or replace function public.get_admin_list(p_list_id uuid, p_admin_key text)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return public._wl_doc(public._wl_admin(p_list_id, p_admin_key), true);
end $$;

create or replace function public.update_list(
  p_list_id uuid, p_admin_key text, p_title text, p_occasion text default 'other',
  p_event_date date default null, p_owner_name text default null, p_description text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare r public.lists := public._wl_admin(p_list_id, p_admin_key);
begin
  if public._wl_nz(p_title) is null then raise exception 'title_required' using errcode = 'P0001'; end if;
  update public.lists set title = btrim(p_title),
         occasion = coalesce(public._wl_nz(p_occasion), 'other'),
         event_date = p_event_date, owner_name = public._wl_nz(p_owner_name),
         description = public._wl_nz(p_description), updated_at = now(),
         delete_on = public._wl_delete_on(r.created_at, p_event_date)
   where id = r.id returning * into r;
  return public._wl_doc(r, true);
end $$;

create or replace function public.delete_list(p_list_id uuid, p_admin_key text)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare r public.lists := public._wl_admin(p_list_id, p_admin_key);
begin
  delete from public.lists where id = r.id;
  return jsonb_build_object('ok', true);
end $$;

-- Insert when p_item_id is null, otherwise update.
create or replace function public.save_item(
  p_list_id uuid, p_admin_key text, p_item_id uuid default null, p_name text default null,
  p_url text default null, p_image text default null, p_notes text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  l public.lists := public._wl_admin(p_list_id, p_admin_key);
  it public.items;
begin
  if public._wl_nz(p_name) is null then raise exception 'name_required' using errcode = 'P0001'; end if;
  if (select count(*) from public.items where list_id = l.id) >= 500 and p_item_id is null then
    raise exception 'too_many_items' using errcode = 'P0001';
  end if;
  if p_item_id is null then
    insert into public.items(list_id, position, name, url, image, notes)
    values (l.id, coalesce((select max(position) + 1 from public.items where list_id = l.id), 0),
            btrim(coalesce(p_name, '')), public._wl_nz(p_url), public._wl_nz(p_image), public._wl_nz(p_notes))
    returning * into it;
  else
    update public.items set name = btrim(coalesce(p_name, '')), url = public._wl_nz(p_url),
           image = public._wl_nz(p_image), notes = public._wl_nz(p_notes), updated_at = now()
     where id = p_item_id and list_id = l.id returning * into it;
    if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  end if;
  update public.lists set updated_at = now() where id = l.id;
  return public._wl_item_json(it);
end $$;

create or replace function public.delete_item(p_list_id uuid, p_admin_key text, p_item_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare l public.lists := public._wl_admin(p_list_id, p_admin_key);
begin
  delete from public.items where id = p_item_id and list_id = l.id;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  update public.lists set updated_at = now() where id = l.id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.reorder_items(p_list_id uuid, p_admin_key text, p_item_ids uuid[])
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare l public.lists := public._wl_admin(p_list_id, p_admin_key);
begin
  update public.items i set position = o.ord - 1, updated_at = now()
    from unnest(p_item_ids) with ordinality as o(id, ord)
   where i.id = o.id and i.list_id = l.id;
  update public.lists set updated_at = now() where id = l.id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.reply_comment(p_list_id uuid, p_admin_key text, p_item_id uuid, p_body text)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare l public.lists := public._wl_admin(p_list_id, p_admin_key); c public.comments;
begin
  if public._wl_nz(p_body) is null then raise exception 'body_required' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.items where id = p_item_id and list_id = l.id) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  insert into public.comments(item_id, list_id, body, is_owner)
  values (p_item_id, l.id, btrim(p_body), true) returning * into c;
  return jsonb_build_object('id', c.id, 'body', c.body, 'is_owner', c.is_owner, 'created_at', c.created_at);
end $$;

create or replace function public.delete_comment(p_list_id uuid, p_admin_key text, p_comment_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare l public.lists := public._wl_admin(p_list_id, p_admin_key);
begin
  delete from public.comments where id = p_comment_id and list_id = l.id;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------------- friends & family API

create or replace function public.get_shared_list(p_share_id text)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return public._wl_doc(public._wl_shared(p_share_id), false);
end $$;

-- Atomic: only one person can claim an item. The claimer keeps p_claim_token
-- (random, generated in their browser) so they alone can undo the claim.
create or replace function public.claim_item(p_share_id text, p_item_id uuid, p_claim_token text)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare l public.lists := public._wl_shared(p_share_id);
begin
  if char_length(coalesce(p_claim_token, '')) < 16 then
    raise exception 'bad_request' using errcode = 'P0001';
  end if;
  update public.items set claimed_at = now(), claim_token_hash = public._wl_hash(p_claim_token)
   where id = p_item_id and list_id = l.id and claimed_at is null;
  if not found then
    if exists (select 1 from public.items where id = p_item_id and list_id = l.id) then
      raise exception 'already_claimed' using errcode = 'P0001';
    end if;
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.unclaim_item(p_share_id text, p_item_id uuid, p_claim_token text)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare l public.lists := public._wl_shared(p_share_id);
begin
  update public.items set claimed_at = null, claim_token_hash = null
   where id = p_item_id and list_id = l.id
     and claim_token_hash = public._wl_hash(coalesce(p_claim_token, ''));
  if not found then raise exception 'not_your_claim' using errcode = 'P0001'; end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.add_comment(p_share_id text, p_item_id uuid, p_body text)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare l public.lists := public._wl_shared(p_share_id); c public.comments;
begin
  if public._wl_nz(p_body) is null then raise exception 'body_required' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.items where id = p_item_id and list_id = l.id) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if (select count(*) from public.comments where item_id = p_item_id) >= 200 then
    raise exception 'too_many_comments' using errcode = 'P0001';
  end if;
  insert into public.comments(item_id, list_id, body, is_owner)
  values (p_item_id, l.id, btrim(p_body), false) returning * into c;
  return jsonb_build_object('id', c.id, 'body', c.body, 'is_owner', c.is_owner, 'created_at', c.created_at);
end $$;

-- ------------------------------------------------------- automatic deletion

-- Deletes lists past their delete_on day (items and comments cascade).
-- Not callable through the API; run by pg_cron below, or by hand.
create or replace function public._wl_purge_expired() returns integer
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  delete from public.lists where delete_on <= public._wl_today();
  get diagnostics n = row_count;
  return n;
end $$;

-- Schedule the purge daily where pg_cron is available (it is on Supabase).
-- Elsewhere, expired lists still stop opening; run
--   select public._wl_purge_expired();
-- from your own scheduler to remove them.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    execute 'create extension if not exists pg_cron';
    execute $cron$select cron.schedule('wishlist-purge-expired', '17 9 * * *', 'select public._wl_purge_expired()')$cron$;
  end if;
end $$;

-- ---------------------------------------------------------------- grants
-- Postgres grants EXECUTE to PUBLIC by default; lock helpers down and expose
-- only the API functions to the Supabase API roles.

do $$
declare f text;
begin
  foreach f in array array[
    'public._wl_hash(text)', 'public._wl_token(int)', 'public._wl_nz(text)',
    'public._wl_admin(uuid,text)', 'public._wl_shared(text)',
    'public._wl_doc(public.lists,boolean)', 'public._wl_item_json(public.items)',
    'public._wl_today()', 'public._wl_delete_on(timestamptz,date)', 'public._wl_purge_expired()']
  loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon, authenticated', f);
    end if;
  end loop;
end $$;

-- Grant the API functions to the Supabase API roles explicitly, so the app
-- works even if the project turned off "Automatically expose new tables" or
-- revoked Postgres' default EXECUTE grant to PUBLIC.
do $$
declare r record;
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    return;
  end if;
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any (array[
      'create_list', 'get_admin_list', 'update_list', 'delete_list',
      'save_item', 'delete_item', 'reorder_items', 'reply_comment',
      'delete_comment', 'get_shared_list', 'claim_item', 'unclaim_item',
      'add_comment'])
  loop
    execute format('grant execute on function %s to anon, authenticated', r.sig);
  end loop;
end $$;
