-- StoreOwl Wholesale: the whole database. Safe to run again.
-- Rule (same as StoreOwl): the app never reads or writes tables directly. Every call goes through a
-- security-definer function that checks who is signed in and which company they belong to.

-- ===== Phase 0: companies, people, states, change history (2026-11-26) =====

create table if not exists companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  phone text not null default '',
  email text not null default '',            -- where customers reply to invoices
  addr text not null default '',
  city text not null default '',
  state text not null default '',            -- mailing address state (not the same as the states they sell in)
  zip text not null default '',
  created_by uuid not null,
  created_at timestamptz not null default now(),
  is_test boolean not null default false
);

create table if not exists company_members (
  company_id uuid not null references companies(id) on delete cascade,
  user_id uuid not null,
  email text not null default '',
  name text not null default '',
  role text not null check (role in ('owner','manager','staff')),
  created_at timestamptz not null default now(),
  primary key (company_id, user_id)
);
create index if not exists company_members_user on company_members(user_id);

-- The states a company sells in. Exactly one home state. Phase 4 hangs each state's rules on this row.
create table if not exists company_states (
  company_id uuid not null references companies(id) on delete cascade,
  state text not null check (state ~ '^[A-Z]{2}$'),
  is_home boolean not null default false,
  added_at timestamptz not null default now(),
  added_by uuid,
  primary key (company_id, state)
);
create unique index if not exists company_states_one_home on company_states(company_id) where is_home;

-- An invite waits for that email to sign in, then becomes a member.
create table if not exists company_invites (
  company_id uuid not null references companies(id) on delete cascade,
  email text not null check (email = lower(email) and email like '%_@_%'),
  role text not null check (role in ('owner','manager','staff')),
  invited_by uuid,
  created_at timestamptz not null default now(),
  primary key (company_id, email)
);

-- Who changed what, for every company (wholesalers need this for audits).
create table if not exists change_log (
  id bigint generated always as identity primary key,
  company_id uuid not null references companies(id) on delete cascade,
  at timestamptz not null default now(),
  by_user uuid,
  by_name text not null default '',
  what text not null,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists change_log_company on change_log(company_id, at desc);

alter table companies enable row level security;
alter table company_members enable row level security;
alter table company_states enable row level security;
alter table company_invites enable row level security;
alter table change_log enable row level security;
revoke all on companies, company_members, company_states, company_invites, change_log from anon, authenticated;

-- ----- helpers -----
create or replace function _me() returns uuid language sql stable as $$ select auth.uid() $$;
create or replace function _my_email() returns text language sql stable as $$
  select lower(coalesce(auth.jwt() ->> 'email', '')) $$;

create or replace function _role_in(p_company uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from company_members where company_id = p_company and user_id = auth.uid() $$;

-- Refuses unless the signed-in person has at least this role (owner > manager > staff).
create or replace function _need(p_company uuid, p_min text) returns text
language plpgsql stable security definer set search_path = public as $$
declare r text := _role_in(p_company); rank int; need int;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if r is null then raise exception 'no access to this company'; end if;
  rank := case r when 'owner' then 3 when 'manager' then 2 else 1 end;
  need := case p_min when 'owner' then 3 when 'manager' then 2 else 1 end;
  if rank < need then raise exception 'only % can do this', case p_min when 'owner' then 'an owner' else 'a manager or owner' end; end if;
  return r;
end $$;

create or replace function _log(p_company uuid, p_what text, p_detail jsonb) returns void
language sql security definer set search_path = public as $$
  insert into change_log(company_id, by_user, by_name, what, detail)
  select p_company, auth.uid(),
    coalesce((select nullif(name,'') from company_members where company_id = p_company and user_id = auth.uid()), _my_email()),
    p_what, coalesce(p_detail, '{}'::jsonb) $$;

create or replace function _clean_state(s text) returns text language sql immutable as $$
  select case when upper(trim(coalesce(s,''))) in ('AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN',
    'IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA',
    'RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY') then upper(trim(s)) end $$;

create or replace function _company_json(p_company uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', c.id, 'name', c.name, 'phone', c.phone, 'email', c.email, 'addr', c.addr, 'city', c.city,
    'state', c.state, 'zip', c.zip, 'created_at', c.created_at, 'is_test', c.is_test,
    'role', _role_in(c.id),
    'home', (select state from company_states where company_id = c.id and is_home),
    'others', coalesce((select jsonb_agg(state order by state) from company_states where company_id = c.id and not is_home), '[]'::jsonb))
  from companies c where c.id = p_company $$;

-- ----- sign in -----
-- Run after every sign-in: turns waiting invites for this email into memberships, then lists the companies.
create or replace function my_companies() returns jsonb
language plpgsql security definer set search_path = public as $$
declare e text := _my_email(); u uuid := auth.uid(); inv record;
begin
  if u is null then raise exception 'not signed in'; end if;
  if e <> '' then
    for inv in delete from company_invites where email = e returning * loop
      insert into company_members(company_id, user_id, email, role) values (inv.company_id, u, e, inv.role)
        on conflict (company_id, user_id) do nothing;
      perform _log(inv.company_id, 'joined', jsonb_build_object('email', e, 'role', inv.role));
    end loop;
  end if;
  return coalesce((select jsonb_agg(_company_json(m.company_id) order by c.name)
    from company_members m join companies c on c.id = m.company_id where m.user_id = u), '[]'::jsonb);
end $$;

-- ----- company setup -----
-- p: {name, phone, email, addr, city, state, zip, home, others[], your_name}
create or replace function create_company(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u uuid := auth.uid(); cid uuid; h text := _clean_state(p->>'home'); s text; made int;
begin
  if u is null then raise exception 'not signed in'; end if;
  if length(trim(coalesce(p->>'name',''))) = 0 then raise exception 'company name is needed'; end if;
  if h is null then raise exception 'pick the state you are in'; end if;
  select count(*) into made from companies where created_by = u and created_at > now() - interval '1 day';
  if made >= 3 then raise exception 'too many companies made today'; end if;
  insert into companies(name, phone, email, addr, city, state, zip, created_by)
    values (trim(p->>'name'), coalesce(trim(p->>'phone'),''), lower(coalesce(trim(p->>'email'),'')), coalesce(trim(p->>'addr'),''),
      coalesce(trim(p->>'city'),''), coalesce(_clean_state(p->>'state'),''), coalesce(trim(p->>'zip'),''), u)
    returning id into cid;
  insert into company_members(company_id, user_id, email, name, role)
    values (cid, u, _my_email(), coalesce(trim(p->>'your_name'),''), 'owner');
  insert into company_states(company_id, state, is_home, added_by) values (cid, h, true, u);
  for s in select distinct _clean_state(x) from jsonb_array_elements_text(coalesce(p->'others','[]'::jsonb)) x loop
    if s is not null and s <> h then insert into company_states(company_id, state, is_home, added_by) values (cid, s, false, u); end if;
  end loop;
  perform _levels_ensure(cid);
  perform _log(cid, 'company made', jsonb_build_object('name', trim(p->>'name'), 'home', h));
  return _company_json(cid);
end $$;

-- Owners and managers change the company's details. Only the keys sent change.
create or replace function company_put(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare before jsonb;
begin
  perform _need(p_company, 'manager');
  if p ? 'name' and length(trim(coalesce(p->>'name',''))) = 0 then raise exception 'company name is needed'; end if;
  select to_jsonb(c) - 'id' - 'created_by' - 'created_at' - 'is_test' into before from companies c where id = p_company;
  update companies set
    name  = case when p ? 'name'  then trim(p->>'name') else name end,
    phone = case when p ? 'phone' then trim(coalesce(p->>'phone','')) else phone end,
    email = case when p ? 'email' then lower(trim(coalesce(p->>'email',''))) else email end,
    addr  = case when p ? 'addr'  then trim(coalesce(p->>'addr','')) else addr end,
    city  = case when p ? 'city'  then trim(coalesce(p->>'city','')) else city end,
    state = case when p ? 'state' then coalesce(_clean_state(p->>'state'),'') else state end,
    zip   = case when p ? 'zip'   then trim(coalesce(p->>'zip','')) else zip end
  where id = p_company;
  perform _log(p_company, 'company details changed', jsonb_build_object('before', before));
  return _company_json(p_company);
end $$;

-- Owners only: the home state and the other states. A state taken off keeps its history (rows come back if re-added).
create or replace function company_states_set(p_company uuid, p_home text, p_others jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare h text := _clean_state(p_home); u uuid := auth.uid(); want text[]; before jsonb;
begin
  perform _need(p_company, 'owner');
  if h is null then raise exception 'pick the state you are in'; end if;
  select array_agg(distinct s) into want from (select _clean_state(x) s from jsonb_array_elements_text(coalesce(p_others,'[]'::jsonb)) x) t
    where s is not null and s <> h;
  want := coalesce(want, '{}');
  before := _company_json(p_company);
  delete from company_states where company_id = p_company and state <> h and not (state = any(want));
  update company_states set is_home = false where company_id = p_company and is_home and state <> h;
  insert into company_states(company_id, state, is_home, added_by) values (p_company, h, true, u)
    on conflict (company_id, state) do update set is_home = true;
  insert into company_states(company_id, state, is_home, added_by) select p_company, s, false, u from unnest(want) s
    on conflict (company_id, state) do nothing;
  perform _log(p_company, 'states changed', jsonb_build_object('before', jsonb_build_object('home', before->'home', 'others', before->'others'),
    'after', jsonb_build_object('home', h, 'others', to_jsonb(want))));
  return _company_json(p_company);
end $$;

-- ----- people -----
create or replace function members_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  return jsonb_build_object(
    'members', coalesce((select jsonb_agg(jsonb_build_object('user_id', user_id, 'email', email, 'name', name, 'role', role,
      'me', user_id = auth.uid()) order by case role when 'owner' then 1 when 'manager' then 2 else 3 end, email)
      from company_members where company_id = p_company), '[]'::jsonb),
    'invites', coalesce((select jsonb_agg(jsonb_build_object('email', email, 'role', role, 'at', created_at) order by created_at)
      from company_invites where company_id = p_company), '[]'::jsonb));
end $$;

create or replace function invite_put(p_company uuid, p_email text, p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e text := lower(trim(coalesce(p_email,'')));
begin
  perform _need(p_company, 'owner');
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'that email doesn''t look right'; end if;
  if p_role not in ('owner','manager','staff') then raise exception 'pick a role'; end if;
  if exists (select 1 from company_members where company_id = p_company and email = e) then raise exception 'already in this company'; end if;
  insert into company_invites(company_id, email, role, invited_by) values (p_company, e, p_role, auth.uid())
    on conflict (company_id, email) do update set role = excluded.role;
  perform _log(p_company, 'invited', jsonb_build_object('email', e, 'role', p_role));
  return members_list(p_company);
end $$;

create or replace function invite_remove(p_company uuid, p_email text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'owner');
  delete from company_invites where company_id = p_company and email = lower(trim(p_email));
  perform _log(p_company, 'invite removed', jsonb_build_object('email', lower(trim(p_email))));
  return members_list(p_company);
end $$;

-- Owners change a person's role or remove them. The last owner can't be changed or removed.
create or replace function member_set(p_company uuid, p_user uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare old text; owners int;
begin
  perform _need(p_company, 'owner');
  select role into old from company_members where company_id = p_company and user_id = p_user;
  if old is null then raise exception 'not in this company'; end if;
  if p_role is not null and p_role not in ('owner','manager','staff') then raise exception 'pick a role'; end if;
  select count(*) into owners from company_members where company_id = p_company and role = 'owner';
  if old = 'owner' and owners <= 1 and coalesce(p_role,'') <> 'owner' then raise exception 'a company needs at least one owner'; end if;
  if p_role is null then delete from company_members where company_id = p_company and user_id = p_user;
  else update company_members set role = p_role where company_id = p_company and user_id = p_user; end if;
  perform _log(p_company, case when p_role is null then 'person removed' else 'role changed' end,
    jsonb_build_object('user', p_user, 'before', old, 'after', p_role));
  return members_list(p_company);
end $$;

-- Anyone in the company sets their own name (shown in the change history).
create or replace function my_name_set(p_company uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  update company_members set name = left(trim(coalesce(p_name,'')), 80) where company_id = p_company and user_id = auth.uid();
end $$;

create or replace function change_log_list(p_company uuid, p_limit int default 50) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'manager');
  return coalesce((select jsonb_agg(jsonb_build_object('at', at, 'by', by_name, 'what', what, 'detail', detail) order by at desc, id desc)
    from (select * from change_log where company_id = p_company order by at desc, id desc limit least(greatest(coalesce(p_limit,50),1),200)) l),
    '[]'::jsonb);
end $$;


-- ===== Phase 1: price levels, items, customers, licenses, notes (2026-11-26) =====

alter table companies add column if not exists settings jsonb not null default '{}'::jsonb;

-- Each company names its own price levels (private codes like "L1" or "Route 2", never shown to customers).
create table if not exists price_levels (
  company_id uuid not null references companies(id) on delete cascade,
  n int not null check (n between 1 and 6),
  name text not null check (length(trim(name)) between 1 and 20),
  primary key (company_id, n)
);

create table if not exists items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 160),
  item_no text not null default '',
  category text not null default 'other' check (category in ('cigarettes','cigars','otp','snuff','vapor','pouches','hemp','beer','other')),
  nacs text not null default '',
  vendor text not null default '',
  unit text not null default 'each',        -- stock is counted in this (the smallest size): pack, can, each…
  ml numeric(10,2),                          -- vapor liquid per unit (for per-ml taxes)
  oz numeric(10,3),                          -- weight per unit (for per-ounce taxes)
  age int not null default 0 check (age in (0,18,21)),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists items_company on items(company_id, name);

-- The sizes an item is sold in. n = how many units (the item's `unit`) are in this size.
create table if not exists item_sizes (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items(id) on delete cascade,
  company_id uuid not null references companies(id) on delete cascade,
  pos int not null default 0,
  name text not null check (length(trim(name)) between 1 and 40),
  n int not null check (n >= 1),
  upc text not null default '' check (upc ~ '^[0-9]*$'),
  cost numeric(12,4),
  prices jsonb not null default '{}'::jsonb      -- {"1": 34.20, "2": 33.90}  (price level n → price)
);
create index if not exists item_sizes_item on item_sizes(item_id, pos);
create unique index if not exists item_sizes_upc on item_sizes(company_id, upc) where upc <> '';

create table if not exists customers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 160),
  store_no text not null default '',
  phone text not null default '',
  email text not null default '',
  addr text not null default '',
  city text not null default '',
  state text not null default '',
  zip text not null default '',
  contacts jsonb not null default '[]'::jsonb,   -- [{name, role, phone}]
  level int not null default 1,
  terms text not null default '' check (terms in ('','cod','advance','net7','net10','net14','net30')),
  credit_limit numeric(12,2),
  tobacco boolean not null default true,          -- buys tobacco (then a tobacco license is needed)
  delivery text not null default '',
  route text not null default '',
  rep text not null default '',
  ship_to text not null default '',
  since date,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists customers_company on customers(company_id, name);

create table if not exists customer_licenses (
  customer_id uuid not null references customers(id) on delete cascade,
  company_id uuid not null references companies(id) on delete cascade,
  kind text not null check (kind in ('resale','location','tobacco','vapor','hemp','beer')),
  number text not null default '',
  expires date,
  copy boolean not null default false,             -- a copy is on file
  updated_at timestamptz not null default now(),
  primary key (customer_id, kind)
);

create table if not exists customer_notes (
  id bigint generated always as identity primary key,
  customer_id uuid not null references customers(id) on delete cascade,
  company_id uuid not null references companies(id) on delete cascade,
  text text not null check (length(trim(text)) between 1 and 2000),
  by_name text not null default '',
  at timestamptz not null default now()
);
create index if not exists customer_notes_cust on customer_notes(customer_id, at desc);

alter table price_levels enable row level security;
alter table items enable row level security;
alter table item_sizes enable row level security;
alter table customers enable row level security;
alter table customer_licenses enable row level security;
alter table customer_notes enable row level security;
revoke all on price_levels, items, item_sizes, customers, customer_licenses, customer_notes from anon, authenticated;

create or replace function _num(v jsonb) returns numeric language sql immutable as $$
  select case when v is null or jsonb_typeof(v) = 'null' or trim(v #>> '{}') = '' then null else (v #>> '{}')::numeric end $$;

create or replace function _levels_ensure(p_company uuid) returns void
language sql security definer set search_path = public as $$
  insert into price_levels(company_id, n, name) select p_company, n, 'L' || n from generate_series(1,3) n
  where not exists (select 1 from price_levels where company_id = p_company) $$;

create or replace function _levels_json(p_company uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('n', n, 'name', name,
    'customers', (select count(*) from customers c where c.company_id = p_company and c.level = l.n and c.active)) order by n), '[]'::jsonb)
  from price_levels l where company_id = p_company $$;

-- Company JSON now carries its settings and price levels.
create or replace function _company_json(p_company uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', c.id, 'name', c.name, 'phone', c.phone, 'email', c.email, 'addr', c.addr, 'city', c.city,
    'state', c.state, 'zip', c.zip, 'created_at', c.created_at, 'is_test', c.is_test,
    'role', _role_in(c.id),
    'home', (select state from company_states where company_id = c.id and is_home),
    'others', coalesce((select jsonb_agg(state order by state) from company_states where company_id = c.id and not is_home), '[]'::jsonb),
    'settings', jsonb_build_object('lic_mode', 'warn', 'lic_need', '{}'::jsonb, 'remind_days', 30, 'default_level', 1) || (c.settings - 'tobacco_stop'),
    'levels', _levels_json(c.id))
  from companies c where c.id = p_company $$;

-- Owners and managers: the price levels. list = [{n?, name}]. A level with customers on it can't be taken away.
create or replace function levels_set(p_company uuid, p_list jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x jsonb; i int := 0; keep int[] := '{}'; used int; before jsonb; nm text; nn int; free int;
begin
  perform _need(p_company, 'manager');
  perform _levels_ensure(p_company);
  if jsonb_array_length(coalesce(p_list,'[]'::jsonb)) = 0 then raise exception 'keep at least one price level'; end if;
  if jsonb_array_length(p_list) > 6 then raise exception 'up to 6 price levels'; end if;
  if (select count(distinct lower(trim(e->>'name'))) from jsonb_array_elements(p_list) e) <> jsonb_array_length(p_list) then
    raise exception 'two price levels have the same name'; end if;
  before := _levels_json(p_company);
  for x in select * from jsonb_array_elements(p_list) loop
    if (x->>'n') is not null then keep := keep || (x->>'n')::int; end if;
  end loop;
  select count(*) into used from customers where company_id = p_company and active and not (level = any(keep));
  if used > 0 then raise exception '% customers are on a price level you took away. Move them to another level first', used; end if;
  delete from price_levels where company_id = p_company and not (n = any(keep));
  for x in select * from jsonb_array_elements(p_list) loop
    nm := trim(coalesce(x->>'name',''));
    if length(nm) = 0 then raise exception 'every price level needs a name'; end if;
    if length(nm) > 20 then raise exception 'keep level names short (20 letters or less)'; end if;
    nn := (x->>'n')::int;
    if nn is null then
      select min(g) into free from generate_series(1,6) g where not exists (select 1 from price_levels where company_id = p_company and n = g);
      insert into price_levels(company_id, n, name) values (p_company, free, nm);
    else
      update price_levels set name = nm where company_id = p_company and n = nn;
    end if;
  end loop;
  if not exists (select 1 from price_levels where company_id = p_company and n = coalesce((select (settings->>'default_level')::int from companies where id = p_company),1)) then
    update companies set settings = settings || jsonb_build_object('default_level', (select min(n) from price_levels where company_id = p_company)) where id = p_company;
  end if;
  perform _log(p_company, 'price levels changed', jsonb_build_object('before', before, 'after', _levels_json(p_company)));
  return _company_json(p_company);
end $$;

-- Owners and managers: lic_mode ('warn' | 'ask': selling is never stopped), lic_need ({state: [licenses]} for the
-- company's own states), remind_days (0–120), default_level. The old tobacco_stop setting is gone (2026-11-26).
update companies set settings = settings - 'tobacco_stop' where settings ? 'tobacco_stop';
create or replace function company_settings_set(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s jsonb := '{}'::jsonb; before jsonb; st text; ks jsonb;
begin
  perform _need(p_company, 'manager');
  select settings into before from companies where id = p_company;
  if p ? 'lic_mode' then
    if p->>'lic_mode' not in ('warn','ask') then raise exception 'pick only warn or ask for a manager''s OK'; end if;
    s := s || jsonb_build_object('lic_mode', p->>'lic_mode'); end if;
  if p ? 'lic_need' then
    if jsonb_typeof(p->'lic_need') <> 'object' then raise exception 'pick licenses for each state'; end if;
    for st, ks in select * from jsonb_each(p->'lic_need') loop
      if not exists (select 1 from company_states where company_id = p_company and state = st) then raise exception 'you don''t sell in %', st; end if;
      if jsonb_typeof(ks) <> 'array' or exists (select 1 from jsonb_array_elements_text(ks) k where k not in ('resale','location','tobacco','vapor','hemp','beer'))
        then raise exception 'pick licenses from the list'; end if;
    end loop;
    s := s || jsonb_build_object('lic_need', p->'lic_need'); end if;
  if p ? 'remind_days' then
    if (p->>'remind_days')::int not between 0 and 120 then raise exception 'reminders can be 0 to 120 days ahead'; end if;
    s := s || jsonb_build_object('remind_days', (p->>'remind_days')::int); end if;
  if p ? 'default_level' then
    if not exists (select 1 from price_levels where company_id = p_company and n = (p->>'default_level')::int) then raise exception 'pick a price level'; end if;
    s := s || jsonb_build_object('default_level', (p->>'default_level')::int); end if;
  update companies set settings = settings || s where id = p_company;
  perform _log(p_company, 'settings changed', jsonb_build_object('before', before, 'after', s));
  return _company_json(p_company);
end $$;

-- ----- items -----
create or replace function _item_json(p_id uuid, p_cost boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', i.id, 'name', i.name, 'item_no', i.item_no, 'category', i.category, 'nacs', i.nacs,
    'vendor', i.vendor, 'unit', i.unit, 'ml', i.ml, 'oz', i.oz, 'age', i.age, 'active', i.active, 'updated_at', i.updated_at,
    'cost_hidden', not p_cost,
    'sizes', coalesce((select jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'n', z.n, 'upc', z.upc,
      'cost', case when p_cost then z.cost end, 'prices', z.prices) order by z.pos, z.n) from item_sizes z where z.item_id = i.id), '[]'::jsonb))
  from items i where i.id = p_id $$;

-- Everyone in the company sees items; only owners and managers see costs.
create or replace function items_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := _need(p_company, 'staff'); c boolean := r in ('owner','manager');
begin
  return coalesce((select jsonb_agg(_item_json(id, c) order by lower(name)) from items where company_id = p_company), '[]'::jsonb);
end $$;

-- Owners and managers add or change an item. p = {id?, name, item_no, category, nacs, vendor, unit, ml, oz, age, active, sizes:[{id?, name, n, upc, cost, prices}]}
create or replace function item_put(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare iid uuid; z jsonb; v_pos int := 0; keep uuid[] := '{}'; u text; other text; zid uuid; before jsonb; isnew boolean;
begin
  perform _need(p_company, 'manager');
  if length(trim(coalesce(p->>'name',''))) = 0 then raise exception 'type the item name'; end if;
  if jsonb_array_length(coalesce(p->'sizes','[]'::jsonb)) = 0 then raise exception 'add at least one size'; end if;
  iid := nullif(p->>'id','')::uuid;
  isnew := iid is null;
  if not isnew then
    if not exists (select 1 from items where id = iid and company_id = p_company) then raise exception 'item not found'; end if;
    before := _item_json(iid, true);
    update items set name = trim(p->>'name'), item_no = trim(coalesce(p->>'item_no','')), category = coalesce(nullif(p->>'category',''),'other'),
      nacs = trim(coalesce(p->>'nacs','')), vendor = trim(coalesce(p->>'vendor','')), unit = coalesce(nullif(trim(p->>'unit'),''),'each'),
      ml = _num(p->'ml'), oz = _num(p->'oz'), age = coalesce((p->>'age')::int, 0), active = coalesce((p->>'active')::boolean, true),
      updated_at = now() where id = iid;
  else
    insert into items(company_id, name, item_no, category, nacs, vendor, unit, ml, oz, age)
      values (p_company, trim(p->>'name'), trim(coalesce(p->>'item_no','')), coalesce(nullif(p->>'category',''),'other'), trim(coalesce(p->>'nacs','')),
        trim(coalesce(p->>'vendor','')), coalesce(nullif(trim(p->>'unit'),''),'each'), _num(p->'ml'), _num(p->'oz'), coalesce((p->>'age')::int, 0))
      returning id into iid;
  end if;
  for z in select * from jsonb_array_elements(p->'sizes') loop
    if nullif(z->>'id','') is not null then keep := keep || (z->>'id')::uuid; end if;
    u := regexp_replace(coalesce(z->>'upc',''), '\D', '', 'g');
    if length(trim(coalesce(z->>'name',''))) = 0 then raise exception 'every size needs a name, like Carton or Box'; end if;
    if coalesce((z->>'n')::int, 0) < 1 then raise exception 'how many in a %? Type a whole number, 1 or more', z->>'name'; end if;
    if u <> '' and length(u) not between 6 and 14 then raise exception 'the UPC on % should be 6 to 14 digits', z->>'name'; end if;
    if u <> '' then
      select i.name into other from item_sizes s join items i on i.id = s.item_id
        where s.company_id = p_company and s.upc = u and s.item_id <> iid limit 1;
      if other is not null then raise exception 'UPC % is already on %', u, other; end if;
    end if;
  end loop;
  if (select count(distinct regexp_replace(coalesce(q->>'upc',''), '\D', '', 'g')) from jsonb_array_elements(p->'sizes') q where regexp_replace(coalesce(q->>'upc',''), '\D', '', 'g') <> '')
     <> (select count(*) from jsonb_array_elements(p->'sizes') q where regexp_replace(coalesce(q->>'upc',''), '\D', '', 'g') <> '') then
    raise exception 'two sizes have the same UPC'; end if;
  delete from item_sizes where item_id = iid and not (id = any(keep));
  update item_sizes set upc = '' where item_id = iid;          -- UPCs go back on below, so two sizes can swap them in one save
  for z in select * from jsonb_array_elements(p->'sizes') loop
    v_pos := v_pos + 1;
    u := regexp_replace(coalesce(z->>'upc',''), '\D', '', 'g');
    zid := nullif(z->>'id','')::uuid;
    if zid is not null and exists (select 1 from item_sizes where id = zid and item_id = iid) then
      update item_sizes set pos = v_pos, name = trim(z->>'name'), n = (z->>'n')::int, cost = _num(z->'cost'),
        prices = coalesce((select jsonb_object_agg(k, _num(v)) from jsonb_each(coalesce(z->'prices','{}'::jsonb)) e(k,v) where _num(v) is not null), '{}'::jsonb)
        where id = zid;
    else
      insert into item_sizes(item_id, company_id, pos, name, n, upc, cost, prices)
        values (iid, p_company, v_pos, trim(z->>'name'), (z->>'n')::int, '', _num(z->'cost'),
          coalesce((select jsonb_object_agg(k, _num(v)) from jsonb_each(coalesce(z->'prices','{}'::jsonb)) e(k,v) where _num(v) is not null), '{}'::jsonb))
        returning id into zid;
    end if;
    update item_sizes set upc = u where id = zid;
  end loop;
  perform _log(p_company, case when isnew then 'item added' else 'item changed' end,
    jsonb_build_object('item', iid, 'name', trim(p->>'name'), 'before', before));
  return _item_json(iid, true);
end $$;

-- ----- customers -----
create or replace function _cust_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(c) - 'company_id' || jsonb_build_object('owes', 0,
    'licenses', coalesce((select jsonb_agg(jsonb_build_object('kind', l.kind, 'number', l.number, 'expires', l.expires, 'copy', l.copy) order by l.kind)
      from customer_licenses l where l.customer_id = c.id), '[]'::jsonb))
  from customers c where c.id = p_id $$;

create or replace function customers_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  return coalesce((select jsonb_agg(_cust_json(id) order by lower(name)) from customers where company_id = p_company), '[]'::jsonb);
end $$;

-- One customer with notes and their change history.
create or replace function customer_get(p_company uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  if not exists (select 1 from customers where id = p_id and company_id = p_company) then raise exception 'customer not found'; end if;
  return _cust_json(p_id) || jsonb_build_object(
    'notes', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'text', text, 'by', by_name, 'at', at) order by at desc)
      from customer_notes where customer_id = p_id), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('at', at, 'by', by_name, 'what', what, 'detail', detail) order by at desc, id desc)
      from (select * from change_log where company_id = p_company and detail->>'customer' = p_id::text order by at desc, id desc limit 100) h), '[]'::jsonb));
end $$;

-- Owners and managers add or change a customer. Only the keys sent change.
create or replace function customer_put(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cid uuid := nullif(p->>'id','')::uuid; before jsonb; e text; lv int; isnew boolean := cid is null;
begin
  perform _need(p_company, 'manager');
  perform _levels_ensure(p_company);
  if (isnew or p ? 'name') and length(trim(coalesce(p->>'name',''))) = 0 then raise exception 'type the customer''s name'; end if;
  e := lower(trim(coalesce(p->>'email','')));
  if e <> '' and e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'the email doesn''t look right'; end if;
  if p ? 'level' then lv := (p->>'level')::int;
    if not exists (select 1 from price_levels where company_id = p_company and n = lv) then raise exception 'pick a price level'; end if; end if;
  if _num(p->'credit_limit') < 0 then raise exception 'the credit limit can''t be below zero'; end if;
  if isnew then
    insert into customers(company_id, name, level) values (p_company, trim(p->>'name'),
      coalesce(lv, (select (settings->>'default_level')::int from companies where id = p_company), (select min(n) from price_levels where company_id = p_company)))
      returning id into cid;
  else
    if not exists (select 1 from customers where id = cid and company_id = p_company) then raise exception 'customer not found'; end if;
    before := _cust_json(cid) - 'licenses';
  end if;
  update customers set
    name = case when p ? 'name' then trim(p->>'name') else name end,
    store_no = case when p ? 'store_no' then trim(coalesce(p->>'store_no','')) else store_no end,
    phone = case when p ? 'phone' then trim(coalesce(p->>'phone','')) else phone end,
    email = case when p ? 'email' then e else email end,
    addr = case when p ? 'addr' then trim(coalesce(p->>'addr','')) else addr end,
    city = case when p ? 'city' then trim(coalesce(p->>'city','')) else city end,
    state = case when p ? 'state' then coalesce(_clean_state(p->>'state'),'') else state end,
    zip = case when p ? 'zip' then trim(coalesce(p->>'zip','')) else zip end,
    contacts = case when p ? 'contacts' then coalesce((select jsonb_agg(jsonb_build_object('name', trim(coalesce(x->>'name','')), 'role', trim(coalesce(x->>'role','')), 'phone', trim(coalesce(x->>'phone',''))))
      from jsonb_array_elements(p->'contacts') x where trim(coalesce(x->>'name','') || coalesce(x->>'phone','')) <> ''), '[]'::jsonb) else contacts end,
    level = coalesce(lv, level),
    terms = case when p ? 'terms' then p->>'terms' else terms end,
    credit_limit = case when p ? 'credit_limit' then _num(p->'credit_limit') else credit_limit end,
    tobacco = case when p ? 'tobacco' then (p->>'tobacco')::boolean else tobacco end,
    delivery = case when p ? 'delivery' then trim(coalesce(p->>'delivery','')) else delivery end,
    route = case when p ? 'route' then trim(coalesce(p->>'route','')) else route end,
    rep = case when p ? 'rep' then trim(coalesce(p->>'rep','')) else rep end,
    ship_to = case when p ? 'ship_to' then trim(coalesce(p->>'ship_to','')) else ship_to end,
    since = case when p ? 'since' then nullif(p->>'since','')::date else since end,
    active = case when p ? 'active' then (p->>'active')::boolean else active end,
    updated_at = now()
  where id = cid;
  perform _opening_put(p_company, cid, p);
  perform _log(p_company, case when isnew then 'customer added' else 'customer changed' end,
    jsonb_build_object('customer', cid, 'name', (select name from customers where id = cid), 'before', before));
  return customer_get(p_company, cid);
end $$;

-- Owners and managers set a license. An empty number removes it.
create or replace function license_put(p_company uuid, p_customer uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k text := p->>'kind'; before jsonb;
begin
  perform _need(p_company, 'manager');
  if not exists (select 1 from customers where id = p_customer and company_id = p_company) then raise exception 'customer not found'; end if;
  if k not in ('resale','location','tobacco','vapor','hemp','beer') then raise exception 'pick a license'; end if;
  select to_jsonb(l) - 'customer_id' - 'company_id' into before from customer_licenses l where customer_id = p_customer and kind = k;
  if length(trim(coalesce(p->>'number',''))) = 0 then
    delete from customer_licenses where customer_id = p_customer and kind = k;
  else
    insert into customer_licenses(customer_id, company_id, kind, number, expires, copy)
      values (p_customer, p_company, k, trim(p->>'number'), nullif(p->>'expires','')::date, coalesce((p->>'copy')::boolean, false))
      on conflict (customer_id, kind) do update set number = excluded.number, expires = excluded.expires, copy = excluded.copy, updated_at = now();
  end if;
  perform _log(p_company, 'license changed', jsonb_build_object('customer', p_customer, 'kind', k, 'before', before,
    'after', (select to_jsonb(l) - 'customer_id' - 'company_id' from customer_licenses l where customer_id = p_customer and kind = k)));
  return customer_get(p_company, p_customer);
end $$;

-- Anyone in the company adds a note.
create or replace function note_add(p_company uuid, p_customer uuid, p_text text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  if not exists (select 1 from customers where id = p_customer and company_id = p_company) then raise exception 'customer not found'; end if;
  if length(trim(coalesce(p_text,''))) = 0 then raise exception 'type a note'; end if;
  insert into customer_notes(customer_id, company_id, text, by_name)
    values (p_customer, p_company, left(trim(p_text), 2000),
      coalesce((select nullif(name,'') from company_members where company_id = p_company and user_id = auth.uid()), _my_email()));
  return customer_get(p_company, p_customer);
end $$;

-- Only signed-in people may call the app's functions; the helpers stay private.
revoke execute on function _role_in(uuid), _need(uuid,text), _log(uuid,text,jsonb), _company_json(uuid) from public, anon, authenticated;
revoke execute on function my_companies(), create_company(jsonb), company_put(uuid,jsonb), company_states_set(uuid,text,jsonb),
  members_list(uuid), invite_put(uuid,text,text), invite_remove(uuid,text), member_set(uuid,uuid,text),
  my_name_set(uuid,text), change_log_list(uuid,int) from public, anon;
grant execute on function my_companies(), create_company(jsonb), company_put(uuid,jsonb), company_states_set(uuid,text,jsonb),
  members_list(uuid), invite_put(uuid,text,text), invite_remove(uuid,text), member_set(uuid,uuid,text),
  my_name_set(uuid,text), change_log_list(uuid,int) to authenticated;

revoke execute on function _num(jsonb), _levels_ensure(uuid), _levels_json(uuid), _item_json(uuid,boolean), _cust_json(uuid) from public, anon, authenticated;
revoke execute on function levels_set(uuid,jsonb), company_settings_set(uuid,jsonb), items_list(uuid), item_put(uuid,jsonb),
  customers_list(uuid), customer_get(uuid,uuid), customer_put(uuid,jsonb), license_put(uuid,uuid,jsonb), note_add(uuid,uuid,text) from public, anon;
grant execute on function levels_set(uuid,jsonb), company_settings_set(uuid,jsonb), items_list(uuid), item_put(uuid,jsonb),
  customers_list(uuid), customer_get(uuid,uuid), customer_put(uuid,jsonb), license_put(uuid,uuid,jsonb), note_add(uuid,uuid,text) to authenticated;

-- ===== Phase 1, part 2: bring in from your old system (2026-11-26) =====
-- A customer's balance from the old system is kept as a starting balance (owes = starting balance + invoices − payments later).
alter table customers add column if not exists opening numeric(12,2) not null default 0;
alter table customers add column if not exists opening_as_of date;

create table if not exists imports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  kind text not null check (kind in ('items','customers')),
  file text not null default '',
  added int not null default 0,
  skipped int not null default 0,
  balance numeric(14,2),            -- customers: total starting balances brought in
  old_total numeric(14,2),          -- what the wholesaler said the old system shows
  by_name text not null default '',
  at timestamptz not null default now(),
  undone_at timestamptz
);
create index if not exists imports_company on imports(company_id, at desc);
alter table items add column if not exists import_id uuid references imports(id) on delete set null;
alter table customers add column if not exists import_id uuid references imports(id) on delete set null;
alter table imports enable row level security;
revoke all on imports from anon, authenticated;

create or replace function _cust_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(c) - 'company_id' - 'import_id' || jsonb_build_object('owes', c.opening,
    'licenses', coalesce((select jsonb_agg(jsonb_build_object('kind', l.kind, 'number', l.number, 'expires', l.expires, 'copy', l.copy) order by l.kind)
      from customer_licenses l where l.customer_id = c.id), '[]'::jsonb))
  from customers c where c.id = p_id $$;

-- Owners and managers start an import. p = {kind, file, old_total}
create or replace function import_start(p_company uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare iid uuid;
begin
  perform _need(p_company, 'manager');
  if coalesce(p->>'kind','') not in ('items','customers') then raise exception 'pick items or customers'; end if;
  insert into imports(company_id, kind, file, old_total, by_name)
    values (p_company, p->>'kind', left(coalesce(p->>'file',''), 200), _num(p->'old_total'),
      coalesce((select nullif(name,'') from company_members where company_id = p_company and user_id = auth.uid()), _my_email()))
    returning id into iid;
  return iid;
end $$;

-- Items in batches. Each row = one item with its sizes. A UPC already in the company is left alone (counted as skipped).
create or replace function import_items(p_company uuid, p_import uuid, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; z jsonb; iid uuid; u text; v_added int := 0; v_skipped int := 0; pos int;
begin
  perform _need(p_company, 'manager');
  if not exists (select 1 from imports where id = p_import and company_id = p_company and kind = 'items' and undone_at is null) then raise exception 'import not found'; end if;
  if jsonb_array_length(coalesce(p_rows,'[]'::jsonb)) > 1000 then raise exception 'send at most 1000 rows at a time'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    if length(trim(coalesce(r->>'name',''))) = 0 or jsonb_array_length(coalesce(r->'sizes','[]'::jsonb)) = 0 then v_skipped := v_skipped + 1; continue; end if;
    if exists (select 1 from jsonb_array_elements(r->'sizes') s join item_sizes x on x.company_id = p_company
        and x.upc = regexp_replace(coalesce(s->>'upc',''), '\D', '', 'g') where regexp_replace(coalesce(s->>'upc',''), '\D', '', 'g') <> '') then
      v_skipped := v_skipped + 1; continue; end if;
    insert into items(company_id, name, item_no, category, nacs, vendor, unit, age, import_id)
      values (p_company, left(trim(r->>'name'),160), left(trim(coalesce(r->>'item_no','')),60),
        case when r->>'category' in ('cigarettes','cigars','otp','snuff','vapor','pouches','hemp','beer','other') then r->>'category' else 'other' end,
        left(trim(coalesce(r->>'nacs','')),20), left(trim(coalesce(r->>'vendor','')),80), coalesce(nullif(trim(r->>'unit'),''),'each'),
        case when (r->>'age') in ('0','18','21') then (r->>'age')::int else 0 end, p_import)
      returning id into iid;
    pos := 0;
    for z in select * from jsonb_array_elements(r->'sizes') loop
      pos := pos + 1;
      u := regexp_replace(coalesce(z->>'upc',''), '\D', '', 'g');
      if length(u) not between 6 and 14 then u := ''; end if;
      insert into item_sizes(item_id, company_id, pos, name, n, upc, cost, prices)
        values (iid, p_company, pos, left(coalesce(nullif(trim(z->>'name'),''),'Each'),40), greatest(coalesce((z->>'n')::int,1),1), u, _num(z->'cost'),
          coalesce((select jsonb_object_agg(k, _num(v)) from jsonb_each(coalesce(z->'prices','{}'::jsonb)) e(k,v) where _num(v) is not null and _num(v) >= 0), '{}'::jsonb));
    end loop;
    v_added := v_added + 1;
  end loop;
  update imports set added = added + v_added, skipped = skipped + v_skipped where id = p_import;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped);
end $$;

-- Customers in batches. Same name + store # already here = left alone. Balances become starting balances.
create or replace function import_customers(p_company uuid, p_import uuid, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; l jsonb; cid uuid; v_added int := 0; v_skipped int := 0; bal numeric := 0; lv int; deflv int;
begin
  perform _need(p_company, 'manager');
  perform _levels_ensure(p_company);
  if not exists (select 1 from imports where id = p_import and company_id = p_company and kind = 'customers' and undone_at is null) then raise exception 'import not found'; end if;
  if jsonb_array_length(coalesce(p_rows,'[]'::jsonb)) > 1000 then raise exception 'send at most 1000 rows at a time'; end if;
  deflv := coalesce((select (settings->>'default_level')::int from companies where id = p_company), (select min(n) from price_levels where company_id = p_company));
  for r in select * from jsonb_array_elements(p_rows) loop
    if length(trim(coalesce(r->>'name',''))) = 0 or exists (select 1 from customers where company_id = p_company
        and lower(regexp_replace(trim(name), '\s+', ' ', 'g')) = lower(regexp_replace(trim(r->>'name'), '\s+', ' ', 'g'))
        and lower(store_no) = lower(trim(coalesce(r->>'store_no','')))) then
      v_skipped := v_skipped + 1; continue; end if;
    lv := (r->>'level')::int;
    if lv is null or not exists (select 1 from price_levels where company_id = p_company and n = lv) then lv := deflv; end if;
    insert into customers(company_id, name, store_no, phone, email, addr, city, state, zip, contacts, level, terms, credit_limit, opening, opening_as_of, import_id)
      values (p_company, left(trim(r->>'name'),160), left(trim(coalesce(r->>'store_no','')),40), left(trim(coalesce(r->>'phone','')),40),
        case when lower(trim(coalesce(r->>'email',''))) ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then lower(trim(r->>'email')) else '' end,
        left(trim(coalesce(r->>'addr','')),160), left(trim(coalesce(r->>'city','')),80), coalesce(_clean_state(r->>'state'),''), left(trim(coalesce(r->>'zip','')),12),
        coalesce((select jsonb_agg(jsonb_build_object('name', left(trim(coalesce(x->>'name','')),80), 'role', left(trim(coalesce(x->>'role','')),40), 'phone', left(trim(coalesce(x->>'phone','')),40)))
          from jsonb_array_elements(coalesce(r->'contacts','[]'::jsonb)) x where trim(coalesce(x->>'name','')) <> ''), '[]'::jsonb),
        lv, case when r->>'terms' in ('cod','advance','net7','net10','net14','net30') then r->>'terms' else '' end,
        case when _num(r->'credit_limit') >= 0 then _num(r->'credit_limit') end, coalesce(_num(r->'opening'),0), current_date, p_import)
      returning id into cid;
    for l in select * from jsonb_array_elements(coalesce(r->'licenses','[]'::jsonb)) loop
      if l->>'kind' in ('resale','location','tobacco','vapor','hemp','beer') and length(trim(coalesce(l->>'number',''))) > 0 then
        insert into customer_licenses(customer_id, company_id, kind, number, expires)
          values (cid, p_company, l->>'kind', left(trim(l->>'number'),60), nullif(l->>'expires','')::date) on conflict do nothing;
      end if;
    end loop;
    bal := bal + coalesce(_num(r->'opening'),0);
    v_added := v_added + 1;
  end loop;
  update imports set added = added + v_added, skipped = skipped + v_skipped, balance = coalesce(balance,0) + bal where id = p_import;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped, 'balance', bal);
end $$;

create or replace function import_finish(p_company uuid, p_import uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x imports;
begin
  perform _need(p_company, 'manager');
  select * into x from imports where id = p_import and company_id = p_company;
  if x.id is null then raise exception 'import not found'; end if;
  perform _log(p_company, 'brought in ' || x.kind, jsonb_build_object('import', x.id, 'file', x.file, 'added', x.added, 'skipped', x.skipped, 'balance', x.balance, 'old_total', x.old_total));
  return to_jsonb(x) - 'company_id';
end $$;

create or replace function imports_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'manager');
  return coalesce((select jsonb_agg(to_jsonb(x) - 'company_id' order by at desc) from (select * from imports where company_id = p_company order by at desc limit 50) x), '[]'::jsonb);
end $$;

-- Owners and managers take back an import: everything it added goes away.
-- (Once invoices exist, a customer or item that has been used on one will stay: Phase 2 adds that check.)
create or replace function import_undo(p_company uuid, p_import uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x imports; n int;
begin
  perform _need(p_company, 'manager');
  select * into x from imports where id = p_import and company_id = p_company;
  if x.id is null then raise exception 'import not found'; end if;
  if x.undone_at is not null then raise exception 'this import was already taken back'; end if;
  if x.kind = 'items' then delete from items where company_id = p_company and import_id = p_import; get diagnostics n = row_count;
  else delete from customers where company_id = p_company and import_id = p_import; get diagnostics n = row_count; end if;
  update imports set undone_at = now() where id = p_import;
  perform _log(p_company, 'import taken back', jsonb_build_object('import', p_import, 'kind', x.kind, 'file', x.file, 'removed', n));
  return jsonb_build_object('removed', n);
end $$;

-- Starting balance can be typed by owners (customer_put takes 'opening').
create or replace function _opening_put(p_company uuid, p_cust uuid, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p ? 'opening' then
    if _role_in(p_company) <> 'owner' then raise exception 'only an owner can change a starting balance'; end if;
    update customers set opening = coalesce(_num(p->'opening'),0), opening_as_of = coalesce(opening_as_of, current_date) where id = p_cust;
  end if;
end $$;

revoke execute on function _opening_put(uuid,uuid,jsonb) from public, anon, authenticated;
revoke execute on function import_start(uuid,jsonb), import_items(uuid,uuid,jsonb), import_customers(uuid,uuid,jsonb), import_finish(uuid,uuid),
  imports_list(uuid), import_undo(uuid,uuid) from public, anon;
grant execute on function import_start(uuid,jsonb), import_items(uuid,uuid,jsonb), import_customers(uuid,uuid,jsonb), import_finish(uuid,uuid),
  imports_list(uuid), import_undo(uuid,uuid) to authenticated;

-- =====================================================================
-- Phase 1, part 3: license copies (2026-11-26)
-- A photo or PDF of each license. Files live in the private storage bucket `licenses`
-- under <company>/<customer>/<file>. A copy is never deleted, only hidden (removed_at),
-- so what was on file and when can always be shown. The number and end date at the time are kept on the copy.
-- =====================================================================
create table if not exists license_copies (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  kind text not null check (kind in ('resale','location','tobacco','vapor','hemp','beer')),
  path text not null unique,
  name text not null default '',
  type text not null default '',
  size int,
  number text not null default '',
  expires date,
  by_name text not null default '',
  at timestamptz not null default now(),
  removed_at timestamptz
);
create index if not exists license_copies_cust on license_copies(customer_id, kind, at desc);
alter table license_copies enable row level security;
revoke all on license_copies from anon, authenticated;

-- For the storage rules: may the signed-in person use files under this company? (min = staff to look, manager to add)
create or replace function copy_path_ok(p_name text, p_min text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare cid uuid; r text;
begin
  begin cid := split_part(p_name, '/', 1)::uuid; exception when others then return false; end;
  select role into r from company_members where company_id = cid and user_id = auth.uid();
  if r is null then return false; end if;
  return case p_min when 'staff' then true when 'manager' then r in ('owner','manager') else r = 'owner' end;
end $$;
revoke execute on function copy_path_ok(text,text) from public, anon;
grant execute on function copy_path_ok(text,text) to authenticated;

-- The bucket and its rules (only on Supabase; the test database has no storage).
do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
      values ('licenses', 'licenses', false, 10485760, array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
      on conflict (id) do update set public = false, file_size_limit = 10485760,
        allowed_mime_types = array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'];
    execute 'drop policy if exists "license copies add" on storage.objects';
    execute 'drop policy if exists "license copies look" on storage.objects';
    execute $p$create policy "license copies add" on storage.objects for insert to authenticated
      with check (bucket_id = 'licenses' and public.copy_path_ok(name, 'manager'))$p$;
    execute $p$create policy "license copies look" on storage.objects for select to authenticated
      using (bucket_id = 'licenses' and public.copy_path_ok(name, 'staff'))$p$;
  end if;
end $$;

create or replace function _copy_flag(p_customer uuid, p_kind text) returns void
language sql security definer set search_path = public as $$
  update customer_licenses set copy = exists (select 1 from license_copies where customer_id = p_customer and kind = p_kind and removed_at is null)
  where customer_id = p_customer and kind = p_kind $$;
revoke execute on function _copy_flag(uuid,text) from public, anon, authenticated;

create or replace function customer_get(p_company uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  if not exists (select 1 from customers where id = p_id and company_id = p_company) then raise exception 'customer not found'; end if;
  return _cust_json(p_id) || jsonb_build_object(
    'notes', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'text', text, 'by', by_name, 'at', at) order by at desc)
      from customer_notes where customer_id = p_id), '[]'::jsonb),
    'copies', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'path', path, 'name', name, 'type', type, 'number', number,
        'expires', expires, 'by', by_name, 'at', at) order by at desc)
      from license_copies where customer_id = p_id and removed_at is null), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('at', at, 'by', by_name, 'what', what, 'detail', detail) order by at desc, id desc)
      from (select * from change_log where company_id = p_company and detail->>'customer' = p_id::text order by at desc, id desc limit 100) h), '[]'::jsonb));
end $$;

-- The app uploads the file first, then tells the database about it.
create or replace function copy_add(p_company uuid, p_customer uuid, p_kind text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare pth text := coalesce(p->>'path',''); l customer_licenses;
begin
  perform _need(p_company, 'manager');
  if not exists (select 1 from customers where id = p_customer and company_id = p_company) then raise exception 'customer not found'; end if;
  if p_kind not in ('resale','location','tobacco','vapor','hemp','beer') then raise exception 'pick a license'; end if;
  if pth not like p_company::text || '/' || p_customer::text || '/%' or pth like '%..%' then raise exception 'that file isn''t in the right place'; end if;
  if coalesce(p->>'type','') !~ '^(image/|application/pdf$)' then raise exception 'pick a photo or a PDF'; end if;
  select * into l from customer_licenses where customer_id = p_customer and kind = p_kind;
  insert into license_copies(company_id, customer_id, kind, path, name, type, size, number, expires, by_name)
    values (p_company, p_customer, p_kind, pth, left(coalesce(p->>'name',''),120), p->>'type', nullif(p->>'size','')::int,
      coalesce(l.number,''), l.expires,
      coalesce((select nullif(name,'') from company_members where company_id = p_company and user_id = auth.uid()), _my_email()));
  perform _copy_flag(p_customer, p_kind);
  perform _log(p_company, 'license copy added', jsonb_build_object('customer', p_customer, 'kind', p_kind, 'name', left(coalesce(p->>'name',''),120)));
  return customer_get(p_company, p_customer);
end $$;

create or replace function copy_remove(p_company uuid, p_customer uuid, p_copy uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x license_copies;
begin
  perform _need(p_company, 'manager');
  select * into x from license_copies where id = p_copy and customer_id = p_customer and company_id = p_company and removed_at is null;
  if x.id is null then raise exception 'copy not found'; end if;
  update license_copies set removed_at = now() where id = p_copy;
  perform _copy_flag(p_customer, x.kind);
  perform _log(p_company, 'license copy removed', jsonb_build_object('customer', p_customer, 'kind', x.kind, 'name', x.name));
  return customer_get(p_company, p_customer);
end $$;

-- A renewed license: the current copy keeps the number and end date it was added with; the app shows the license's own.
revoke execute on function copy_add(uuid,uuid,text,jsonb), copy_remove(uuid,uuid,uuid) from public, anon;
grant execute on function copy_add(uuid,uuid,text,jsonb), copy_remove(uuid,uuid,uuid), customer_get(uuid,uuid) to authenticated;

-- =====================================================================
-- Item photos (2026-11-26). One photo per item (every size shares it), in the PUBLIC storage bucket `item-photos`
-- under <company>/<item>-<time>.jpg: product photos aren't private, and invoices and the store ordering app show them.
-- Photos are made small (≤ 800 px JPEG) on the device before they go up. Owners and managers add or remove them.
-- =====================================================================
alter table items add column if not exists photo text not null default '';

create or replace function _item_json(p_id uuid, p_cost boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', i.id, 'name', i.name, 'item_no', i.item_no, 'category', i.category, 'nacs', i.nacs,
    'vendor', i.vendor, 'unit', i.unit, 'ml', i.ml, 'oz', i.oz, 'age', i.age, 'active', i.active, 'updated_at', i.updated_at,
    'cost_hidden', not p_cost, 'photo', i.photo,
    'sizes', coalesce((select jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'n', z.n, 'upc', z.upc,
      'cost', case when p_cost then z.cost end, 'prices', z.prices) order by z.pos, z.n) from item_sizes z where z.item_id = i.id), '[]'::jsonb))
  from items i where i.id = p_id $$;

-- Owners and managers set (path) or take off ('') an item's photo. The file must be under <company>/<item>-.
create or replace function item_photo_set(p_company uuid, p_item uuid, p_path text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n text; old text;
begin
  perform _need(p_company, 'manager');
  select name, photo into n, old from items where id = p_item and company_id = p_company;
  if n is null then raise exception 'item not found'; end if;
  p_path := coalesce(p_path, '');
  if p_path <> '' and (p_path not like p_company::text || '/' || p_item::text || '-%' or p_path !~* '\.(jpg|jpeg|png|webp)$') then
    raise exception 'that photo can''t be used'; end if;
  update items set photo = p_path, updated_at = now() where id = p_item;
  perform _log(p_company, case when p_path = '' then 'item photo removed' else 'item photo added' end,
    jsonb_build_object('item', p_item, 'name', n, 'before', old, 'after', p_path));
  return _item_json(p_item, true);
end $$;
revoke execute on function item_photo_set(uuid,uuid,text) from public, anon;
grant execute on function item_photo_set(uuid,uuid,text) to authenticated;

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
      values ('item-photos', 'item-photos', true, 5242880, array['image/jpeg','image/png','image/webp'])
      on conflict (id) do update set public = true, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg','image/png','image/webp'];
    execute 'drop policy if exists "item photos add" on storage.objects';
    execute $p$create policy "item photos add" on storage.objects for insert to authenticated
      with check (bucket_id = 'item-photos' and public.copy_path_ok(name, 'manager'))$p$;
  end if;
end $$;


-- =====================================================================
-- Quantity breaks (2026-11-26). Per size: [{min, off}] = buys at least `min` of this size → `off` dollars off each, at every
-- price level. Items with the same break_group count together (5 cartons of any Seneca). Applied on invoices from Phase 2.
-- =====================================================================
alter table item_sizes add column if not exists breaks jsonb not null default '[]'::jsonb;
alter table items add column if not exists break_group text not null default '';

-- Checks and tidies one size's breaks: whole numbers 2 or more, an amount off above 0, no quantity twice, sorted.
create or replace function _breaks_clean(p jsonb, p_size text) returns jsonb
language plpgsql immutable set search_path = public as $$
declare b jsonb; out jsonb := '[]'::jsonb; m int; o numeric; seen int[] := '{}'; last numeric := 0;
begin
  if p is null or jsonb_typeof(p) <> 'array' then return '[]'::jsonb; end if;
  if jsonb_array_length(p) > 10 then raise exception 'up to 10 breaks on a %', p_size; end if;
  for b in select value from jsonb_array_elements(p) order by (value->>'min')::numeric loop
    begin m := (b->>'min')::int; exception when others then m := null; end;
    if m is null or m < 2 or (b->>'min')::numeric <> m then raise exception 'a break on % needs a whole number of 2 or more', p_size; end if;
    o := _num(b->'off');
    if o is null or o <= 0 then raise exception 'a break on % needs an amount off', p_size; end if;
    if m = any(seen) then raise exception 'two breaks on % start at %', p_size, m; end if;
    if o < last then raise exception 'on %, buying more should take off at least as much', p_size; end if;
    seen := seen || m; last := o;
    out := out || jsonb_build_array(jsonb_build_object('min', m, 'off', round(o, 4)));
  end loop;
  return out;
end $$;

create or replace function _item_json(p_id uuid, p_cost boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', i.id, 'name', i.name, 'item_no', i.item_no, 'category', i.category, 'nacs', i.nacs,
    'vendor', i.vendor, 'unit', i.unit, 'ml', i.ml, 'oz', i.oz, 'age', i.age, 'active', i.active, 'updated_at', i.updated_at,
    'cost_hidden', not p_cost, 'photo', i.photo, 'break_group', i.break_group,
    'sizes', coalesce((select jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'n', z.n, 'upc', z.upc,
      'cost', case when p_cost then z.cost end, 'prices', z.prices, 'breaks', z.breaks) order by z.pos, z.n) from item_sizes z where z.item_id = i.id), '[]'::jsonb))
  from items i where i.id = p_id $$;

create or replace function item_put(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare iid uuid; z jsonb; v_pos int := 0; keep uuid[] := '{}'; u text; other text; zid uuid; before jsonb; isnew boolean;
begin
  perform _need(p_company, 'manager');
  if length(trim(coalesce(p->>'name',''))) = 0 then raise exception 'type the item name'; end if;
  if jsonb_array_length(coalesce(p->'sizes','[]'::jsonb)) = 0 then raise exception 'add at least one size'; end if;
  iid := nullif(p->>'id','')::uuid;
  isnew := iid is null;
  if not isnew then
    if not exists (select 1 from items where id = iid and company_id = p_company) then raise exception 'item not found'; end if;
    before := _item_json(iid, true);
    update items set name = trim(p->>'name'), item_no = trim(coalesce(p->>'item_no','')), category = coalesce(nullif(p->>'category',''),'other'),
      nacs = trim(coalesce(p->>'nacs','')), vendor = trim(coalesce(p->>'vendor','')), unit = coalesce(nullif(trim(p->>'unit'),''),'each'),
      ml = _num(p->'ml'), oz = _num(p->'oz'), age = coalesce((p->>'age')::int, 0), active = coalesce((p->>'active')::boolean, true),
      break_group = left(trim(coalesce(p->>'break_group','')), 60), updated_at = now() where id = iid;
  else
    insert into items(company_id, name, item_no, category, nacs, vendor, unit, ml, oz, age, break_group)
      values (p_company, trim(p->>'name'), trim(coalesce(p->>'item_no','')), coalesce(nullif(p->>'category',''),'other'), trim(coalesce(p->>'nacs','')),
        trim(coalesce(p->>'vendor','')), coalesce(nullif(trim(p->>'unit'),''),'each'), _num(p->'ml'), _num(p->'oz'), coalesce((p->>'age')::int, 0), left(trim(coalesce(p->>'break_group','')), 60))
      returning id into iid;
  end if;
  for z in select * from jsonb_array_elements(p->'sizes') loop
    if nullif(z->>'id','') is not null then keep := keep || (z->>'id')::uuid; end if;
    u := regexp_replace(coalesce(z->>'upc',''), '\D', '', 'g');
    if length(trim(coalesce(z->>'name',''))) = 0 then raise exception 'every size needs a name, like Carton or Box'; end if;
    if coalesce((z->>'n')::int, 0) < 1 then raise exception 'how many in a %? Type a whole number, 1 or more', z->>'name'; end if;
    if u <> '' and length(u) not between 6 and 14 then raise exception 'the UPC on % should be 6 to 14 digits', z->>'name'; end if;
    perform _breaks_clean(z->'breaks', z->>'name');
    if u <> '' then
      select i.name into other from item_sizes s join items i on i.id = s.item_id
        where s.company_id = p_company and s.upc = u and s.item_id <> iid limit 1;
      if other is not null then raise exception 'UPC % is already on %', u, other; end if;
    end if;
  end loop;
  if (select count(distinct regexp_replace(coalesce(q->>'upc',''), '\D', '', 'g')) from jsonb_array_elements(p->'sizes') q where regexp_replace(coalesce(q->>'upc',''), '\D', '', 'g') <> '')
     <> (select count(*) from jsonb_array_elements(p->'sizes') q where regexp_replace(coalesce(q->>'upc',''), '\D', '', 'g') <> '') then
    raise exception 'two sizes have the same UPC'; end if;
  delete from item_sizes where item_id = iid and not (id = any(keep));
  update item_sizes set upc = '' where item_id = iid;          -- UPCs go back on below, so two sizes can swap them in one save
  for z in select * from jsonb_array_elements(p->'sizes') loop
    v_pos := v_pos + 1;
    u := regexp_replace(coalesce(z->>'upc',''), '\D', '', 'g');
    zid := nullif(z->>'id','')::uuid;
    if zid is not null and exists (select 1 from item_sizes where id = zid and item_id = iid) then
      update item_sizes set pos = v_pos, name = trim(z->>'name'), n = (z->>'n')::int, cost = _num(z->'cost'), breaks = _breaks_clean(z->'breaks', z->>'name'),
        prices = coalesce((select jsonb_object_agg(k, _num(v)) from jsonb_each(coalesce(z->'prices','{}'::jsonb)) e(k,v) where _num(v) is not null), '{}'::jsonb)
        where id = zid;
    else
      insert into item_sizes(item_id, company_id, pos, name, n, upc, cost, breaks, prices)
        values (iid, p_company, v_pos, trim(z->>'name'), (z->>'n')::int, '', _num(z->'cost'), _breaks_clean(z->'breaks', z->>'name'),
          coalesce((select jsonb_object_agg(k, _num(v)) from jsonb_each(coalesce(z->'prices','{}'::jsonb)) e(k,v) where _num(v) is not null), '{}'::jsonb))
        returning id into zid;
    end if;
    update item_sizes set upc = u where id = zid;
  end loop;
  perform _log(p_company, case when isnew then 'item added' else 'item changed' end,
    jsonb_build_object('item', iid, 'name', trim(p->>'name'), 'before', before));
  return _item_json(iid, true);
end $$;

-- =====================================================================
-- Phase 2, piece 1: the Counter (2026-11-26). A sale is one row in `sales`:
--   suspended (set aside, finish by closing) · review (sent for an owner / manager to finish) · posted (an invoice) · cancelled.
-- Prices are worked out HERE from the items, the customer's level and quantity breaks (the app shows the same numbers,
-- src/rules.js priceSale), so a sale can't be posted at a made-up price. Invoice numbers come from companies.next_invoice.
-- A sale sent for review keeps the day it was sent as its invoice date; a suspended one is dated the day it's completed.
-- =====================================================================
alter table companies add column if not exists next_invoice int not null default 1001;

create table if not exists sales (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  customer_id uuid not null references customers(id),
  status text not null check (status in ('suspended','review','posted','cancelled')),
  number int,
  lines jsonb not null default '[]'::jsonb,
  total numeric(12,2) not null default 0,
  units int not null default 0,
  why text not null default '',
  lic_reason text not null default '',
  by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  posted_at timestamptz,
  posted_by text not null default '',
  invoice_date date,
  unique (company_id, number)
);
create index if not exists sales_company on sales(company_id, status, created_at desc);
create index if not exists sales_customer on sales(customer_id, status, created_at desc);
alter table sales enable row level security;
revoke all on sales from anon, authenticated;

-- Barcodes scanned at the counter that no item has, for an owner / manager to add.
create table if not exists unknown_upcs (
  company_id uuid not null references companies(id) on delete cascade,
  upc text not null check (upc ~ '^[0-9]{6,14}$'),
  times int not null default 0,
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  last_by text not null default '',
  sold_as uuid references items(id) on delete set null,
  sold_by text not null default '',
  status text not null default 'open' check (status in ('open','added','ignored')),
  primary key (company_id, upc)
);
alter table unknown_upcs enable row level security;
revoke all on unknown_upcs from anon, authenticated;

create or replace function _my_name(p_company uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select nullif(m.name,'') from company_members m where m.company_id = p_company and m.user_id = auth.uid()), _my_email(), '') $$;

-- Price the lines for a level: [{size_id, ordered, shipped}] → {lines:[…], total, units}.
create or replace function _sale_price(p_company uuid, p_level int, p_lines jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb; n_in int; n_ok int;
begin
  n_in := jsonb_array_length(coalesce(p_lines, '[]'::jsonb));
  with l as (
    select t.ord, (t.x->>'size_id')::uuid sid,
      greatest(coalesce((t.x->>'ordered')::int, 0), 0) ordered, greatest(coalesce((t.x->>'shipped')::int, 0), 0) shipped
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality t(x, ord)),
  j as (
    select l.*, z.name zname, z.n zn, z.upc, z.prices, z.breaks, i.id iid, i.name iname, i.category, i.unit,
      case when trim(i.break_group) <> '' then 'g:' || lower(trim(i.break_group)) || '|' || lower(trim(z.name)) else 's:' || z.id::text end gk
    from l join item_sizes z on z.id = l.sid and z.company_id = p_company join items i on i.id = z.item_id),
  g as (select gk, sum(shipped) gq from j group by gk),
  p as (
    select j.*, g.gq, _num(j.prices -> (p_level::text)) price,
      coalesce((select max(_num(b->'off')) from jsonb_array_elements(j.breaks) b where (b->>'min')::int <= g.gq), 0) off
    from j join g using (gk)),
  q as (select p.*, round(p.price - p.off, 2) unit_price from p)
  select jsonb_build_object(
    'lines', coalesce(jsonb_agg(jsonb_build_object('size_id', sid, 'item_id', iid, 'name', iname, 'size', zname, 'n', zn, 'unit_name', unit, 'upc', upc,
      'category', category, 'ordered', ordered, 'shipped', shipped, 'price', price, 'off', off, 'unit_price', unit_price,
      'total', round(unit_price * shipped, 2), 'group_qty', gq) order by ord), '[]'::jsonb),
    'total', coalesce(sum(round(unit_price * shipped, 2)), 0), 'units', coalesce(sum(shipped), 0), 'n', count(*),
    'noprice', (select iname || ' (' || zname || ')' from q q2 where q2.price is null limit 1))
  into r from q;
  if (r->>'n')::int <> n_in then raise exception 'an item on this sale isn''t in your list any more'; end if;
  if r->>'noprice' is not null then raise exception '% has no price for this customer''s level', r->>'noprice'; end if;
  return r;
end $$;

create or replace function _sale_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(s) - 'company_id' || jsonb_build_object('customer', jsonb_build_object('id', c.id, 'name', c.name, 'store_no', c.store_no, 'city', c.city, 'level', c.level, 'terms', c.terms))
  from sales s join customers c on c.id = s.customer_id where s.id = p_id $$;

-- Save a sale. p = {id?, customer_id, lines:[{size_id, ordered, shipped}], action: suspend|review|complete|cancel, why?, lic_reason?}
-- Staff ring up, suspend, send for review and complete; only owners / managers touch a sale that's in review.
create or replace function sale_save(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := _need(p_company, 'staff'); act text := p->>'action'; s sales; cust customers; pr jsonb; num int; sid uuid; who text := _my_name(p_company);
begin
  if act not in ('suspend','review','complete','cancel') then raise exception 'unknown action'; end if;
  sid := nullif(p->>'id','')::uuid;
  if sid is not null then
    select * into s from sales where id = sid and company_id = p_company for update;
    if s.id is null then raise exception 'sale not found'; end if;
    if s.status not in ('suspended','review') then raise exception 'this sale is already %', case s.status when 'posted' then 'an invoice' else 'cancelled' end; end if;
    if s.status = 'review' and r = 'staff' then raise exception 'an owner or manager finishes sales sent for review'; end if;
  end if;
  if act = 'cancel' then
    if s.id is null then raise exception 'nothing to cancel'; end if;
    update sales set status = 'cancelled', updated_at = now() where id = s.id;
    perform _log(p_company, 'sale cancelled', jsonb_build_object('sale', s.id, 'customer', s.customer_id, 'was', s.status, 'total', s.total));
    return _sale_json(s.id);
  end if;
  select * into cust from customers where id = coalesce(nullif(p->>'customer_id','')::uuid, s.customer_id) and company_id = p_company;
  if cust.id is null then raise exception 'pick a customer'; end if;
  if jsonb_array_length(coalesce(p->'lines','[]'::jsonb)) = 0 then raise exception 'scan at least one item'; end if;
  pr := _sale_price(p_company, cust.level, p->'lines');
  if act = 'complete' and (pr->>'units')::int = 0 then raise exception 'nothing is shipped on this sale'; end if;
  if act = 'review' and length(trim(coalesce(p->>'why',''))) = 0 then raise exception 'say what the manager should check'; end if;
  if s.id is null then
    insert into sales(company_id, customer_id, status, by_name) values (p_company, cust.id, 'suspended', who) returning * into s;
  end if;
  update sales set customer_id = cust.id, lines = pr->'lines', total = (pr->>'total')::numeric, units = (pr->>'units')::int, updated_at = now(),
    lic_reason = left(coalesce(nullif(trim(p->>'lic_reason'),''), lic_reason), 200) where id = s.id;
  if act = 'suspend' then
    update sales set status = 'suspended' where id = s.id;
    perform _log(p_company, 'sale suspended', jsonb_build_object('sale', s.id, 'customer', cust.id, 'total', pr->'total'));
  elsif act = 'review' then
    update sales set status = 'review', why = left(trim(p->>'why'), 300), sent_at = now() where id = s.id;
    perform _log(p_company, 'sale sent for review', jsonb_build_object('sale', s.id, 'customer', cust.id, 'why', trim(p->>'why'), 'total', pr->'total'));
  else
    update companies set next_invoice = next_invoice + 1 where id = p_company returning next_invoice - 1 into num;
    update sales set status = 'posted', number = num, posted_at = now(), posted_by = who,
      invoice_date = case when s.status = 'review' then coalesce(s.sent_at, now())::date else current_date end where id = s.id;
    perform _log(p_company, 'invoice posted', jsonb_build_object('sale', s.id, 'number', num, 'customer', cust.id, 'total', pr->'total',
      'license_reason', nullif(trim(coalesce(p->>'lic_reason','')),'')));
  end if;
  return _sale_json(s.id);
end $$;

-- Lists: suspended (everyone), review (owners / managers), posted (everyone, newest first).
create or replace function sales_list(p_company uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := _need(p_company, 'staff');
begin
  if p_status not in ('suspended','review','posted') then raise exception 'unknown list'; end if;
  if p_status = 'review' and r = 'staff' then raise exception 'only owners and managers see sales sent for review'; end if;
  return coalesce((select jsonb_agg(j order by (j->>'created_at') desc) from (
    select _sale_json(id) j from sales where company_id = p_company and status = p_status
    order by created_at desc limit case when p_status = 'posted' then 300 else 1000 end) x), '[]'::jsonb);
end $$;

-- The last invoice's lines for a customer (Repeat last order).
create or replace function sale_last(p_company uuid, p_customer uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  return (select _sale_json(id) from sales where company_id = p_company and customer_id = p_customer and status = 'posted' order by posted_at desc limit 1);
end $$;

-- What a customer owes = their starting balance + their invoices (payments come in Phase 3).
create or replace function _cust_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(c) - 'company_id' - 'import_id' || jsonb_build_object(
    'owes', c.opening + coalesce((select sum(total) from sales s where s.customer_id = c.id and s.status = 'posted'), 0),
    'licenses', coalesce((select jsonb_agg(jsonb_build_object('kind', l.kind, 'number', l.number, 'expires', l.expires, 'copy', l.copy) order by l.kind)
      from customer_licenses l where l.customer_id = c.id), '[]'::jsonb))
  from customers c where c.id = p_id $$;

-- Unknown barcodes: the counter logs a scan; picking the item by name records what it was sold as.
create or replace function upc_unknown_scan(p_company uuid, p_upc text, p_sold_as uuid) returns void
language plpgsql security definer set search_path = public as $$
declare u text := regexp_replace(coalesce(p_upc,''), '\D', '', 'g'); who text := _my_name(p_company);
begin
  perform _need(p_company, 'staff');
  if length(u) not between 6 and 14 then return; end if;
  if p_sold_as is not null and not exists (select 1 from items where id = p_sold_as and company_id = p_company) then raise exception 'item not found'; end if;
  insert into unknown_upcs(company_id, upc, times, last_by, sold_as, sold_by) values (p_company, u, case when p_sold_as is null then 1 else 0 end, who, p_sold_as, case when p_sold_as is null then '' else who end)
  on conflict (company_id, upc) do update set
    times = unknown_upcs.times + case when p_sold_as is null then 1 else 0 end,
    last_at = case when p_sold_as is null then now() else unknown_upcs.last_at end,
    last_by = case when p_sold_as is null then who else unknown_upcs.last_by end,
    sold_as = coalesce(p_sold_as, unknown_upcs.sold_as), sold_by = case when p_sold_as is null then unknown_upcs.sold_by else who end,
    status = 'open';
end $$;

-- Open ones (not already on an item since).
create or replace function upc_unknown_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'manager');
  return coalesce((select jsonb_agg(jsonb_build_object('upc', u.upc, 'times', u.times, 'first_at', u.first_at, 'last_at', u.last_at, 'last_by', u.last_by,
      'sold_as', u.sold_as, 'sold_as_name', i.name, 'sold_by', u.sold_by) order by u.last_at desc)
    from unknown_upcs u left join items i on i.id = u.sold_as
    where u.company_id = p_company and u.status = 'open'
      and not exists (select 1 from item_sizes z where z.company_id = p_company and z.upc = u.upc)), '[]'::jsonb);
end $$;

-- Add the barcode to a size that has none, or ignore it.
create or replace function upc_unknown_done(p_company uuid, p_upc text, p_action text, p_size uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare z item_sizes; nm text;
begin
  perform _need(p_company, 'manager');
  if p_action = 'ignore' then
    update unknown_upcs set status = 'ignored' where company_id = p_company and upc = p_upc;
    perform _log(p_company, 'barcode ignored', jsonb_build_object('upc', p_upc));
    return upc_unknown_list(p_company);
  end if;
  if p_action <> 'add' then raise exception 'unknown action'; end if;
  select * into z from item_sizes where id = p_size and company_id = p_company;
  if z.id is null then raise exception 'pick a size'; end if;
  if z.upc <> '' then raise exception 'that size already has a barcode — pick another size or add a size to the item'; end if;
  if exists (select 1 from item_sizes where company_id = p_company and upc = p_upc) then raise exception 'that barcode is already on an item'; end if;
  update item_sizes set upc = p_upc where id = z.id;
  update unknown_upcs set status = 'added' where company_id = p_company and upc = p_upc;
  select name into nm from items where id = z.item_id;
  update items set updated_at = now() where id = z.item_id;
  perform _log(p_company, 'barcode added', jsonb_build_object('upc', p_upc, 'item', z.item_id, 'name', nm, 'size', z.name));
  return upc_unknown_list(p_company);
end $$;

-- License rules: 'off' = don't warn at the Counter (owners only; licenses still show on the customer's page and in reports).
create or replace function company_settings_set(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s jsonb := '{}'::jsonb; before jsonb; st text; ks jsonb; r text := _need(p_company, 'manager');
begin
  select settings into before from companies where id = p_company;
  if p ? 'lic_mode' then
    if p->>'lic_mode' not in ('warn','ask','off') then raise exception 'pick only warn, ask for a manager''s OK, or don''t warn at the Counter'; end if;
    if p->>'lic_mode' = 'off' and r <> 'owner' then raise exception 'only owners can turn off the warning at the Counter'; end if;
    s := s || jsonb_build_object('lic_mode', p->>'lic_mode'); end if;
  if p ? 'lic_need' then
    if jsonb_typeof(p->'lic_need') <> 'object' then raise exception 'pick licenses for each state'; end if;
    for st, ks in select * from jsonb_each(p->'lic_need') loop
      if not exists (select 1 from company_states where company_id = p_company and state = st) then raise exception 'you don''t sell in %', st; end if;
      if jsonb_typeof(ks) <> 'array' or exists (select 1 from jsonb_array_elements_text(ks) k where k not in ('resale','location','tobacco','vapor','hemp','beer'))
        then raise exception 'pick licenses from the list'; end if;
    end loop;
    s := s || jsonb_build_object('lic_need', p->'lic_need'); end if;
  if p ? 'remind_days' then
    if (p->>'remind_days')::int not between 0 and 120 then raise exception 'reminders can be 0 to 120 days ahead'; end if;
    s := s || jsonb_build_object('remind_days', (p->>'remind_days')::int); end if;
  if p ? 'default_level' then
    if not exists (select 1 from price_levels where company_id = p_company and n = (p->>'default_level')::int) then raise exception 'pick a price level'; end if;
    s := s || jsonb_build_object('default_level', (p->>'default_level')::int); end if;
  update companies set settings = settings || s where id = p_company;
  perform _log(p_company, 'settings changed', jsonb_build_object('before', before, 'after', s));
  return _company_json(p_company);
end $$;

revoke execute on function _my_name(uuid), _sale_price(uuid,int,jsonb), _sale_json(uuid) from public, anon, authenticated;
revoke execute on function sale_save(uuid,jsonb), sales_list(uuid,text), sale_last(uuid,uuid), upc_unknown_scan(uuid,text,uuid), upc_unknown_list(uuid), upc_unknown_done(uuid,text,text,uuid) from public, anon;
grant execute on function sale_save(uuid,jsonb), sales_list(uuid,text), sale_last(uuid,uuid), upc_unknown_scan(uuid,text,uuid), upc_unknown_list(uuid), upc_unknown_done(uuid,text,text,uuid) to authenticated;

-- =====================================================================
-- Phase 2, piece 3: printing, emailing and the EDI file (2026-11-27)
-- Every line keeps the item # and the SINGLE pack's barcode when it's sold, because the EDI file carries the
-- barcode the store's register scans (a carton line still sends the pack barcode + packs in a carton).
-- What went out is kept on the sale (sales.sends). Emails go from the website (api/send.js), never the browser.
-- =====================================================================
alter table customers add column if not exists edi_email text not null default '';
alter table customers add column if not exists acct_no text not null default '';   -- this store's customer # (EDI file), digits ≤ 6
alter table customers add column if not exists gets jsonb not null default '{}'::jsonb; -- {print, email, edi}: what this store normally gets
alter table sales add column if not exists sends jsonb not null default '[]'::jsonb;  -- [{kind print|email|edi, to, ok, err, by, at}]

create or replace function _sale_price(p_company uuid, p_level int, p_lines jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb; n_in int; n_ok int;
begin
  n_in := jsonb_array_length(coalesce(p_lines, '[]'::jsonb));
  with l as (
    select t.ord, (t.x->>'size_id')::uuid sid,
      greatest(coalesce((t.x->>'ordered')::int, 0), 0) ordered, greatest(coalesce((t.x->>'shipped')::int, 0), 0) shipped
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality t(x, ord)),
  j as (
    select l.*, z.name zname, z.n zn, z.upc, z.prices, z.breaks, i.id iid, i.name iname, i.category, i.unit, i.item_no,
      coalesce((select y.upc from item_sizes y where y.item_id = i.id and y.n = 1 and y.upc <> '' order by y.pos limit 1), '') single_upc,
      case when trim(i.break_group) <> '' then 'g:' || lower(trim(i.break_group)) || '|' || lower(trim(z.name)) else 's:' || z.id::text end gk
    from l join item_sizes z on z.id = l.sid and z.company_id = p_company join items i on i.id = z.item_id),
  g as (select gk, sum(shipped) gq from j group by gk),
  p as (
    select j.*, g.gq, _num(j.prices -> (p_level::text)) price,
      coalesce((select max(_num(b->'off')) from jsonb_array_elements(j.breaks) b where (b->>'min')::int <= g.gq), 0) off
    from j join g using (gk)),
  q as (select p.*, round(p.price - p.off, 2) unit_price from p)
  select jsonb_build_object(
    'lines', coalesce(jsonb_agg(jsonb_build_object('size_id', sid, 'item_id', iid, 'name', iname, 'size', zname, 'n', zn, 'unit_name', unit, 'upc', upc, 'item_no', item_no, 'single_upc', single_upc,
      'category', category, 'ordered', ordered, 'shipped', shipped, 'price', price, 'off', off, 'unit_price', unit_price,
      'total', round(unit_price * shipped, 2), 'group_qty', gq) order by ord), '[]'::jsonb),
    'total', coalesce(sum(round(unit_price * shipped, 2)), 0), 'units', coalesce(sum(shipped), 0), 'n', count(*),
    'noprice', (select iname || ' (' || zname || ')' from q q2 where q2.price is null limit 1))
  into r from q;
  if (r->>'n')::int <> n_in then raise exception 'an item on this sale isn''t in your list any more'; end if;
  if r->>'noprice' is not null then raise exception '% has no price for this customer''s level', r->>'noprice'; end if;
  return r;
end $$;

create or replace function customer_put(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cid uuid := nullif(p->>'id','')::uuid; before jsonb; e text; e2 text; lv int; isnew boolean := cid is null;
begin
  perform _need(p_company, 'manager');
  perform _levels_ensure(p_company);
  if (isnew or p ? 'name') and length(trim(coalesce(p->>'name',''))) = 0 then raise exception 'type the customer''s name'; end if;
  e := lower(trim(coalesce(p->>'email','')));
  if e <> '' and e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'the email doesn''t look right'; end if;
  e2 := lower(trim(coalesce(p->>'edi_email','')));
  if e2 <> '' and e2 !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'the EDI email doesn''t look right'; end if;
  if regexp_replace(coalesce(p->>'acct_no',''), '\s', '', 'g') !~ '^[0-9]{0,6}$' then raise exception 'the customer # for the EDI file is numbers only, at most 6'; end if;
  if p ? 'level' then lv := (p->>'level')::int;
    if not exists (select 1 from price_levels where company_id = p_company and n = lv) then raise exception 'pick a price level'; end if; end if;
  if _num(p->'credit_limit') < 0 then raise exception 'the credit limit can''t be below zero'; end if;
  if isnew then
    insert into customers(company_id, name, level) values (p_company, trim(p->>'name'),
      coalesce(lv, (select (settings->>'default_level')::int from companies where id = p_company), (select min(n) from price_levels where company_id = p_company)))
      returning id into cid;
  else
    if not exists (select 1 from customers where id = cid and company_id = p_company) then raise exception 'customer not found'; end if;
    before := _cust_json(cid) - 'licenses';
  end if;
  update customers set
    name = case when p ? 'name' then trim(p->>'name') else name end,
    store_no = case when p ? 'store_no' then trim(coalesce(p->>'store_no','')) else store_no end,
    phone = case when p ? 'phone' then trim(coalesce(p->>'phone','')) else phone end,
    email = case when p ? 'email' then e else email end,
    addr = case when p ? 'addr' then trim(coalesce(p->>'addr','')) else addr end,
    city = case when p ? 'city' then trim(coalesce(p->>'city','')) else city end,
    state = case when p ? 'state' then coalesce(_clean_state(p->>'state'),'') else state end,
    zip = case when p ? 'zip' then trim(coalesce(p->>'zip','')) else zip end,
    contacts = case when p ? 'contacts' then coalesce((select jsonb_agg(jsonb_build_object('name', trim(coalesce(x->>'name','')), 'role', trim(coalesce(x->>'role','')), 'phone', trim(coalesce(x->>'phone',''))))
      from jsonb_array_elements(p->'contacts') x where trim(coalesce(x->>'name','') || coalesce(x->>'phone','')) <> ''), '[]'::jsonb) else contacts end,
    level = coalesce(lv, level),
    terms = case when p ? 'terms' then p->>'terms' else terms end,
    credit_limit = case when p ? 'credit_limit' then _num(p->'credit_limit') else credit_limit end,
    tobacco = case when p ? 'tobacco' then (p->>'tobacco')::boolean else tobacco end,
    delivery = case when p ? 'delivery' then trim(coalesce(p->>'delivery','')) else delivery end,
    route = case when p ? 'route' then trim(coalesce(p->>'route','')) else route end,
    rep = case when p ? 'rep' then trim(coalesce(p->>'rep','')) else rep end,
    ship_to = case when p ? 'ship_to' then trim(coalesce(p->>'ship_to','')) else ship_to end,
    edi_email = case when p ? 'edi_email' then e2 else edi_email end,
    acct_no = case when p ? 'acct_no' then regexp_replace(coalesce(p->>'acct_no',''), '\s', '', 'g') else acct_no end,
    gets = case when p ? 'gets' then coalesce((select jsonb_object_agg(k, (v)::boolean) from jsonb_each_text(p->'gets') x(k, v) where k in ('print','email','edi') and v in ('true','false')), '{}'::jsonb) else gets end,
    since = case when p ? 'since' then nullif(p->>'since','')::date else since end,
    active = case when p ? 'active' then (p->>'active')::boolean else active end,
    updated_at = now()
  where id = cid;
  perform _opening_put(p_company, cid, p);
  perform _log(p_company, case when isnew then 'customer added' else 'customer changed' end,
    jsonb_build_object('customer', cid, 'name', (select name from customers where id = cid), 'before', before));
  return customer_get(p_company, cid);
end $$;

create or replace function company_settings_set(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s jsonb := '{}'::jsonb; before jsonb; st text; ks jsonb; r text := _need(p_company, 'manager');
begin
  select settings into before from companies where id = p_company;
  if p ? 'lic_mode' then
    if p->>'lic_mode' not in ('warn','ask','off') then raise exception 'pick only warn, ask for a manager''s OK, or don''t warn at the Counter'; end if;
    if p->>'lic_mode' = 'off' and r <> 'owner' then raise exception 'only owners can turn off the warning at the Counter'; end if;
    s := s || jsonb_build_object('lic_mode', p->>'lic_mode'); end if;
  if p ? 'lic_need' then
    if jsonb_typeof(p->'lic_need') <> 'object' then raise exception 'pick licenses for each state'; end if;
    for st, ks in select * from jsonb_each(p->'lic_need') loop
      if not exists (select 1 from company_states where company_id = p_company and state = st) then raise exception 'you don''t sell in %', st; end if;
      if jsonb_typeof(ks) <> 'array' or exists (select 1 from jsonb_array_elements_text(ks) k where k not in ('resale','location','tobacco','vapor','hemp','beer'))
        then raise exception 'pick licenses from the list'; end if;
    end loop;
    s := s || jsonb_build_object('lic_need', p->'lic_need'); end if;
  if p ? 'remind_days' then
    if (p->>'remind_days')::int not between 0 and 120 then raise exception 'reminders can be 0 to 120 days ahead'; end if;
    s := s || jsonb_build_object('remind_days', (p->>'remind_days')::int); end if;
  if p ? 'default_level' then
    if not exists (select 1 from price_levels where company_id = p_company and n = (p->>'default_level')::int) then raise exception 'pick a price level'; end if;
    s := s || jsonb_build_object('default_level', (p->>'default_level')::int); end if;
  if p ? 'inv' then
    if jsonb_typeof(p->'inv') <> 'object' then raise exception 'invoice settings look wrong'; end if;
    if length(coalesce(p->'inv'->>'lic','')) > 600 or length(coalesce(p->'inv'->>'footer','')) > 600 or length(coalesce(p->'inv'->>'tax_text','')) > 120
      then raise exception 'that text is too long for the invoice'; end if;
    if coalesce((p->'inv'->>'copies')::int, 1) not between 1 and 5 then raise exception 'print 1 to 5 copies'; end if;
    s := s || jsonb_build_object('inv', (select jsonb_object_agg(k, v) from jsonb_each(p->'inv') x(k, v)
      where k in ('lic','msa','photos','barcodes','owes','sign','tax_line','tax_text','footer','after','copies'))); end if;
  update companies set settings = settings || s where id = p_company;
  perform _log(p_company, 'settings changed', jsonb_build_object('before', before, 'after', s));
  return _company_json(p_company);
end $$;

-- Everything an invoice needs, for printing, the PDF and the EDI file (also used by the website to send it).
create or replace function invoice_data(p_company uuid, p_sale uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s sales;
begin
  perform _need(p_company, 'staff');
  select * into s from sales where id = p_sale and company_id = p_company;
  if s.id is null then raise exception 'invoice not found'; end if;
  if s.status <> 'posted' then raise exception 'only a completed sale is an invoice'; end if;
  return jsonb_build_object('sale', _sale_json(s.id), 'customer', _cust_json(s.customer_id), 'company', _company_json(p_company));
end $$;

-- Write down what was sent (or printed). Keeps the newest 50.
create or replace function sale_sent(p_company uuid, p_sale uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k text := p->>'kind'; who text := _my_name(p_company);
begin
  perform _need(p_company, 'staff');
  if k not in ('print','email','edi','pdf','file') then raise exception 'unknown kind'; end if;
  if not exists (select 1 from sales where id = p_sale and company_id = p_company and status = 'posted') then raise exception 'invoice not found'; end if;
  update sales set sends = (select coalesce(jsonb_agg(x order by ord), '[]'::jsonb) from (
      select x, ord from jsonb_array_elements(sends || jsonb_build_array(jsonb_build_object('kind', k, 'to', left(coalesce(p->>'to',''), 200),
        'ok', coalesce((p->>'ok')::boolean, true), 'err', left(coalesce(p->>'err',''), 300), 'by', who, 'at', now()))) with ordinality t(x, ord)
      order by ord desc limit 50) z)
  where id = p_sale;
  if k in ('email','edi') then
    perform _log(p_company, case when coalesce((p->>'ok')::boolean, true) then 'invoice emailed' else 'invoice email failed' end,
      jsonb_build_object('sale', p_sale, 'kind', k, 'to', p->>'to', 'err', nullif(p->>'err','')));
  end if;
  return _sale_json(p_sale);
end $$;

revoke execute on function invoice_data(uuid,uuid), sale_sent(uuid,uuid,jsonb) from public, anon;
grant execute on function invoice_data(uuid,uuid), sale_sent(uuid,uuid,jsonb) to authenticated;

-- =====================================================================
-- Phase 2, piece 4: returns, credit memos and voiding an invoice (2026-11-27)
-- A credit memo is a sale of kind 'credit': its lines are minus quantities and minus amounts (the way a store's back office
-- reads a credit), numbered in the same series as invoices, and it lowers what the store owes. Items are credited at what this
-- store last paid for that size, else their price level today. Money-only lines ("credit without an item") have no size.
-- Staff can ring up a credit and send it for review; only owners / managers post one. A void invoice is kept, never deleted.
-- =====================================================================
alter table sales add column if not exists kind text not null default 'invoice';
alter table sales add column if not exists void_at timestamptz;
alter table sales add column if not exists void_by text not null default '';
alter table sales add column if not exists void_why text not null default '';
alter table sales drop constraint if exists sales_kind_check;
alter table sales add constraint sales_kind_check check (kind in ('invoice','credit'));
alter table sales drop constraint if exists sales_status_check;
alter table sales add constraint sales_status_check check (status in ('suspended','review','posted','cancelled','void'));

-- What this store last paid for each size (posted invoices only), for crediting.
create or replace function _last_paid(p_company uuid, p_customer uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(sid, price), '{}'::jsonb) from (
    select distinct on (l->>'size_id') l->>'size_id' sid, l->'unit_price' price
    from sales s, jsonb_array_elements(s.lines) l
    where s.company_id = p_company and s.customer_id = p_customer and s.status = 'posted' and s.kind = 'invoice'
      and l->>'size_id' is not null and coalesce((l->>'shipped')::int, 0) > 0 and l->'unit_price' is not null
    order by l->>'size_id', s.posted_at desc) x $$;

create or replace function credit_prices(p_company uuid, p_customer uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  if not exists (select 1 from customers where id = p_customer and company_id = p_company) then raise exception 'customer not found'; end if;
  return _last_paid(p_company, p_customer);
end $$;

-- Price a credit memo: [{size_id, qty, reason}] or [{other:true, desc, amount, reason}] → {lines, total (minus), units}.
create or replace function _credit_price(p_company uuid, p_customer uuid, p_level int, p_lines jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare x jsonb; out jsonb := '[]'::jsonb; paid jsonb := _last_paid(p_company, p_customer); z item_sizes; i items; q int; pr numeric; amt numeric; tot numeric := 0; units int := 0; why text; su text;
begin
  for x in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    why := coalesce(x->>'reason','');
    if why not in ('damaged','expired','wrong','notordered','other') then raise exception 'pick why each line is credited'; end if;
    if coalesce((x->>'other')::boolean, false) then
      amt := round(_num(x->'amount'), 2);
      if length(trim(coalesce(x->>'desc',''))) = 0 then raise exception 'say what the credit without an item is for'; end if;
      if amt is null or amt <= 0 then raise exception 'type the amount of the credit without an item'; end if;
      out := out || jsonb_build_array(jsonb_build_object('other', true, 'size_id', null, 'item_id', null, 'name', left(trim(x->>'desc'), 80), 'size', '', 'n', 1, 'unit_name', '',
        'upc', '', 'item_no', '', 'single_upc', '', 'category', 'credit', 'ordered', -1, 'shipped', -1, 'qty', 1, 'price', amt, 'off', 0, 'unit_price', amt,
        'total', -amt, 'reason', why, 'from', 'other'));
      tot := tot - amt;
    else
      select * into z from item_sizes where id = nullif(x->>'size_id','')::uuid and company_id = p_company;
      if z.id is null then raise exception 'an item on this credit isn''t in your list any more'; end if;
      select * into i from items where id = z.item_id;
      q := coalesce((x->>'qty')::int, 0);
      if q < 1 then raise exception 'how many came back? 1 or more'; end if;
      pr := coalesce(_num(paid -> z.id::text), _num(z.prices -> (p_level::text)));
      if pr is null then raise exception '% (%) has no price to credit', i.name, z.name; end if;
      select coalesce((select y.upc from item_sizes y where y.item_id = i.id and y.n = 1 and y.upc <> '' order by y.pos limit 1), '') into su;
      out := out || jsonb_build_array(jsonb_build_object('size_id', z.id, 'item_id', i.id, 'name', i.name, 'size', z.name, 'n', z.n, 'unit_name', i.unit, 'upc', z.upc,
        'item_no', i.item_no, 'single_upc', su, 'category', i.category, 'ordered', -q, 'shipped', -q, 'qty', q, 'price', pr, 'off', 0, 'unit_price', pr,
        'total', -round(pr * q, 2), 'reason', why, 'from', case when paid ? z.id::text then 'paid' else 'level' end));
      tot := tot - round(pr * q, 2); units := units + q;
    end if;
  end loop;
  return jsonb_build_object('lines', out, 'total', tot, 'units', units);
end $$;

-- Save a sale or a credit memo. p = {id?, kind? invoice|credit, customer_id, lines, action: suspend|review|complete|cancel, why?, lic_reason?}
create or replace function sale_save(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := _need(p_company, 'staff'); act text := p->>'action'; s sales; cust customers; pr jsonb; num int; sid uuid; who text := _my_name(p_company); k text;
begin
  if act not in ('suspend','review','complete','cancel') then raise exception 'unknown action'; end if;
  sid := nullif(p->>'id','')::uuid;
  if sid is not null then
    select * into s from sales where id = sid and company_id = p_company for update;
    if s.id is null then raise exception 'sale not found'; end if;
    if s.status not in ('suspended','review') then raise exception 'this sale is already %', case s.status when 'posted' then 'an invoice' when 'void' then 'void' else 'cancelled' end; end if;
    if s.status = 'review' and r = 'staff' then raise exception 'an owner or manager finishes sales sent for review'; end if;
  end if;
  k := coalesce(s.kind, nullif(p->>'kind',''), 'invoice');
  if k not in ('invoice','credit') then raise exception 'unknown kind'; end if;
  if act = 'cancel' then
    if s.id is null then raise exception 'nothing to cancel'; end if;
    update sales set status = 'cancelled', updated_at = now() where id = s.id;
    perform _log(p_company, case when k = 'credit' then 'credit cancelled' else 'sale cancelled' end, jsonb_build_object('sale', s.id, 'customer', s.customer_id, 'was', s.status, 'total', s.total));
    return _sale_json(s.id);
  end if;
  select * into cust from customers where id = coalesce(nullif(p->>'customer_id','')::uuid, s.customer_id) and company_id = p_company;
  if cust.id is null then raise exception 'pick a customer'; end if;
  if jsonb_array_length(coalesce(p->'lines','[]'::jsonb)) = 0 then raise exception 'scan at least one item'; end if;
  if k = 'credit' then
    if act = 'suspend' then raise exception 'a credit is finished now or sent for review'; end if;
    if act = 'complete' and r = 'staff' then raise exception 'send the credit for review: an owner or manager posts it'; end if;
    pr := _credit_price(p_company, cust.id, cust.level, p->'lines');
  else
    pr := _sale_price(p_company, cust.level, p->'lines');
    if act = 'complete' and (pr->>'units')::int = 0 then raise exception 'nothing is shipped on this sale'; end if;
  end if;
  if act = 'review' and length(trim(coalesce(p->>'why',''))) = 0 then raise exception 'say what the manager should check'; end if;
  if s.id is null then
    insert into sales(company_id, customer_id, status, by_name, kind) values (p_company, cust.id, 'suspended', who, k) returning * into s;
  end if;
  update sales set customer_id = cust.id, lines = pr->'lines', total = (pr->>'total')::numeric, units = (pr->>'units')::int, updated_at = now(),
    lic_reason = left(coalesce(nullif(trim(p->>'lic_reason'),''), lic_reason), 200) where id = s.id;
  if act = 'suspend' then
    update sales set status = 'suspended' where id = s.id;
    perform _log(p_company, 'sale suspended', jsonb_build_object('sale', s.id, 'customer', cust.id, 'total', pr->'total'));
  elsif act = 'review' then
    update sales set status = 'review', why = left(trim(p->>'why'), 300), sent_at = now() where id = s.id;
    perform _log(p_company, case when k = 'credit' then 'credit sent for review' else 'sale sent for review' end,
      jsonb_build_object('sale', s.id, 'customer', cust.id, 'why', trim(p->>'why'), 'total', pr->'total'));
  else
    update companies set next_invoice = next_invoice + 1 where id = p_company returning next_invoice - 1 into num;
    update sales set status = 'posted', number = num, posted_at = now(), posted_by = who,
      invoice_date = case when s.status = 'review' then coalesce(s.sent_at, now())::date else current_date end where id = s.id;
    perform _log(p_company, case when k = 'credit' then 'credit memo posted' else 'invoice posted' end, jsonb_build_object('sale', s.id, 'number', num, 'customer', cust.id, 'total', pr->'total',
      'license_reason', nullif(trim(coalesce(p->>'lic_reason','')),'')));
  end if;
  return _sale_json(s.id);
end $$;

-- Void an invoice or credit memo made by mistake: kept with who, when and why; it no longer counts in what the store owes.
create or replace function sale_void(p_company uuid, p_sale uuid, p_why text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s sales; who text := _my_name(p_company);
begin
  perform _need(p_company, 'manager');
  select * into s from sales where id = p_sale and company_id = p_company for update;
  if s.id is null then raise exception 'invoice not found'; end if;
  if s.status = 'void' then raise exception 'this is already void'; end if;
  if s.status <> 'posted' then raise exception 'only a posted invoice or credit can be voided'; end if;
  if length(trim(coalesce(p_why,''))) = 0 then raise exception 'say why it''s void'; end if;
  update sales set status = 'void', void_at = now(), void_by = who, void_why = left(trim(p_why), 300), updated_at = now() where id = s.id;
  perform _log(p_company, case when s.kind = 'credit' then 'credit memo voided' else 'invoice voided' end,
    jsonb_build_object('sale', s.id, 'number', s.number, 'customer', s.customer_id, 'total', s.total, 'why', trim(p_why)));
  return _sale_json(s.id);
end $$;

-- Lists: suspended / review as before; posted = invoices and credits, void ones included (newest first).
create or replace function sales_list(p_company uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := _need(p_company, 'staff');
begin
  if p_status not in ('suspended','review','posted') then raise exception 'unknown list'; end if;
  if p_status = 'review' and r = 'staff' then raise exception 'only owners and managers see sales sent for review'; end if;
  return coalesce((select jsonb_agg(j order by (j->>'created_at') desc) from (
    select _sale_json(id) j from sales where company_id = p_company
      and (status = p_status or (p_status = 'posted' and status = 'void'))
    order by created_at desc limit case when p_status = 'posted' then 300 else 1000 end) x), '[]'::jsonb);
end $$;

create or replace function sale_last(p_company uuid, p_customer uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  return (select _sale_json(id) from sales where company_id = p_company and customer_id = p_customer and status = 'posted' and kind = 'invoice' order by posted_at desc limit 1);
end $$;

create or replace function invoice_data(p_company uuid, p_sale uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s sales;
begin
  perform _need(p_company, 'staff');
  select * into s from sales where id = p_sale and company_id = p_company;
  if s.id is null then raise exception 'invoice not found'; end if;
  if s.status not in ('posted','void') then raise exception 'only a completed sale is an invoice'; end if;
  return jsonb_build_object('sale', _sale_json(s.id), 'customer', _cust_json(s.customer_id), 'company', _company_json(p_company));
end $$;

create or replace function sale_sent(p_company uuid, p_sale uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k text := p->>'kind'; who text := _my_name(p_company);
begin
  perform _need(p_company, 'staff');
  if k not in ('print','email','edi','pdf','file') then raise exception 'unknown kind'; end if;
  if not exists (select 1 from sales where id = p_sale and company_id = p_company and status in ('posted','void')) then raise exception 'invoice not found'; end if;
  update sales set sends = (select coalesce(jsonb_agg(x order by ord), '[]'::jsonb) from (
      select x, ord from jsonb_array_elements(sends || jsonb_build_array(jsonb_build_object('kind', k, 'to', left(coalesce(p->>'to',''), 200),
        'ok', coalesce((p->>'ok')::boolean, true), 'err', left(coalesce(p->>'err',''), 300), 'by', who, 'at', now()))) with ordinality t(x, ord)
      order by ord desc limit 50) z)
  where id = p_sale;
  if k in ('email','edi') then
    perform _log(p_company, case when coalesce((p->>'ok')::boolean, true) then 'invoice emailed' else 'invoice email failed' end,
      jsonb_build_object('sale', p_sale, 'kind', k, 'to', p->>'to', 'err', nullif(p->>'err','')));
  end if;
  return _sale_json(p_sale);
end $$;

revoke execute on function credit_prices(uuid,uuid), sale_void(uuid,uuid,text) from public, anon;
grant execute on function credit_prices(uuid,uuid), sale_void(uuid,uuid,text) to authenticated;
revoke execute on function _last_paid(uuid,uuid), _credit_price(uuid,uuid,int,jsonb) from public, anon, authenticated;

-- =====================================================================
-- Customer → Invoices & payments tab (2026-11-27)
-- One customer's invoices, credit memos and voids between two dates, with what they owed before the first date and after the
-- last (void ones are listed but never counted). Payments join this list in Phase 3.
-- =====================================================================
create or replace function customer_account(p_company uuid, p_customer uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c customers; bef numeric; rows jsonb;
begin
  perform _need(p_company, 'staff');
  select * into c from customers where id = p_customer and company_id = p_company;
  if c.id is null then raise exception 'customer not found'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'pick the dates'; end if;
  if p_to - p_from > 800 then raise exception 'pick up to two years at a time'; end if;
  select coalesce(c.opening, 0) + coalesce(sum(total), 0) into bef from sales
    where company_id = p_company and customer_id = c.id and status = 'posted' and invoice_date < p_from;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'status', status, 'number', number, 'date', invoice_date, 'total', total,
      'units', units, 'lines', jsonb_array_length(lines), 'by', posted_by, 'void_at', void_at, 'void_by', void_by, 'void_why', void_why)
      order by invoice_date, number), '[]'::jsonb) into rows
    from sales where company_id = p_company and customer_id = c.id and status in ('posted','void') and invoice_date between p_from and p_to;
  return jsonb_build_object('before', round(bef, 2), 'opening', coalesce(c.opening, 0), 'rows', rows);
end $$;
revoke execute on function customer_account(uuid,uuid,date,date) from public, anon;
grant execute on function customer_account(uuid,uuid,date,date) to authenticated;

-- =====================================================================
-- Phase 3, part 1: payments, paying invoices, store credit, aging (2026-11-27)
-- A payment (cash, check, card, bank transfer, other) is money from a store. It pays chosen invoices (and the starting
-- balance); money left over is store credit. Credit memos can pay invoices too. A post-dated check is "held": it pays
-- nothing and isn't taken off what they owe until someone deposits it on or after its date. A payment is never deleted:
-- a mistake or a check that came back is voided with a reason, and what it paid is owed again.
-- owes = starting balance + posted invoices and credits − posted payments.
-- =====================================================================
alter table companies add column if not exists next_payment int not null default 1001;

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  customer_id uuid not null references customers(id),
  number int not null,
  status text not null check (status in ('posted','held','void')),
  method text not null check (method in ('cash','check','card','ach','other')),
  amount numeric(12,2) not null check (amount >= 0),
  check_no text not null default '',
  check_date date,
  received date not null default current_date,
  note text not null default '',
  sale_id uuid references sales(id),       -- paid at the Counter with this sale
  by_name text not null default '',
  created_at timestamptz not null default now(),
  deposited_at timestamptz,
  deposited_by text not null default '',
  void_at timestamptz,
  void_by text not null default '',
  void_why text not null default '',
  unique (company_id, number)
);
create index if not exists payments_customer on payments(customer_id, status, received);
create index if not exists payments_company on payments(company_id, received desc);
alter table payments enable row level security;
revoke all on payments from anon, authenticated;

-- What paid what: from a payment or a credit memo, to an invoice or the starting balance (to_sale null).
create table if not exists pay_applies (
  id bigserial primary key,
  company_id uuid not null references companies(id) on delete cascade,
  customer_id uuid not null references customers(id),
  from_pay uuid references payments(id),
  from_sale uuid references sales(id),
  to_sale uuid references sales(id),
  amount numeric(12,2) not null check (amount > 0),
  pay_event uuid,                           -- the payment this was entered with (credits used with a payment)
  at timestamptz not null default now(),
  check (from_pay is not null or from_sale is not null)
);
create index if not exists pay_applies_customer on pay_applies(customer_id);
alter table pay_applies enable row level security;
revoke all on pay_applies from anon, authenticated;

-- Only applications whose money is real count: from a posted payment or a posted credit memo, to a posted invoice (or the start).
create or replace function _applies_live(p_customer uuid) returns setof pay_applies
language sql stable security definer set search_path = public as $$
  select a.* from pay_applies a
  left join payments p on p.id = a.from_pay
  left join sales f on f.id = a.from_sale
  left join sales t on t.id = a.to_sale
  where a.customer_id = p_customer
    and (a.from_pay is null or p.status = 'posted')
    and (a.from_sale is null or f.status = 'posted')
    and (a.to_sale is null or t.status = 'posted') $$;

create or replace function _due_days(p_terms text) returns int language sql immutable as $$
  select case p_terms when 'net7' then 7 when 'net10' then 10 when 'net14' then 14 when 'net30' then 30 else 0 end $$;

-- A customer's open items: what's still owed on each invoice (and the starting balance), and what's left to use
-- (credit memos and payments not used up = store credit). Plus aging by days past due.
create or replace function _open_items(p_customer uuid, p_today date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c customers; inv jsonb; cr jsonb; op numeric; opdue date; ag jsonb; held numeric;
begin
  select * into c from customers where id = p_customer;
  op := round(coalesce(c.opening, 0) - coalesce((select sum(amount) from _applies_live(c.id) where to_sale is null), 0), 2);
  opdue := c.created_at::date;
  select coalesce(jsonb_agg(x order by x->>'date', (x->>'number')::int), '[]'::jsonb) into inv from (
    select jsonb_build_object('id', s.id, 'number', s.number, 'date', s.invoice_date, 'due', s.invoice_date + _due_days(c.terms),
      'total', s.total, 'paid', coalesce(a.paid, 0), 'open', round(s.total - coalesce(a.paid, 0), 2),
      'late', greatest(0, p_today - (s.invoice_date + _due_days(c.terms)))) x
    from sales s left join (select to_sale, sum(amount) paid from _applies_live(c.id) group by to_sale) a on a.to_sale = s.id
    where s.customer_id = c.id and s.status = 'posted' and s.kind = 'invoice' and s.total - coalesce(a.paid, 0) > 0.004) z;
  if op > 0.004 then
    inv := jsonb_build_array(jsonb_build_object('id', null, 'number', null, 'opening', true, 'date', opdue, 'due', opdue, 'total', c.opening,
      'paid', round(c.opening - op, 2), 'open', op, 'late', greatest(0, p_today - opdue))) || inv;
  end if;
  select coalesce(jsonb_agg(x order by x->>'date'), '[]'::jsonb) into cr from (
    select jsonb_build_object('kind', 'credit', 'id', s.id, 'number', s.number, 'date', s.invoice_date,
      'left', round(-s.total - coalesce((select sum(amount) from _applies_live(c.id) where from_sale = s.id), 0), 2)) x
    from sales s where s.customer_id = c.id and s.status = 'posted' and s.kind = 'credit'
    union all
    select jsonb_build_object('kind', 'payment', 'id', p.id, 'number', p.number, 'date', p.received,
      'left', round(p.amount - coalesce((select sum(amount) from _applies_live(c.id) where from_pay = p.id), 0), 2)) x
    from payments p where p.customer_id = c.id and p.status = 'posted') z where (x->>'left')::numeric > 0.004;
  -- a negative starting balance (they had credit in the old system) is store credit too
  if op < -0.004 then cr := jsonb_build_array(jsonb_build_object('kind', 'opening', 'id', null, 'number', null, 'date', opdue, 'left', -op)) || cr; end if;
  select jsonb_build_object(
    'current', coalesce(sum((x->>'open')::numeric) filter (where (x->>'late')::int = 0), 0),
    'd30', coalesce(sum((x->>'open')::numeric) filter (where (x->>'late')::int between 1 and 30), 0),
    'd60', coalesce(sum((x->>'open')::numeric) filter (where (x->>'late')::int between 31 and 60), 0),
    'd90', coalesce(sum((x->>'open')::numeric) filter (where (x->>'late')::int between 61 and 90), 0),
    'over', coalesce(sum((x->>'open')::numeric) filter (where (x->>'late')::int > 90), 0)) into ag
    from jsonb_array_elements(inv) x;
  select coalesce(sum(amount), 0) into held from payments where customer_id = c.id and status = 'held';
  return jsonb_build_object('invoices', inv, 'credits', cr, 'aging', ag,
    'past_due', (ag->>'d30')::numeric + (ag->>'d60')::numeric + (ag->>'d90')::numeric + (ag->>'over')::numeric,
    'store_credit', coalesce((select sum((x->>'left')::numeric) from jsonb_array_elements(cr) x), 0), 'held', held);
end $$;

-- What a customer owes = starting balance + posted invoices and credits − posted payments.
create or replace function _cust_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(c) - 'company_id' - 'import_id' || jsonb_build_object(
    'owes', round(c.opening + coalesce((select sum(total) from sales s where s.customer_id = c.id and s.status = 'posted'), 0)
      - coalesce((select sum(amount) from payments p where p.customer_id = c.id and p.status = 'posted'), 0), 2),
    'past_due', coalesce((_open_items(c.id, current_date)->>'past_due')::numeric, 0),
    'licenses', coalesce((select jsonb_agg(jsonb_build_object('kind', l.kind, 'number', l.number, 'expires', l.expires, 'copy', l.copy) order by l.kind)
      from customer_licenses l where l.customer_id = c.id), '[]'::jsonb))
  from customers c where c.id = p_id $$;

create or replace function customer_open(p_company uuid, p_customer uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  if not exists (select 1 from customers where id = p_customer and company_id = p_company) then raise exception 'customer not found'; end if;
  return _open_items(p_customer, current_date);
end $$;

create or replace function _pay_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(p) - 'company_id' || jsonb_build_object(
    'customer', jsonb_build_object('id', c.id, 'name', c.name, 'store_no', c.store_no, 'city', c.city),
    'applied', coalesce((select jsonb_agg(jsonb_build_object('to', a.to_sale, 'number', s.number, 'amount', a.amount, 'from_sale', a.from_sale,
        'from_number', f.number) order by a.id)
      from pay_applies a left join sales s on s.id = a.to_sale left join sales f on f.id = a.from_sale where a.from_pay = p.id or a.pay_event = p.id), '[]'::jsonb))
  from payments p join customers c on c.id = p.customer_id where p.id = p_id $$;

-- Take a payment. p = {customer_id, amount, method, check_no?, check_date?, received?, note?, sale_id?,
--   pay: [{to: sale id | null (starting balance), amount}], use: [{kind: credit|payment|opening, id, amount}]}
-- Credits used go first, then the money; money left over stays as store credit. A check dated later than today is held.
create or replace function _pay_make(p_company uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare c customers; amt numeric := round(coalesce(_num(p->'amount'), 0), 2); m text := coalesce(p->>'method',''); pid uuid; num int;
  who text := _my_name(p_company); st text := 'posted'; cd date := nullif(p->>'check_date','')::date; rd date := coalesce(nullif(p->>'received','')::date, current_date);
  op jsonb; x jsonb; u jsonb; want numeric; left_ numeric; take numeric; fund jsonb := '[]'::jsonb; i int; tot_use numeric := 0; tot_pay numeric := 0;
  src jsonb; cap numeric;
begin
  select * into c from customers where id = nullif(p->>'customer_id','')::uuid and company_id = p_company;
  if c.id is null then raise exception 'pick a customer'; end if;
  if m not in ('cash','check','card','ach','other') then raise exception 'pick how they paid'; end if;
  if amt < 0 then raise exception 'the amount can''t be minus'; end if;
  if m = 'check' and length(trim(coalesce(p->>'check_no',''))) = 0 then raise exception 'type the check number'; end if;
  if rd > current_date then raise exception 'the day it was received can''t be in the future'; end if;
  if m = 'check' and cd is not null and cd > current_date then st := 'held'; end if;
  op := _open_items(c.id, current_date);
  -- credits to use (checked against what's really left)
  for u in select * from jsonb_array_elements(coalesce(p->'use','[]'::jsonb)) loop
    take := round(coalesce(_num(u->'amount'), 0), 2);
    if take <= 0 then continue; end if;
    select y into src from jsonb_array_elements(op->'credits') y where y->>'kind' = u->>'kind' and coalesce(y->>'id','') = coalesce(u->>'id','');
    if src is null then raise exception 'that store credit isn''t there any more'; end if;
    if take > (src->>'left')::numeric + 0.004 then raise exception 'only % of that credit is left', (src->>'left'); end if;
    fund := fund || jsonb_build_array(jsonb_build_object('kind', u->>'kind', 'id', u->>'id', 'left', take));
    tot_use := tot_use + take;
  end loop;
  for x in select * from jsonb_array_elements(coalesce(p->'pay','[]'::jsonb)) loop
    want := round(coalesce(_num(x->'amount'), 0), 2);
    if want <= 0 then continue; end if;
    select y into src from jsonb_array_elements(op->'invoices') y where coalesce(y->>'id','') = coalesce(x->>'to','');
    if src is null then raise exception 'one of those invoices is already paid'; end if;
    if want > (src->>'open')::numeric + 0.004 then raise exception 'that''s more than what''s left on invoice %', coalesce(src->>'number','(starting balance)'); end if;
    tot_pay := tot_pay + want;
  end loop;
  if tot_pay > tot_use + amt + 0.004 then raise exception 'you''re paying % but have % to pay with', tot_pay, tot_use + amt; end if;
  if amt = 0 and tot_use = 0 then raise exception 'type how much they paid'; end if;
  if amt = 0 and m not in ('other') and tot_pay = 0 then raise exception 'type how much they paid'; end if;
  update companies set next_payment = next_payment + 1 where id = p_company returning next_payment - 1 into num;
  insert into payments(company_id, customer_id, number, status, method, amount, check_no, check_date, received, note, sale_id, by_name)
    values (p_company, c.id, num, st, m, amt, left(trim(coalesce(p->>'check_no','')), 30), cd, rd, left(trim(coalesce(p->>'note','')), 200),
      nullif(p->>'sale_id','')::uuid, who) returning id into pid;
  -- pay the picked invoices: credits first, then the money
  for x in select * from jsonb_array_elements(coalesce(p->'pay','[]'::jsonb)) loop
    want := round(coalesce(_num(x->'amount'), 0), 2);
    while want > 0.004 loop
      i := null;
      for k in 0 .. jsonb_array_length(fund) - 1 loop
        if (fund->k->>'left')::numeric > 0.004 then i := k; exit; end if;
      end loop;
      if i is null then
        insert into pay_applies(company_id, customer_id, from_pay, to_sale, amount, pay_event) values (p_company, c.id, pid, nullif(x->>'to','')::uuid, want, pid);
        want := 0;
      else
        take := least(want, (fund->i->>'left')::numeric);
        if fund->i->>'kind' = 'credit' then
          insert into pay_applies(company_id, customer_id, from_sale, to_sale, amount, pay_event) values (p_company, c.id, (fund->i->>'id')::uuid, nullif(x->>'to','')::uuid, take, pid);
        elsif fund->i->>'kind' = 'payment' then
          insert into pay_applies(company_id, customer_id, from_pay, to_sale, amount, pay_event) values (p_company, c.id, (fund->i->>'id')::uuid, nullif(x->>'to','')::uuid, take, pid);
        end if;
        -- a negative starting balance used as credit needs no row: it just lowers what they owe already
        fund := jsonb_set(fund, array[i::text, 'left'], to_jsonb(round((fund->i->>'left')::numeric - take, 2)));
        want := round(want - take, 2);
      end if;
    end loop;
  end loop;
  perform _log(p_company, case when st = 'held' then 'post-dated check taken' else 'payment taken' end,
    jsonb_build_object('payment', pid, 'number', num, 'customer', c.id, 'amount', amt, 'method', m, 'check_no', nullif(p->>'check_no',''), 'paid', tot_pay));
  return pid;
end $$;

create or replace function payment_save(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare pid uuid;
begin
  perform _need(p_company, 'staff');
  pid := _pay_make(p_company, p);
  return _pay_json(pid);
end $$;

-- A post-dated check is deposited on or after its date: now it counts.
create or replace function payment_deposit(p_company uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x payments; who text := _my_name(p_company);
begin
  perform _need(p_company, 'staff');
  select * into x from payments where id = p_id and company_id = p_company for update;
  if x.id is null then raise exception 'payment not found'; end if;
  if x.status <> 'held' then raise exception 'this check isn''t waiting'; end if;
  if x.check_date > current_date then raise exception 'this check is dated %; deposit it on or after that day', to_char(x.check_date, 'Mon DD'); end if;
  update payments set status = 'posted', deposited_at = now(), deposited_by = who where id = x.id;
  perform _log(p_company, 'post-dated check deposited', jsonb_build_object('payment', x.id, 'number', x.number, 'customer', x.customer_id, 'amount', x.amount));
  return _pay_json(x.id);
end $$;

-- Void a payment (a mistake, or a check that came back): kept, and what it paid is owed again.
create or replace function payment_void(p_company uuid, p_id uuid, p_why text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x payments; who text := _my_name(p_company);
begin
  perform _need(p_company, 'manager');
  select * into x from payments where id = p_id and company_id = p_company for update;
  if x.id is null then raise exception 'payment not found'; end if;
  if x.status = 'void' then raise exception 'this is already void'; end if;
  if length(trim(coalesce(p_why,''))) = 0 then raise exception 'say why it''s void'; end if;
  update payments set status = 'void', void_at = now(), void_by = who, void_why = left(trim(p_why), 200) where id = x.id;
  -- credits used with it go back to being store credit
  delete from pay_applies where pay_event = x.id and from_pay is distinct from x.id;
  perform _log(p_company, 'payment voided', jsonb_build_object('payment', x.id, 'number', x.number, 'customer', x.customer_id, 'amount', x.amount, 'why', trim(p_why)));
  return _pay_json(x.id);
end $$;

-- Payments between two dates (by the day received), newest first, with the customer's name.
create or replace function payments_list(p_company uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  if p_from is null or p_to is null or p_to < p_from then raise exception 'pick the dates'; end if;
  return jsonb_build_object('rows', coalesce((select jsonb_agg(_pay_json(id) order by received desc, number desc) from payments
      where company_id = p_company and received between p_from and p_to), '[]'::jsonb),
    'held', coalesce((select jsonb_agg(_pay_json(id) order by check_date, number) from payments where company_id = p_company and status = 'held'), '[]'::jsonb));
end $$;

-- The customer's Invoices & payments tab now lists payments too.
create or replace function customer_account(p_company uuid, p_customer uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c customers; bef numeric; rows jsonb; pays jsonb;
begin
  perform _need(p_company, 'staff');
  select * into c from customers where id = p_customer and company_id = p_company;
  if c.id is null then raise exception 'customer not found'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'pick the dates'; end if;
  if p_to - p_from > 800 then raise exception 'pick up to two years at a time'; end if;
  select coalesce(c.opening, 0) + coalesce(sum(total), 0) into bef from sales
    where company_id = p_company and customer_id = c.id and status = 'posted' and invoice_date < p_from;
  bef := bef - coalesce((select sum(amount) from payments where customer_id = c.id and status = 'posted' and received < p_from), 0);
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'status', status, 'number', number, 'date', invoice_date, 'total', total,
      'units', units, 'lines', jsonb_array_length(lines), 'by', posted_by, 'void_at', void_at, 'void_by', void_by, 'void_why', void_why)
      order by invoice_date, number), '[]'::jsonb) into rows
    from sales where company_id = p_company and customer_id = c.id and status in ('posted','void') and invoice_date between p_from and p_to;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', 'payment', 'status', status, 'number', number, 'date', received, 'total', -amount,
      'method', method, 'check_no', check_no, 'check_date', check_date, 'by', by_name, 'void_at', void_at, 'void_by', void_by, 'void_why', void_why, 'note', note)
      order by received, number), '[]'::jsonb) into pays
    from payments where customer_id = c.id and received between p_from and p_to;
  return jsonb_build_object('before', round(bef, 2), 'opening', coalesce(c.opening, 0), 'rows', rows, 'payments', pays,
    'open', _open_items(c.id, current_date));
end $$;

revoke execute on function _applies_live(uuid), _open_items(uuid,date), _pay_json(uuid), _pay_make(uuid,jsonb) from public, anon, authenticated;
revoke execute on function customer_open(uuid,uuid), payment_save(uuid,jsonb), payment_deposit(uuid,uuid), payment_void(uuid,uuid,text), payments_list(uuid,date,date) from public, anon;
grant execute on function customer_open(uuid,uuid), payment_save(uuid,jsonb), payment_deposit(uuid,uuid), payment_void(uuid,uuid,text), payments_list(uuid,date,date) to authenticated;

-- A statement was emailed: written in the customer's History.
create or replace function statement_sent(p_company uuid, p_customer uuid, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  if not exists (select 1 from customers where id = p_customer and company_id = p_company) then raise exception 'customer not found'; end if;
  perform _log(p_company, case when coalesce((p->>'ok')::boolean, true) then 'statement emailed' else 'statement email failed' end,
    jsonb_build_object('customer', p_customer, 'to', p->>'to', 'from', p->>'from', 'upto', p->>'upto', 'err', nullif(p->>'err','')));
end $$;
revoke execute on function statement_sent(uuid,uuid,jsonb) from public, anon;
grant execute on function statement_sent(uuid,uuid,jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Payment terms are optional (2026-11-27, Moiz). '' = no terms: due on the invoice date.
alter table customers drop constraint if exists customers_terms_check;
alter table customers add constraint customers_terms_check check (terms in ('','cod','advance','net7','net10','net14','net30'));
alter table customers alter column terms set default '';

-- =====================================================================
-- Phase 3, part 2: bank deposits (2026-11-27, Moiz approved the pictures)
-- Cash and check payments wait for the bank until they go in a deposit (the bag taken to the bank). A post-dated check
-- joins "Take to the bank" on its date; putting it in a deposit is what counts it. A deposit is Made, then Confirmed
-- (seen on the bank statement), or Undone by a manager before that (its payments wait again). A check that comes back
-- from the bank is voided with the reason and flagged on the deposit it was in. Card and bank transfer payments reach
-- the bank by themselves and never go in a deposit.
-- =====================================================================
alter table companies add column if not exists next_deposit int not null default 1001;

create table if not exists deposits (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  number int not null,
  made_on date not null default current_date,
  status text not null default 'made' check (status in ('made','confirmed','undone')),
  cash numeric(12,2) not null default 0,
  checks numeric(12,2) not null default 0,
  total numeric(12,2) not null default 0,
  n_checks int not null default 0,
  bank_ref text not null default '',
  held_ids uuid[] not null default '{}',      -- post-dated checks this deposit counted (put back to waiting on undo)
  by_name text not null default '',
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  confirmed_by text not null default '',
  undone_at timestamptz,
  undone_by text not null default '',
  unique (company_id, number)
);
create index if not exists deposits_company on deposits(company_id, made_on desc);
alter table deposits enable row level security;
revoke all on deposits from anon, authenticated;

alter table payments add column if not exists deposit_id uuid references deposits(id);
alter table payments add column if not exists bounced boolean not null default false;
create index if not exists payments_bank on payments(company_id) where deposit_id is null and method in ('cash','check');

create or replace function _pay_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(p) - 'company_id' || jsonb_build_object(
    'customer', jsonb_build_object('id', c.id, 'name', c.name, 'store_no', c.store_no, 'city', c.city),
    'deposit', (select jsonb_build_object('id', d.id, 'number', d.number, 'made_on', d.made_on, 'status', d.status, 'by', d.by_name) from deposits d where d.id = p.deposit_id),
    'applied', coalesce((select jsonb_agg(jsonb_build_object('to', a.to_sale, 'number', s.number, 'amount', a.amount, 'from_sale', a.from_sale,
        'from_number', f.number) order by a.id)
      from pay_applies a left join sales s on s.id = a.to_sale left join sales f on f.id = a.from_sale where a.from_pay = p.id or a.pay_event = p.id), '[]'::jsonb))
  from payments p join customers c on c.id = p.customer_id where p.id = p_id $$;

-- What can go in a deposit now: cash and checks not in one, counted (or a post-dated check whose date has come).
create or replace function _bank_ok(p payments) returns boolean language sql stable as $$
  select p.deposit_id is null and p.method in ('cash','check') and p.amount > 0
    and (p.status = 'posted' or (p.status = 'held' and p.check_date <= current_date)) $$;

create or replace function bank_todo(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  return coalesce((select jsonb_agg(_pay_json(p.id) order by p.received, p.number) from payments p
    where p.company_id = p_company and _bank_ok(p)), '[]'::jsonb);
end $$;

create or replace function _dep_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(d) - 'company_id' - 'held_ids' || jsonb_build_object(
    'came_back', coalesce((select sum(amount) from payments where deposit_id = d.id and bounced), 0),
    'payments', coalesce((select jsonb_agg(_pay_json(p.id) order by p.method desc, p.received, p.number) from payments p where p.deposit_id = d.id), '[]'::jsonb))
  from deposits d where d.id = p_id $$;

-- Make a deposit. p = {ids: [payment id], made_on?}
create or replace function deposit_make(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare who text := _my_name(p_company); ids uuid[]; x payments; did uuid; num int; c numeric := 0; k numeric := 0; nk int := 0; held uuid[] := '{}';
  md date := coalesce(nullif(p->>'made_on','')::date, current_date);
begin
  perform _need(p_company, 'staff');
  select coalesce(array_agg(distinct v::uuid), '{}') into ids from jsonb_array_elements_text(coalesce(p->'ids','[]'::jsonb)) v;
  if cardinality(ids) = 0 then raise exception 'tick what goes in the deposit'; end if;
  if md > current_date then raise exception 'the deposit can''t be dated in the future'; end if;
  for x in select * from payments where id = any(ids) for update loop
    if x.company_id <> p_company then raise exception 'payment not found'; end if;
    if not _bank_ok(x) then raise exception 'payment % can''t go in a deposit any more', x.number; end if;
    if x.method = 'cash' then c := c + x.amount; else k := k + x.amount; nk := nk + 1; end if;
    if x.status = 'held' then held := held || x.id; end if;
  end loop;
  if (select count(*) from payments where id = any(ids)) <> cardinality(ids) then raise exception 'payment not found'; end if;
  update companies set next_deposit = next_deposit + 1 where id = p_company returning next_deposit - 1 into num;
  insert into deposits(company_id, number, made_on, cash, checks, total, n_checks, held_ids, by_name)
    values (p_company, num, md, c, k, c + k, nk, held, who) returning id into did;
  update payments set deposit_id = did where id = any(ids);
  update payments set status = 'posted', deposited_at = now(), deposited_by = who where id = any(held);
  perform _log(p_company, 'deposit made', jsonb_build_object('deposit', did, 'number', num, 'cash', c, 'checks', k, 'total', c + k, 'payments', cardinality(ids)));
  return _dep_json(did);
end $$;

-- Deposits made between two dates, newest first; plus every deposit still waiting for the bank.
create or replace function deposits_list(p_company uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  if p_from is null or p_to is null or p_to < p_from then raise exception 'pick the dates'; end if;
  return jsonb_build_object(
    'rows', coalesce((select jsonb_agg(_dep_json(id) order by made_on desc, number desc) from deposits where company_id = p_company and made_on between p_from and p_to), '[]'::jsonb),
    'waiting', coalesce((select jsonb_agg(_dep_json(id) order by made_on, number) from deposits where company_id = p_company and status = 'made'), '[]'::jsonb));
end $$;

-- p = {action: 'ref', bank_ref} (staff) · {action: 'confirm' | 'unconfirm' | 'undo'} (managers)
create or replace function deposit_set(p_company uuid, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d deposits; who text := _my_name(p_company); act text := coalesce(p->>'action','');
begin
  perform _need(p_company, case when act = 'ref' then 'staff' else 'manager' end);
  select * into d from deposits where id = p_id and company_id = p_company for update;
  if d.id is null then raise exception 'deposit not found'; end if;
  if act = 'ref' then
    if d.status = 'undone' then raise exception 'this deposit was undone'; end if;
    update deposits set bank_ref = left(trim(coalesce(p->>'bank_ref','')), 40) where id = d.id;
  elsif act = 'confirm' then
    if d.status <> 'made' then raise exception 'only a deposit waiting for the bank can be confirmed'; end if;
    update deposits set status = 'confirmed', confirmed_at = now(), confirmed_by = who where id = d.id;
    perform _log(p_company, 'deposit confirmed', jsonb_build_object('deposit', d.id, 'number', d.number, 'total', d.total));
  elsif act = 'unconfirm' then
    if d.status <> 'confirmed' then raise exception 'this deposit isn''t confirmed'; end if;
    update deposits set status = 'made', confirmed_at = null, confirmed_by = '' where id = d.id;
    perform _log(p_company, 'deposit not confirmed after all', jsonb_build_object('deposit', d.id, 'number', d.number));
  elsif act = 'undo' then
    if d.status <> 'made' then raise exception 'only a deposit waiting for the bank can be undone'; end if;
    if exists (select 1 from payments where deposit_id = d.id and bounced) then raise exception 'a check in this deposit came back; it can''t be undone'; end if;
    update payments set status = 'held', deposited_at = null, deposited_by = '' where id = any(d.held_ids) and status = 'posted';
    update payments set deposit_id = null where deposit_id = d.id;
    update deposits set status = 'undone', undone_at = now(), undone_by = who where id = d.id;
    perform _log(p_company, 'deposit undone', jsonb_build_object('deposit', d.id, 'number', d.number, 'total', d.total));
  else raise exception 'unknown action'; end if;
  return _dep_json(d.id);
end $$;

-- A check that came back from the bank: void with the reason; what it paid is owed again; its deposit shows it.
create or replace function payment_returned(p_company uuid, p_id uuid, p_why text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x payments; who text := _my_name(p_company); dn int;
begin
  perform _need(p_company, 'manager');
  select * into x from payments where id = p_id and company_id = p_company for update;
  if x.id is null then raise exception 'payment not found'; end if;
  if x.method <> 'check' or x.status <> 'posted' or x.deposit_id is null then raise exception 'only a check in a deposit can come back'; end if;
  if length(trim(coalesce(p_why,''))) = 0 then raise exception 'say why it came back'; end if;
  update payments set status = 'void', bounced = true, void_at = now(), void_by = who, void_why = 'Check came back: ' || left(trim(p_why), 180) where id = x.id;
  delete from pay_applies where pay_event = x.id and from_pay is distinct from x.id;
  select number into dn from deposits where id = x.deposit_id;
  perform _log(p_company, 'check came back', jsonb_build_object('payment', x.id, 'number', x.number, 'customer', x.customer_id, 'amount', x.amount, 'deposit', dn, 'why', trim(p_why)));
  return _pay_json(x.id);
end $$;

-- A payment in a deposit isn't voided by hand: undo the deposit first, or mark the check came back.
create or replace function payment_void(p_company uuid, p_id uuid, p_why text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x payments; who text := _my_name(p_company); dn int;
begin
  perform _need(p_company, 'manager');
  select * into x from payments where id = p_id and company_id = p_company for update;
  if x.id is null then raise exception 'payment not found'; end if;
  if x.status = 'void' then raise exception 'this is already void'; end if;
  if x.deposit_id is not null then
    select number into dn from deposits where id = x.deposit_id;
    raise exception 'it''s in deposit #%: undo the deposit first%', dn, case when x.method = 'check' then ', or mark that the check came back' else '' end;
  end if;
  if length(trim(coalesce(p_why,''))) = 0 then raise exception 'say why it''s void'; end if;
  update payments set status = 'void', void_at = now(), void_by = who, void_why = left(trim(p_why), 200) where id = x.id;
  delete from pay_applies where pay_event = x.id and from_pay is distinct from x.id;
  perform _log(p_company, 'payment voided', jsonb_build_object('payment', x.id, 'number', x.number, 'customer', x.customer_id, 'amount', x.amount, 'why', trim(p_why)));
  return _pay_json(x.id);
end $$;

revoke execute on function _bank_ok(payments), _dep_json(uuid) from public, anon, authenticated;
revoke execute on function bank_todo(uuid), deposit_make(uuid,jsonb), deposits_list(uuid,date,date), deposit_set(uuid,uuid,jsonb), payment_returned(uuid,uuid,text) from public, anon;
grant execute on function bank_todo(uuid), deposit_make(uuid,jsonb), deposits_list(uuid,date,date), deposit_set(uuid,uuid,jsonb), payment_returned(uuid,uuid,text) to authenticated;

-- =====================================================================
-- Phase 3, part 3: Who owes me, email all statements, monthly statements by themselves, payment receipts (2026-11-27)
-- Settings: stmt {auto, day 1|2|3|5, who owe|all, copy, note, last 'YYYY-MM', lastrun} (owners only),
--           rcpt {after ask|print|email|both|none}; a store can have its own receipt choice (customers.gets.receipt).
-- Monthly statements: a daily job (pg_cron, where the database has it) posts {job:'statements', key} to the website,
-- which asks stmt_auto_due(key) for the companies whose day has come and emails last month's statements.
-- =====================================================================
create or replace function company_settings_set(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s jsonb := '{}'::jsonb; before jsonb; st text; ks jsonb; r text := _need(p_company, 'manager');
begin
  select settings into before from companies where id = p_company;
  if p ? 'lic_mode' then
    if p->>'lic_mode' not in ('warn','ask','off') then raise exception 'pick only warn, ask for a manager''s OK, or don''t warn at the Counter'; end if;
    if p->>'lic_mode' = 'off' and r <> 'owner' then raise exception 'only owners can turn off the warning at the Counter'; end if;
    s := s || jsonb_build_object('lic_mode', p->>'lic_mode'); end if;
  if p ? 'lic_need' then
    if jsonb_typeof(p->'lic_need') <> 'object' then raise exception 'pick licenses for each state'; end if;
    for st, ks in select * from jsonb_each(p->'lic_need') loop
      if not exists (select 1 from company_states where company_id = p_company and state = st) then raise exception 'you don''t sell in %', st; end if;
      if jsonb_typeof(ks) <> 'array' or exists (select 1 from jsonb_array_elements_text(ks) k where k not in ('resale','location','tobacco','vapor','hemp','beer'))
        then raise exception 'pick licenses from the list'; end if;
    end loop;
    s := s || jsonb_build_object('lic_need', p->'lic_need'); end if;
  if p ? 'remind_days' then
    if (p->>'remind_days')::int not between 0 and 120 then raise exception 'reminders can be 0 to 120 days ahead'; end if;
    s := s || jsonb_build_object('remind_days', (p->>'remind_days')::int); end if;
  if p ? 'default_level' then
    if not exists (select 1 from price_levels where company_id = p_company and n = (p->>'default_level')::int) then raise exception 'pick a price level'; end if;
    s := s || jsonb_build_object('default_level', (p->>'default_level')::int); end if;
  if p ? 'inv' then
    if jsonb_typeof(p->'inv') <> 'object' then raise exception 'invoice settings look wrong'; end if;
    if length(coalesce(p->'inv'->>'lic','')) > 600 or length(coalesce(p->'inv'->>'footer','')) > 600 or length(coalesce(p->'inv'->>'tax_text','')) > 120
      then raise exception 'that text is too long for the invoice'; end if;
    if coalesce((p->'inv'->>'copies')::int, 1) not between 1 and 5 then raise exception 'print 1 to 5 copies'; end if;
    s := s || jsonb_build_object('inv', (select jsonb_object_agg(k, v) from jsonb_each(p->'inv') x(k, v)
      where k in ('lic','msa','photos','barcodes','owes','sign','tax_line','tax_text','footer','after','copies'))); end if;
  if p ? 'stmt' then
    if r <> 'owner' then raise exception 'only owners can change monthly statements'; end if;
    if jsonb_typeof(p->'stmt') <> 'object' then raise exception 'statement settings look wrong'; end if;
    if coalesce((p->'stmt'->>'day')::int, 1) not in (1,2,3,5) then raise exception 'send on the 1st, 2nd, 3rd or 5th'; end if;
    if coalesce(p->'stmt'->>'who','owe') not in ('owe','all') then raise exception 'pick who gets statements'; end if;
    if length(coalesce(p->'stmt'->>'note','')) > 300 then raise exception 'the note is too long'; end if;
    s := s || jsonb_build_object('stmt', coalesce(before->'stmt','{}'::jsonb) || (select jsonb_object_agg(k, v) from jsonb_each(p->'stmt') x(k, v) where k in ('auto','day','who','copy','note'))); end if;
  if p ? 'rcpt' then
    if coalesce(p->'rcpt'->>'after','print') not in ('ask','print','email','both','none') then raise exception 'pick what happens after a payment'; end if;
    s := s || jsonb_build_object('rcpt', jsonb_build_object('after', coalesce(p->'rcpt'->>'after','print'))); end if;
  if p ? 'keep_back' then
    if r <> 'owner' then raise exception 'only owners can turn Kept back on or off'; end if;
    if jsonb_typeof(p->'keep_back') <> 'boolean' then raise exception 'turn Kept back on or off'; end if;
    s := s || jsonb_build_object('keep_back', p->'keep_back'); end if;
  if p ? 'stock' then
    if r <> 'owner' then raise exception 'only owners can change what the ordering app shows'; end if;
    if coalesce((p->'stock'->>'low')::int, 5) not between 0 and 999 then raise exception 'low can be 0 to 999'; end if;
    s := s || jsonb_build_object('stock', coalesce(before->'stock','{}'::jsonb) || (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(p->'stock') x(k, v) where k in ('exact','low','no_adds'))); end if;
  if p ? 'rewards' then
    if r <> 'owner' then raise exception 'only owners can change rewards'; end if;
    s := s || jsonb_build_object('rewards', _rewards_ok(p->'rewards') || jsonb_strip_nulls(jsonb_build_object('lastrun', before->'rewards'->'lastrun'))); end if;
  if p ? 'app' then
    if r <> 'owner' then raise exception 'only owners can change how the ordering app looks'; end if;
    if coalesce(p->'app'->>'color','') !~ '^(#[0-9A-Fa-f]{6})?$' then raise exception 'pick a color'; end if;
    s := s || jsonb_build_object('app', coalesce(before->'app','{}'::jsonb) || (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(p->'app') x(k, v) where k in ('color','logo'))); end if;
  update companies set settings = settings || s where id = p_company;
  perform _log(p_company, 'settings changed', jsonb_build_object('before', before, 'after', s));
  return _company_json(p_company);
end $$;

create or replace function customer_put(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cid uuid := nullif(p->>'id','')::uuid; before jsonb; e text; e2 text; lv int; isnew boolean := cid is null;
begin
  perform _need(p_company, 'manager');
  perform _levels_ensure(p_company);
  if (isnew or p ? 'name') and length(trim(coalesce(p->>'name',''))) = 0 then raise exception 'type the customer''s name'; end if;
  e := lower(trim(coalesce(p->>'email','')));
  if e <> '' and e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'the email doesn''t look right'; end if;
  e2 := lower(trim(coalesce(p->>'edi_email','')));
  if e2 <> '' and e2 !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'the EDI email doesn''t look right'; end if;
  if regexp_replace(coalesce(p->>'acct_no',''), '\s', '', 'g') !~ '^[0-9]{0,6}$' then raise exception 'the customer # for the EDI file is numbers only, at most 6'; end if;
  if p ? 'level' then lv := (p->>'level')::int;
    if not exists (select 1 from price_levels where company_id = p_company and n = lv) then raise exception 'pick a price level'; end if; end if;
  if _num(p->'credit_limit') < 0 then raise exception 'the credit limit can''t be below zero'; end if;
  if isnew then
    insert into customers(company_id, name, level) values (p_company, trim(p->>'name'),
      coalesce(lv, (select (settings->>'default_level')::int from companies where id = p_company), (select min(n) from price_levels where company_id = p_company)))
      returning id into cid;
  else
    if not exists (select 1 from customers where id = cid and company_id = p_company) then raise exception 'customer not found'; end if;
    before := _cust_json(cid) - 'licenses';
  end if;
  update customers set
    name = case when p ? 'name' then trim(p->>'name') else name end,
    store_no = case when p ? 'store_no' then trim(coalesce(p->>'store_no','')) else store_no end,
    phone = case when p ? 'phone' then trim(coalesce(p->>'phone','')) else phone end,
    email = case when p ? 'email' then e else email end,
    addr = case when p ? 'addr' then trim(coalesce(p->>'addr','')) else addr end,
    city = case when p ? 'city' then trim(coalesce(p->>'city','')) else city end,
    state = case when p ? 'state' then coalesce(_clean_state(p->>'state'),'') else state end,
    zip = case when p ? 'zip' then trim(coalesce(p->>'zip','')) else zip end,
    contacts = case when p ? 'contacts' then coalesce((select jsonb_agg(jsonb_build_object('name', trim(coalesce(x->>'name','')), 'role', trim(coalesce(x->>'role','')), 'phone', trim(coalesce(x->>'phone',''))))
      from jsonb_array_elements(p->'contacts') x where trim(coalesce(x->>'name','') || coalesce(x->>'phone','')) <> ''), '[]'::jsonb) else contacts end,
    level = coalesce(lv, level),
    terms = case when p ? 'terms' then p->>'terms' else terms end,
    credit_limit = case when p ? 'credit_limit' then _num(p->'credit_limit') else credit_limit end,
    tobacco = case when p ? 'tobacco' then (p->>'tobacco')::boolean else tobacco end,
    delivery = case when p ? 'delivery' then trim(coalesce(p->>'delivery','')) else delivery end,
    route = case when p ? 'route' then trim(coalesce(p->>'route','')) else route end,
    rep = case when p ? 'rep' then trim(coalesce(p->>'rep','')) else rep end,
    ship_to = case when p ? 'ship_to' then trim(coalesce(p->>'ship_to','')) else ship_to end,
    edi_email = case when p ? 'edi_email' then e2 else edi_email end,
    acct_no = case when p ? 'acct_no' then regexp_replace(coalesce(p->>'acct_no',''), '\s', '', 'g') else acct_no end,
    gets = case when p ? 'gets' then coalesce((select jsonb_object_agg(k, (v)::boolean) from jsonb_each_text(p->'gets') x(k, v) where k in ('print','email','edi') and v in ('true','false')), '{}'::jsonb)
      || case when p->'gets'->>'receipt' in ('print','email','both','none') then jsonb_build_object('receipt', p->'gets'->>'receipt') else '{}'::jsonb end else gets end,
    since = case when p ? 'since' then nullif(p->>'since','')::date else since end,
    active = case when p ? 'active' then (p->>'active')::boolean else active end,
    updated_at = now()
  where id = cid;
  perform _opening_put(p_company, cid, p);
  perform _log(p_company, case when isnew then 'customer added' else 'customer changed' end,
    jsonb_build_object('customer', cid, 'name', (select name from customers where id = cid), 'before', before));
  return customer_get(p_company, cid);
end $$;

alter table payments add column if not exists sends jsonb not null default '[]'::jsonb;

-- One customer's Invoices & payments between two dates (no permission check: callers check).
create or replace function _acct_json(p_customer uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c customers; bef numeric; rows jsonb; pays jsonb;
begin
  select * into c from customers where id = p_customer;
  select coalesce(c.opening, 0) + coalesce(sum(total), 0) into bef from sales where customer_id = c.id and status = 'posted' and invoice_date < p_from;
  bef := bef - coalesce((select sum(amount) from payments where customer_id = c.id and status = 'posted' and received < p_from), 0);
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'status', status, 'number', number, 'date', invoice_date, 'total', total,
      'units', units, 'lines', jsonb_array_length(lines), 'by', posted_by, 'void_at', void_at, 'void_by', void_by, 'void_why', void_why)
      order by invoice_date, number), '[]'::jsonb) into rows
    from sales where customer_id = c.id and status in ('posted','void') and invoice_date between p_from and p_to;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', 'payment', 'status', status, 'number', number, 'date', received, 'total', -amount,
      'method', method, 'check_no', check_no, 'check_date', check_date, 'by', by_name, 'void_at', void_at, 'void_by', void_by, 'void_why', void_why, 'note', note)
      order by received, number), '[]'::jsonb) into pays
    from payments where customer_id = c.id and received between p_from and p_to;
  return jsonb_build_object('before', round(bef, 2), 'opening', coalesce(c.opening, 0), 'rows', rows, 'payments', pays, 'open', _open_items(c.id, current_date));
end $$;

create or replace function customer_account(p_company uuid, p_customer uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  if not exists (select 1 from customers where id = p_customer and company_id = p_company) then raise exception 'customer not found'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'pick the dates'; end if;
  if p_to - p_from > 800 then raise exception 'pick up to two years at a time'; end if;
  return _acct_json(p_customer, p_from, p_to);
end $$;

-- Who owes me: every store with what it owes, split by how late, its last payment and last statement.
create or replace function owes_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c customers; o jsonb; owes numeric; rows jsonb := '[]'::jsonb;
begin
  perform _need(p_company, 'staff');
  for c in select * from customers where company_id = p_company and active order by name loop
    o := _open_items(c.id, current_date);
    owes := round(c.opening + coalesce((select sum(total) from sales where customer_id = c.id and status = 'posted'), 0)
      - coalesce((select sum(amount) from payments where customer_id = c.id and status = 'posted'), 0), 2);
    rows := rows || jsonb_build_array(jsonb_build_object('id', c.id, 'name', c.name, 'store_no', c.store_no, 'city', c.city, 'terms', c.terms,
      'email', c.email, 'owes', owes, 'aging', o->'aging', 'past_due', o->'past_due', 'store_credit', o->'store_credit', 'held', o->'held',
      'last_pay', (select jsonb_build_object('date', received, 'amount', amount) from payments where customer_id = c.id and status = 'posted' order by received desc, number desc limit 1),
      'last_stmt', (select jsonb_build_object('at', at, 'ok', what = 'statement emailed') from change_log
        where company_id = p_company and what in ('statement emailed','statement email failed') and detail->>'customer' = c.id::text order by at desc limit 1)));
  end loop;
  return rows;
end $$;

-- Statements for many stores at once: who = 'owe' (owes something now) or 'all' (owes or had activity in the dates).
create or replace function _stmt_rows(p_company uuid, p_from date, p_to date, p_who text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c customers; a jsonb; owes numeric; rows jsonb := '[]'::jsonb;
begin
  for c in select * from customers where company_id = p_company and active order by name loop
    owes := round(c.opening + coalesce((select sum(total) from sales where customer_id = c.id and status = 'posted'), 0)
      - coalesce((select sum(amount) from payments where customer_id = c.id and status = 'posted'), 0), 2);
    if p_who = 'owe' and owes <= 0.004 then continue; end if;
    a := _acct_json(c.id, p_from, p_to);
    if p_who = 'all' and abs(owes) <= 0.004 and jsonb_array_length(a->'rows') = 0 and jsonb_array_length(a->'payments') = 0 then continue; end if;
    rows := rows || jsonb_build_array(jsonb_build_object('cust', _cust_json(c.id), 'acct', a));
  end loop;
  return rows;
end $$;

create or replace function stmt_batch(p_company uuid, p_from date, p_to date, p_who text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'manager');
  if p_from is null or p_to is null or p_to < p_from then raise exception 'pick the dates'; end if;
  if p_to - p_from > 800 then raise exception 'pick up to two years at a time'; end if;
  if coalesce(p_who,'') not in ('owe','all') then raise exception 'pick who gets statements'; end if;
  return jsonb_build_object('company', _company_json(p_company), 'rows', _stmt_rows(p_company, p_from, p_to, p_who));
end $$;

-- ----- monthly statements by themselves -----
create table if not exists job_keys (name text primary key, key text not null, url text not null default '');
alter table job_keys enable row level security;
revoke all on job_keys from anon, authenticated;
insert into job_keys(name, key) values ('cron', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')) on conflict do nothing;

create or replace function _ny_today() returns date language sql stable as $$ select (now() at time zone 'America/New_York')::date $$;

-- The website relays the database's own key; the database says which companies' day has come and claims them.
create or replace function stmt_auto_due(p_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t date := _ny_today(); f date := (date_trunc('month', _ny_today()) - interval '1 month')::date; l date := (date_trunc('month', _ny_today()) - interval '1 day')::date;
  co record; out jsonb := '[]'::jsonb; st jsonb;
begin
  if p_key is null or not exists (select 1 from job_keys where name = 'cron' and key = p_key) then raise exception 'not allowed'; end if;
  for co in select * from companies where coalesce(settings->'stmt'->>'auto','false') = 'true'
      and extract(day from t) >= coalesce((settings->'stmt'->>'day')::int, 1)
      and coalesce(settings->'stmt'->>'last','') <> to_char(t, 'YYYY-MM') for update loop
    st := co.settings->'stmt';
    update companies set settings = jsonb_set(settings, '{stmt,last}', to_jsonb(to_char(t, 'YYYY-MM'))) where id = co.id;
    out := out || jsonb_build_array(jsonb_build_object('company', _company_json(co.id), 'from', f, 'to', l, 'copy', coalesce((st->>'copy')::boolean, false),
      'note', coalesce(st->>'note',''), 'rows', _stmt_rows(co.id, f, l, coalesce(st->>'who','owe'))));
  end loop;
  return out;
end $$;

-- What the monthly run sent: each store's line in History, and the totals for Settings.
create or replace function stmt_auto_done(p_key text, p_company uuid, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare x jsonb;
begin
  if p_key is null or not exists (select 1 from job_keys where name = 'cron' and key = p_key) then raise exception 'not allowed'; end if;
  for x in select * from jsonb_array_elements(coalesce(p->'sent','[]'::jsonb)) loop
    insert into change_log(company_id, by_user, by_name, what, detail) values (p_company, null, 'StoreOwl (monthly statements)',
      case when coalesce((x->>'ok')::boolean, false) then 'statement emailed' else 'statement email failed' end,
      jsonb_build_object('customer', x->>'customer', 'to', x->>'to', 'from', p->>'from', 'upto', p->>'to', 'err', nullif(x->>'err',''), 'auto', true));
  end loop;
  update companies set settings = jsonb_set(settings, '{stmt,lastrun}', jsonb_build_object('at', now(), 'sent', (select count(*) from jsonb_array_elements(coalesce(p->'sent','[]'::jsonb)) y where (y->>'ok')::boolean),
    'noemail', (select count(*) from jsonb_array_elements(coalesce(p->'sent','[]'::jsonb)) y where coalesce(y->>'to','') = ''),
    'failed', (select count(*) from jsonb_array_elements(coalesce(p->'sent','[]'::jsonb)) y where not coalesce((y->>'ok')::boolean, false) and coalesce(y->>'to','') <> '')))
    where id = p_company;
end $$;

-- ----- payment receipts -----
create or replace function payment_receipt(p_company uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x payments;
begin
  perform _need(p_company, 'staff');
  select * into x from payments where id = p_id and company_id = p_company;
  if x.id is null then raise exception 'payment not found'; end if;
  return jsonb_build_object('pay', _pay_json(x.id), 'customer', _cust_json(x.customer_id), 'company', _company_json(p_company));
end $$;

create or replace function receipt_sent(p_company uuid, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare who text := _my_name(p_company);
begin
  perform _need(p_company, 'staff');
  if not exists (select 1 from payments where id = p_id and company_id = p_company) then raise exception 'payment not found'; end if;
  update payments set sends = sends || jsonb_build_array(jsonb_build_object('kind', coalesce(p->>'kind','email'), 'to', p->>'to', 'ok', coalesce((p->>'ok')::boolean, true),
    'err', nullif(p->>'err',''), 'at', now(), 'by', who)) where id = p_id;
  perform _log(p_company, case when coalesce((p->>'ok')::boolean, true) then 'receipt sent' else 'receipt email failed' end,
    jsonb_build_object('payment', p_id, 'kind', p->>'kind', 'to', p->>'to', 'err', nullif(p->>'err','')));
  return _pay_json(p_id);
end $$;

revoke execute on function _acct_json(uuid,date,date), _stmt_rows(uuid,date,date,text) from public, anon, authenticated;
revoke execute on function owes_list(uuid), stmt_batch(uuid,date,date,text), payment_receipt(uuid,uuid), receipt_sent(uuid,uuid,jsonb) from public, anon;
grant execute on function owes_list(uuid), stmt_batch(uuid,date,date,text), payment_receipt(uuid,uuid), receipt_sent(uuid,uuid,jsonb) to authenticated;
revoke execute on function stmt_auto_due(text), stmt_auto_done(text,uuid,jsonb) from public;
grant execute on function stmt_auto_due(text), stmt_auto_done(text,uuid,jsonb) to anon, authenticated;

-- The daily job (only where the database has pg_cron and pg_net, and job_keys.url is set to the app's address).
do $do$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('storeowl-statements', '0 13 * * *', $c$
      select net.http_post(url := k.url || '/api/send', body := jsonb_build_object('job', 'statements', 'key', k.key),
        headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 60000) from job_keys k where k.name = 'cron' and k.url <> '' $c$);
  end if;
end $do$;


-- =====================================================================
-- Phase 4, part 1 (2026-11-27): "You sell it" per size + more than one barcode per size.
-- A size with sells = false (usually the single pack) is there only so the EDI file can send the store's barcode:
-- it is never sold, received or shown as a unit, needs no price or cost, and scanning its barcode means the item's
-- main size you sell (the app adds that, with a note). Extra barcodes (packaging changes) live in size_upcs;
-- a barcode is unique per company across item_sizes.upc and size_upcs.
-- =====================================================================
alter table item_sizes add column if not exists sells boolean not null default true;
create table if not exists size_upcs (
  company_id uuid not null references companies(id) on delete cascade,
  upc text not null check (upc ~ '^[0-9]{6,14}$'),
  size_id uuid not null references item_sizes(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (company_id, upc)
);
create index if not exists size_upcs_size on size_upcs(size_id);
alter table size_upcs enable row level security;

-- The item a barcode is already on (main or extra barcode), leaving out one item; null when free.
create or replace function _upc_owner(p_company uuid, p_upc text, p_except uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select i.name from item_sizes z join items i on i.id = z.item_id where z.company_id = p_company and z.upc = p_upc and z.item_id is distinct from p_except limit 1),
    (select i.name from size_upcs x join item_sizes z on z.id = x.size_id join items i on i.id = z.item_id
      where x.company_id = p_company and x.upc = p_upc and z.item_id is distinct from p_except limit 1)) $$;

create or replace function _item_json(p_id uuid, p_cost boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', i.id, 'name', i.name, 'item_no', i.item_no, 'category', i.category, 'nacs', i.nacs,
    'vendor', i.vendor, 'unit', i.unit, 'ml', i.ml, 'oz', i.oz, 'age', i.age, 'active', i.active, 'updated_at', i.updated_at,
    'cost_hidden', not p_cost, 'photo', i.photo, 'break_group', i.break_group,
    'sizes', coalesce((select jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'n', z.n, 'upc', z.upc,
      'cost', case when p_cost then z.cost end, 'prices', z.prices, 'breaks', z.breaks, 'sells', z.sells,
      'upcs', coalesce((select jsonb_agg(x.upc order by x.added_at) from size_upcs x where x.size_id = z.id), '[]'::jsonb)) order by z.pos, z.n) from item_sizes z where z.item_id = i.id), '[]'::jsonb))
  from items i where i.id = p_id $$;

create or replace function item_put(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x text; iid uuid; z jsonb; v_pos int := 0; keep uuid[] := '{}'; u text; other text; zid uuid; before jsonb; isnew boolean;
begin
  perform _need(p_company, 'manager');
  if length(trim(coalesce(p->>'name',''))) = 0 then raise exception 'type the item name'; end if;
  if jsonb_array_length(coalesce(p->'sizes','[]'::jsonb)) = 0 then raise exception 'add at least one size'; end if;
  iid := nullif(p->>'id','')::uuid;
  isnew := iid is null;
  if not isnew then
    if not exists (select 1 from items where id = iid and company_id = p_company) then raise exception 'item not found'; end if;
    before := _item_json(iid, true);
    update items set name = trim(p->>'name'), item_no = trim(coalesce(p->>'item_no','')), category = coalesce(nullif(p->>'category',''),'other'),
      nacs = trim(coalesce(p->>'nacs','')), vendor = trim(coalesce(p->>'vendor','')), unit = coalesce(nullif(trim(p->>'unit'),''),'each'),
      ml = _num(p->'ml'), oz = _num(p->'oz'), age = coalesce((p->>'age')::int, 0), active = coalesce((p->>'active')::boolean, true),
      break_group = left(trim(coalesce(p->>'break_group','')), 60), updated_at = now() where id = iid;
  else
    insert into items(company_id, name, item_no, category, nacs, vendor, unit, ml, oz, age, break_group)
      values (p_company, trim(p->>'name'), trim(coalesce(p->>'item_no','')), coalesce(nullif(p->>'category',''),'other'), trim(coalesce(p->>'nacs','')),
        trim(coalesce(p->>'vendor','')), coalesce(nullif(trim(p->>'unit'),''),'each'), _num(p->'ml'), _num(p->'oz'), coalesce((p->>'age')::int, 0), left(trim(coalesce(p->>'break_group','')), 60))
      returning id into iid;
  end if;
  for z in select * from jsonb_array_elements(p->'sizes') loop
    if nullif(z->>'id','') is not null then keep := keep || (z->>'id')::uuid; end if;
    u := regexp_replace(coalesce(z->>'upc',''), '\D', '', 'g');
    if length(trim(coalesce(z->>'name',''))) = 0 then raise exception 'every size needs a name, like Carton or Box'; end if;
    if coalesce((z->>'n')::int, 0) < 1 then raise exception 'how many in a %? Type a whole number, 1 or more', z->>'name'; end if;
    if u <> '' and length(u) not between 6 and 14 then raise exception 'the UPC on % should be 6 to 14 digits', z->>'name'; end if;
    perform _breaks_clean(z->'breaks', z->>'name');
    if u <> '' then
      other := _upc_owner(p_company, u, iid);
      if other is not null then raise exception 'UPC % is already on %', u, other; end if;
    end if;
    for x in select regexp_replace(e, '\D', '', 'g') from jsonb_array_elements_text(coalesce(z->'upcs','[]'::jsonb)) e loop
      if x = '' then continue; end if;
      if length(x) not between 6 and 14 then raise exception 'barcode % should be 6 to 14 digits', x; end if;
      other := _upc_owner(p_company, x, iid);
      if other is not null then raise exception 'barcode % is already on %', x, other; end if;
    end loop;
  end loop;
  with a as (select regexp_replace(coalesce(q->>'upc',''), '\D', '', 'g') bc from jsonb_array_elements(p->'sizes') q
             union all select regexp_replace(e, '\D', '', 'g') from jsonb_array_elements(p->'sizes') q, jsonb_array_elements_text(coalesce(q->'upcs','[]'::jsonb)) e)
  select count(*) - count(distinct a.bc) into v_pos from a where a.bc <> '';
  if v_pos > 0 then raise exception 'the same barcode is typed twice on this item'; end if;
  v_pos := 0;
  if not exists (select 1 from jsonb_array_elements(p->'sizes') q where coalesce((q->>'sells')::boolean, true)) then
    raise exception 'at least one size has to be one you sell'; end if;
  delete from item_sizes where item_id = iid and not (id = any(keep));
  delete from size_upcs where size_id in (select id from item_sizes where item_id = iid);
  update item_sizes set upc = '' where item_id = iid;          -- UPCs go back on below, so two sizes can swap them in one save
  for z in select * from jsonb_array_elements(p->'sizes') loop
    v_pos := v_pos + 1;
    u := regexp_replace(coalesce(z->>'upc',''), '\D', '', 'g');
    zid := nullif(z->>'id','')::uuid;
    if zid is not null and exists (select 1 from item_sizes where id = zid and item_id = iid) then
      update item_sizes set pos = v_pos, name = trim(z->>'name'), n = (z->>'n')::int, sells = coalesce((z->>'sells')::boolean, true), cost = _num(z->'cost'), breaks = _breaks_clean(z->'breaks', z->>'name'),
        prices = coalesce((select jsonb_object_agg(k, _num(v)) from jsonb_each(coalesce(z->'prices','{}'::jsonb)) e(k,v) where _num(v) is not null), '{}'::jsonb)
        where id = zid;
    else
      insert into item_sizes(item_id, company_id, pos, name, n, upc, cost, breaks, prices, sells)
        values (iid, p_company, v_pos, trim(z->>'name'), (z->>'n')::int, '', _num(z->'cost'), _breaks_clean(z->'breaks', z->>'name'),
          coalesce((select jsonb_object_agg(k, _num(v)) from jsonb_each(coalesce(z->'prices','{}'::jsonb)) e(k,v) where _num(v) is not null), '{}'::jsonb), coalesce((z->>'sells')::boolean, true))
        returning id into zid;
    end if;
    update item_sizes set upc = u where id = zid;
    insert into size_upcs(company_id, upc, size_id)
      select p_company, b, zid from (select distinct regexp_replace(e, '\D', '', 'g') b from jsonb_array_elements_text(coalesce(z->'upcs','[]'::jsonb)) e) t
      where b <> '' and b <> u;
  end loop;
  perform _log(p_company, case when isnew then 'item added' else 'item changed' end,
    jsonb_build_object('item', iid, 'name', trim(p->>'name'), 'before', before));
  return _item_json(iid, true);
end $$;

create or replace function _sale_price(p_company uuid, p_level int, p_lines jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb; n_in int; n_ok int; nsell text;
begin
  n_in := jsonb_array_length(coalesce(p_lines, '[]'::jsonb));
  select i.name || ' (' || z.name || ')' into nsell from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) t(x)
    join item_sizes z on z.id = (t.x->>'size_id')::uuid and z.company_id = p_company join items i on i.id = z.item_id
    where not z.sells limit 1;
  if nsell is not null then raise exception '% isn''t a size you sell (it''s only the store''s barcode)', nsell; end if;
  with l as (
    select t.ord, (t.x->>'size_id')::uuid sid,
      greatest(coalesce((t.x->>'ordered')::int, 0), 0) ordered, greatest(coalesce((t.x->>'shipped')::int, 0), 0) shipped
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality t(x, ord)),
  j as (
    select l.*, z.name zname, z.n zn, z.upc, z.prices, z.breaks, i.id iid, i.name iname, i.category, i.unit, i.item_no,
      coalesce((select y.upc from item_sizes y where y.item_id = i.id and y.n = 1 and y.upc <> '' order by y.pos limit 1), '') single_upc,
      case when trim(i.break_group) <> '' then 'g:' || lower(trim(i.break_group)) || '|' || lower(trim(z.name)) else 's:' || z.id::text end gk
    from l join item_sizes z on z.id = l.sid and z.company_id = p_company join items i on i.id = z.item_id),
  g as (select gk, sum(shipped) gq from j group by gk),
  p as (
    select j.*, g.gq, _num(j.prices -> (p_level::text)) price,
      coalesce((select max(_num(b->'off')) from jsonb_array_elements(j.breaks) b where (b->>'min')::int <= g.gq), 0) off
    from j join g using (gk)),
  q as (select p.*, round(p.price - p.off, 2) unit_price from p)
  select jsonb_build_object(
    'lines', coalesce(jsonb_agg(jsonb_build_object('size_id', sid, 'item_id', iid, 'name', iname, 'size', zname, 'n', zn, 'unit_name', unit, 'upc', upc, 'item_no', item_no, 'single_upc', single_upc,
      'category', category, 'ordered', ordered, 'shipped', shipped, 'price', price, 'off', off, 'unit_price', unit_price,
      'total', round(unit_price * shipped, 2), 'group_qty', gq) order by ord), '[]'::jsonb),
    'total', coalesce(sum(round(unit_price * shipped, 2)), 0), 'units', coalesce(sum(shipped), 0), 'n', count(*),
    'noprice', (select iname || ' (' || zname || ')' from q q2 where q2.price is null limit 1))
  into r from q;
  if (r->>'n')::int <> n_in then raise exception 'an item on this sale isn''t in your list any more'; end if;
  if r->>'noprice' is not null then raise exception '% has no price for this customer''s level', r->>'noprice'; end if;
  return r;
end $$;

-- Barcodes to add: a barcode now counts as known when it is a size's extra barcode too, and it can be added to a size
-- that already has one (it becomes an extra barcode).
create or replace function upc_unknown_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'manager');
  return coalesce((select jsonb_agg(jsonb_build_object('upc', u.upc, 'times', u.times, 'first_at', u.first_at, 'last_at', u.last_at, 'last_by', u.last_by,
      'sold_as', u.sold_as, 'sold_as_name', i.name, 'sold_by', u.sold_by) order by u.last_at desc)
    from unknown_upcs u left join items i on i.id = u.sold_as
    where u.company_id = p_company and u.status = 'open' and _upc_owner(p_company, u.upc, null) is null), '[]'::jsonb);
end $$;

create or replace function upc_unknown_done(p_company uuid, p_upc text, p_action text, p_size uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare z item_sizes; nm text;
begin
  perform _need(p_company, 'manager');
  if p_action = 'ignore' then
    update unknown_upcs set status = 'ignored' where company_id = p_company and upc = p_upc;
    perform _log(p_company, 'barcode ignored', jsonb_build_object('upc', p_upc));
    return upc_unknown_list(p_company);
  end if;
  if p_action <> 'add' then raise exception 'unknown action'; end if;
  select * into z from item_sizes where id = p_size and company_id = p_company;
  if z.id is null then raise exception 'pick a size'; end if;
  if _upc_owner(p_company, p_upc, null) is not null then raise exception 'that barcode is already on an item'; end if;
  if z.upc = '' then update item_sizes set upc = p_upc where id = z.id;
  else insert into size_upcs(company_id, upc, size_id) values (p_company, p_upc, z.id); end if;
  update unknown_upcs set status = 'added' where company_id = p_company and upc = p_upc;
  select name into nm from items where id = z.item_id;
  update items set updated_at = now() where id = z.item_id;
  perform _log(p_company, 'barcode added', jsonb_build_object('upc', p_upc, 'item', z.item_id, 'name', nm, 'size', z.name, 'extra', z.upc <> ''));
  return upc_unknown_list(p_company);
end $$;

-- =====================================================================
-- Phase 4, part 2 (2026-11-27): suppliers, receiving supplier invoices, stock.
-- Stock is kept in each item's smallest unit (the pack / can / each) as a list of moves: receiving adds, a posted invoice
-- takes out, a credit memo for a wrong / not-ordered item puts back (damaged and expired don't go back on the shelf),
-- a void puts back what its invoice took out. Moiz (2026-11-27): anyone can receive a delivery into stock, but only an
-- OWNER changes costs and prices — when staff or a manager receives, cost changes wait in "Costs to check" for an owner.
-- =====================================================================
create table if not exists suppliers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  phone text not null default '', email text not null default '', note text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists suppliers_name on suppliers(company_id, lower(trim(name)));
alter table suppliers enable row level security;

-- What StoreOwl learned about a size from a supplier's invoices: their item #, their unit and the last cost.
-- per = how many of the size are in their unit (Case = 10 cartons → per 10).
create table if not exists supplier_items (
  supplier_id uuid not null references suppliers(id) on delete cascade,
  size_id uuid not null references item_sizes(id) on delete cascade,
  company_id uuid not null references companies(id) on delete cascade,
  their_no text not null default '',
  unit text not null default '',
  per int not null default 1 check (per >= 1),
  last_cost numeric(12,4),
  last_at timestamptz not null default now(),
  primary key (supplier_id, size_id)
);
alter table supplier_items enable row level security;

-- One supplier invoice being received. lines = [{size_id, unit, per, qty, cost, their_no}]: qty of their unit,
-- cost = cost of one of their unit. cost_changes = what the costs became (owner) or would become (waiting for an owner).
create table if not exists receivings (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  supplier_id uuid not null references suppliers(id),
  number text not null default '',
  inv_date date not null default current_date,
  inv_total numeric(12,2),
  how text not null default 'typed' check (how in ('typed','photo','email','file','scan')),
  status text not null default 'draft' check (status in ('draft','received','undone','deleted')),
  lines jsonb not null default '[]'::jsonb,
  total numeric(12,2) not null default 0,
  by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  received_at timestamptz, received_by text not null default '',
  costs text not null default 'none' check (costs in ('none','done','waiting','kept')),
  cost_changes jsonb not null default '[]'::jsonb,
  undone_at timestamptz, undone_by text not null default ''
);
create index if not exists receivings_company on receivings(company_id, status, created_at desc);
alter table receivings enable row level security;

create table if not exists stock_moves (
  id bigserial primary key,
  company_id uuid not null references companies(id) on delete cascade,
  item_id uuid not null references items(id) on delete cascade,
  qty numeric(14,3) not null,                   -- in the item's smallest unit, + in / − out
  kind text not null check (kind in ('receive','unreceive','sale','credit','void','count')),
  ref uuid,
  at timestamptz not null default now()
);
create index if not exists stock_moves_item on stock_moves(company_id, item_id);
create index if not exists stock_moves_ref on stock_moves(ref);
alter table stock_moves enable row level security;

-- Sales move stock by themselves when they're posted or voided.
create or replace function _sale_stock() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'posted' and old.status is distinct from 'posted' and old.status is distinct from 'void' then
    insert into stock_moves(company_id, item_id, qty, kind, ref)
      select new.company_id, z.item_id,
        -(l->>'shipped')::numeric * z.n,
        case when new.kind = 'credit' then 'credit' else 'sale' end, new.id
      from jsonb_array_elements(new.lines) l join item_sizes z on z.id = nullif(l->>'size_id','')::uuid
      where coalesce((l->>'other')::boolean, false) = false and coalesce((l->>'shipped')::numeric, 0) <> 0
        and (new.kind = 'invoice' or coalesce(l->>'reason','') in ('wrong','notordered'));
  elsif new.status = 'void' and old.status = 'posted' then
    insert into stock_moves(company_id, item_id, qty, kind, ref)
      select company_id, item_id, -sum(qty), 'void', new.id from stock_moves where ref = new.id and kind in ('sale','credit')
      group by company_id, item_id having sum(qty) <> 0;
  end if;
  return new;
end $$;
drop trigger if exists sales_stock on sales;
create trigger sales_stock after update of status on sales for each row execute function _sale_stock();
create or replace function _sale_stock_ins() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'posted' then
    insert into stock_moves(company_id, item_id, qty, kind, ref)
      select new.company_id, z.item_id, -(l->>'shipped')::numeric * z.n, case when new.kind = 'credit' then 'credit' else 'sale' end, new.id
      from jsonb_array_elements(new.lines) l join item_sizes z on z.id = nullif(l->>'size_id','')::uuid
      where coalesce((l->>'other')::boolean, false) = false and coalesce((l->>'shipped')::numeric, 0) <> 0
        and (new.kind = 'invoice' or coalesce(l->>'reason','') in ('wrong','notordered'));
  end if;
  return new;
end $$;
drop trigger if exists sales_stock_ins on sales;
create trigger sales_stock_ins after insert on sales for each row execute function _sale_stock_ins();

create or replace function suppliers_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'phone', s.phone, 'email', s.email, 'note', s.note,
      'last', (select jsonb_build_object('number', r.number, 'date', r.inv_date) from receivings r
               where r.supplier_id = s.id and r.status = 'received' order by r.inv_date desc, r.received_at desc limit 1),
      'items', (select coalesce(jsonb_agg(jsonb_build_object('size_id', x.size_id, 'their_no', x.their_no, 'unit', x.unit, 'per', x.per,
                 'last_cost', x.last_cost, 'last_at', x.last_at)), '[]'::jsonb) from supplier_items x where x.supplier_id = s.id))
    order by lower(s.name)) from suppliers s where s.company_id = p_company), '[]'::jsonb);
end $$;

-- Add a supplier, or change one. Anyone receiving can add a supplier (they're typing the invoice in front of them).
create or replace function supplier_put(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare sid uuid := nullif(p->>'id','')::uuid; nm text := trim(coalesce(p->>'name',''));
begin
  perform _need(p_company, case when sid is null then 'staff' else 'manager' end);
  if nm = '' then raise exception 'type the supplier''s name'; end if;
  if exists (select 1 from suppliers where company_id = p_company and lower(trim(name)) = lower(nm) and id is distinct from sid) then
    raise exception '% is already a supplier', nm; end if;
  if sid is null then
    insert into suppliers(company_id, name, phone, email, note) values (p_company, nm, trim(coalesce(p->>'phone','')), trim(coalesce(p->>'email','')), trim(coalesce(p->>'note','')))
      returning id into sid;
    perform _log(p_company, 'supplier added', jsonb_build_object('supplier', sid, 'name', nm));
  else
    update suppliers set name = nm, phone = trim(coalesce(p->>'phone','')), email = trim(coalesce(p->>'email','')), note = trim(coalesce(p->>'note',''))
      where id = sid and company_id = p_company;
    if not found then raise exception 'supplier not found'; end if;
    perform _log(p_company, 'supplier changed', jsonb_build_object('supplier', sid, 'name', nm));
  end if;
  return (select x from jsonb_array_elements(suppliers_list(p_company)) x where x->>'id' = sid::text);
end $$;

-- Clean receiving lines: every size must be a size you sell; qty and per whole numbers; cost 0 or more.
create or replace function _recv_lines(p_company uuid, p_lines jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l jsonb; z item_sizes; nm text; out jsonb := '[]'::jsonb; q numeric; per int; c numeric;
begin
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    select * into z from item_sizes where id = nullif(l->>'size_id','')::uuid and company_id = p_company;
    if z.id is null then raise exception 'an item on this invoice isn''t in your list any more'; end if;
    select name into nm from items where id = z.item_id;
    if not z.sells then raise exception '% (%) isn''t a size you sell — receive it as the size you sell', nm, z.name; end if;
    q := _num(l->'qty'); per := coalesce((l->>'per')::int, 1); c := _num(l->'cost');
    if q is null or q <> trunc(q) or q < 0 then raise exception 'how many % came? Type a whole number', nm; end if;
    if per < 1 then raise exception 'the unit for % holds at least 1', nm; end if;
    if c is not null and c < 0 then raise exception 'the cost of % can''t be below 0', nm; end if;
    out := out || jsonb_build_object('size_id', z.id, 'item_id', z.item_id, 'name', nm, 'size', z.name, 'n', z.n,
      'unit', coalesce(nullif(trim(l->>'unit'),''), z.name), 'per', per, 'qty', q, 'cost', c, 'their_no', left(trim(coalesce(l->>'their_no','')), 30),
      'line', round(coalesce(c, 0) * q, 2));
  end loop;
  return out;
end $$;

-- The cost changes a received invoice brings, per size you sell of each item it touches:
-- [{item_id, name, size_id, size, before, after}]; after = the invoice's cost per smallest unit × the size's n.
create or replace function _recv_costs(p_company uuid, p_lines jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  with per_unit as (   -- last line wins when an item is on the invoice twice
    select distinct on (l->>'item_id') (l->>'item_id')::uuid item_id, _num(l->'cost') / ((l->>'per')::int * (l->>'n')::int) cu
    from jsonb_array_elements(p_lines) with ordinality t(l, ord) where _num(l->'cost') is not null and _num(l->'qty') > 0
    order by l->>'item_id', ord desc)
  select coalesce(jsonb_agg(jsonb_build_object('item_id', i.id, 'name', i.name, 'size_id', z.id, 'size', z.name, 'n', z.n,
      'before', z.cost, 'after', round(p.cu * z.n, 4), 'prices', z.prices) order by i.name, z.pos), '[]'::jsonb)
  from per_unit p join items i on i.id = p.item_id join item_sizes z on z.item_id = i.id and z.sells
  where z.cost is distinct from round(p.cu * z.n, 4) $$;

-- Owners: put new costs on, and move prices: same = add the cost change to every price, margin = keep each price's
-- % over cost, none = prices stay. Returns how many sizes changed.
create or replace function _apply_costs(p_company uuid, p_changes jsonb, p_mode text) returns int
language plpgsql security definer set search_path = public as $$
declare ch jsonb; k text; v numeric; b numeric; a numeric; np jsonb; n int := 0;
begin
  if p_mode not in ('same','margin','none') then raise exception 'pick what happens to your prices'; end if;
  for ch in select * from jsonb_array_elements(p_changes) loop
    b := _num(ch->'before'); a := _num(ch->'after');
    select prices into np from item_sizes where id = (ch->>'size_id')::uuid and company_id = p_company;
    if np is null then continue; end if;
    if p_mode <> 'none' and b is not null and b > 0 then
      for k, v in select key, _num(value) from jsonb_each(np) loop
        if v is null then continue; end if;
        np := jsonb_set(np, array[k], to_jsonb(case when p_mode = 'same' then round(v + (a - b), 2) else round(v * a / b, 2) end));
      end loop;
    end if;
    update item_sizes set cost = a, prices = np where id = (ch->>'size_id')::uuid;
    update items set updated_at = now() where id = (ch->>'item_id')::uuid;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function _recv_json(r receivings) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', r.id, 'supplier_id', r.supplier_id, 'supplier', (select name from suppliers where id = r.supplier_id),
    'number', r.number, 'inv_date', r.inv_date, 'inv_total', r.inv_total, 'how', r.how, 'status', r.status, 'lines', r.lines, 'total', r.total,
    'by_name', r.by_name, 'created_at', r.created_at, 'received_at', r.received_at, 'received_by', r.received_by,
    'costs', r.costs, 'cost_changes', r.cost_changes, 'undone_at', r.undone_at, 'undone_by', r.undone_by) $$;

-- Save a supplier invoice. p = {id?, supplier_id, number, inv_date, inv_total, how, lines, action: draft|receive|delete, prices?: same|margin|none}
-- receive (anyone): the lines must add up to the invoice total; stock goes up; what StoreOwl learns about the supplier is kept.
-- Costs: an owner's receive puts the new costs on and moves prices by `prices`; anyone else's waits for an owner (costs = 'waiting').
create or replace function receiving_save(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare role text := _need(p_company, 'staff'); who text; r receivings; rid uuid := nullif(p->>'id','')::uuid; ls jsonb; tot numeric; ch jsonb; act text := coalesce(p->>'action','draft');
begin
  select coalesce(nullif(m.name,''), auth.jwt()->>'email') into who from company_members m where m.company_id = p_company and m.user_id = auth.uid();
  if rid is not null then
    select * into r from receivings where id = rid and company_id = p_company for update;
    if r.id is null then raise exception 'invoice not found'; end if;
    if r.status <> 'draft' then raise exception 'this invoice is already %', case r.status when 'received' then 'received' else r.status end; end if;
  end if;
  if act = 'delete' then
    if r.id is null then raise exception 'nothing to delete'; end if;
    update receivings set status = 'deleted', updated_at = now() where id = r.id;
    perform _log(p_company, 'supplier invoice deleted', jsonb_build_object('receiving', r.id, 'number', r.number));
    select * into r from receivings where id = rid; return _recv_json(r);
  end if;
  if act not in ('draft','receive') then raise exception 'unknown action'; end if;
  if not exists (select 1 from suppliers where id = nullif(p->>'supplier_id','')::uuid and company_id = p_company) then raise exception 'pick the supplier'; end if;
  ls := _recv_lines(p_company, p->'lines');
  tot := coalesce((select sum((l->>'line')::numeric) from jsonb_array_elements(ls) l), 0);
  if r.id is null then
    insert into receivings(company_id, supplier_id, by_name) values (p_company, (p->>'supplier_id')::uuid, coalesce(who,'')) returning * into r;
  end if;
  update receivings set supplier_id = (p->>'supplier_id')::uuid, number = left(trim(coalesce(p->>'number','')), 40),
    inv_date = coalesce(nullif(p->>'inv_date','')::date, current_date), inv_total = _num(p->'inv_total'),
    how = coalesce(nullif(p->>'how',''), r.how), lines = ls, total = tot, updated_at = now() where id = r.id returning * into r;
  if act = 'draft' then
    perform _log(p_company, 'supplier invoice saved for later', jsonb_build_object('receiving', r.id, 'number', r.number, 'total', tot));
    return _recv_json(r);
  end if;
  -- Receive.
  if jsonb_array_length(ls) = 0 then raise exception 'add at least one item'; end if;
  if r.number = '' then raise exception 'type the invoice # from their invoice'; end if;
  if r.inv_total is null then raise exception 'type the invoice total from the bottom of their invoice'; end if;
  if round(tot, 2) <> round(r.inv_total, 2) then raise exception 'the lines add up to % but the invoice says % — find the line that''s off', to_char(tot, 'FM999,999,990.00'), to_char(r.inv_total, 'FM999,999,990.00'); end if;
  if exists (select 1 from receivings where company_id = p_company and supplier_id = r.supplier_id and number = r.number and status = 'received' and id <> r.id) then
    raise exception 'invoice % from this supplier was already received', r.number; end if;
  ch := _recv_costs(p_company, ls);
  insert into stock_moves(company_id, item_id, qty, kind, ref)
    select p_company, (l->>'item_id')::uuid, (l->>'qty')::numeric * (l->>'per')::int * (l->>'n')::int, 'receive', r.id
    from jsonb_array_elements(ls) l where (l->>'qty')::numeric <> 0;
  insert into supplier_items(supplier_id, size_id, company_id, their_no, unit, per, last_cost, last_at)
    select distinct on (l->>'size_id') r.supplier_id, (l->>'size_id')::uuid, p_company, l->>'their_no', l->>'unit', (l->>'per')::int, _num(l->'cost'), now()
    from jsonb_array_elements(ls) l
  on conflict (supplier_id, size_id) do update set their_no = case when excluded.their_no <> '' then excluded.their_no else supplier_items.their_no end,
    unit = excluded.unit, per = excluded.per, last_cost = coalesce(excluded.last_cost, supplier_items.last_cost), last_at = now();
  if jsonb_array_length(ch) = 0 then
    update receivings set costs = 'none' where id = r.id;
  elsif role = 'owner' and coalesce(p->>'prices','') <> '' then
    perform _apply_costs(p_company, ch, p->>'prices');
    update receivings set costs = 'done', cost_changes = jsonb_build_object('mode', p->>'prices', 'list', ch) where id = r.id;
  else
    update receivings set costs = 'waiting', cost_changes = jsonb_build_object('mode', null, 'list', ch) where id = r.id;
  end if;
  update receivings set status = 'received', received_at = now(), received_by = coalesce(who,'') where id = r.id returning * into r;
  perform _log(p_company, 'supplier invoice received', jsonb_build_object('receiving', r.id, 'number', r.number, 'total', tot, 'costs', r.costs));
  return _recv_json(r);
end $$;

-- Owners: the costs waiting from invoices received by someone else. mode = same | margin | none (put the new costs on and
-- leave prices), keep = don't change the costs at all.
create or replace function receiving_costs(p_company uuid, p_id uuid, p_mode text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r receivings; ch jsonb;
begin
  perform _need(p_company, 'owner');
  select * into r from receivings where id = p_id and company_id = p_company for update;
  if r.id is null then raise exception 'invoice not found'; end if;
  if r.costs <> 'waiting' then raise exception 'these costs aren''t waiting any more'; end if;
  if p_mode = 'keep' then
    update receivings set costs = 'kept', cost_changes = jsonb_set(cost_changes, '{mode}', '"keep"') where id = r.id returning * into r;
  else
    -- Costs may have moved since: work it out again from today's costs.
    ch := _recv_costs(p_company, r.lines);
    perform _apply_costs(p_company, ch, p_mode);
    update receivings set costs = 'done', cost_changes = jsonb_build_object('mode', p_mode, 'list', ch) where id = r.id returning * into r;
  end if;
  perform _log(p_company, 'supplier invoice costs checked', jsonb_build_object('receiving', r.id, 'number', r.number, 'mode', p_mode));
  return _recv_json(r);
end $$;

-- Managers: take a received invoice back out of stock (a mistake). Costs and prices already changed stay; say so on screen.
create or replace function receiving_undo(p_company uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r receivings; who text;
begin
  perform _need(p_company, 'manager');
  select coalesce(nullif(m.name,''), auth.jwt()->>'email') into who from company_members m where m.company_id = p_company and m.user_id = auth.uid();
  select * into r from receivings where id = p_id and company_id = p_company for update;
  if r.id is null then raise exception 'invoice not found'; end if;
  if r.status <> 'received' then raise exception 'only a received invoice can be taken back'; end if;
  insert into stock_moves(company_id, item_id, qty, kind, ref)
    select company_id, item_id, -sum(qty), 'unreceive', r.id from stock_moves where ref = r.id and kind = 'receive' group by company_id, item_id;
  update receivings set status = 'undone', undone_at = now(), undone_by = coalesce(who,''),
    costs = case when costs = 'waiting' then 'kept' else costs end where id = r.id returning * into r;
  perform _log(p_company, 'supplier invoice taken back', jsonb_build_object('receiving', r.id, 'number', r.number, 'total', r.total));
  return _recv_json(r);
end $$;

create or replace function receivings_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  return coalesce((select jsonb_agg(_recv_json(r) order by coalesce(r.received_at, r.updated_at) desc)
    from (select * from receivings where company_id = p_company and status <> 'deleted'
          and (status = 'draft' or costs = 'waiting' or coalesce(received_at, updated_at) > now() - interval '120 days')) r), '[]'::jsonb);
end $$;

-- Stock: per item, in its smallest unit: on the shelf, set aside (suspended sales and ones sent for review), can sell.
create or replace function stock_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  return coalesce((select jsonb_agg(jsonb_build_object('item_id', i.id, 'on_hand', coalesce(m.q, 0), 'set_aside', coalesce(a.q, 0),
      'can_sell', greatest(coalesce(m.q, 0) - coalesce(a.q, 0), 0), 'moved', m.last))
    from items i
    left join (select item_id, sum(qty) q, max(at) last from stock_moves where company_id = p_company group by item_id) m on m.item_id = i.id
    left join (select z.item_id, sum((l->>'shipped')::numeric * z.n) q from sales s, jsonb_array_elements(s.lines) l
               join item_sizes z on z.id = nullif(l->>'size_id','')::uuid
               where s.company_id = p_company and s.kind = 'invoice' and s.status in ('suspended','review') group by z.item_id) a on a.item_id = i.id
    where i.company_id = p_company), '[]'::jsonb);
end $$;

revoke execute on function suppliers_list(uuid), supplier_put(uuid,jsonb), receiving_save(uuid,jsonb), receiving_costs(uuid,uuid,text),
  receiving_undo(uuid,uuid), receivings_list(uuid), stock_list(uuid) from public, anon;
grant execute on function suppliers_list(uuid), supplier_put(uuid,jsonb), receiving_save(uuid,jsonb), receiving_costs(uuid,uuid,text),
  receiving_undo(uuid,uuid), receivings_list(uuid), stock_list(uuid) to authenticated;
revoke execute on function _recv_lines(uuid,jsonb), _recv_costs(uuid,jsonb), _apply_costs(uuid,jsonb,text), _upc_owner(uuid,text,uuid) from public, anon, authenticated;

-- =====================================================================
-- Phase 4, part 3 (2026-11-29): Counts. Moiz approved the pictures, then "yes".
-- Anyone counts (blind: the person counting never sees what StoreOwl expects); only managers and owners check and save a
-- count — saving is what changes stock. What StoreOwl expected for an item ("was") is taken the moment that item is first
-- counted, so sales at the Counter during a count don't throw it off. Items not counted stay as they are (even on the
-- starting count). A starting count isn't a loss or a gain: it just sets where stock starts — and the same goes for any item's
-- first count ever, whatever kind of count it's on.
-- kind: start = everything · cat = a category (or items picked: item_ids) · these = items that went below zero · one = one item.
-- =====================================================================
create table if not exists counts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  number int not null default 0,
  kind text not null check (kind in ('start','cat','these','one')),
  what text not null default '',
  category text not null default '',
  item_ids jsonb not null default '[]'::jsonb,
  status text not null default 'counting' check (status in ('counting','check','done','cancelled')),
  recount jsonb not null default '[]'::jsonb,
  by_user uuid, by_name text not null default '',
  started_at timestamptz not null default now(),
  sent_at timestamptz, sent_by text not null default '',
  done_at timestamptz, done_by text not null default '',
  changed int not null default 0,
  worth numeric(12,2)
);
create index if not exists counts_company on counts(company_id, status, started_at desc);
alter table counts enable row level security;

create table if not exists count_lines (
  count_id uuid not null references counts(id) on delete cascade,
  item_id uuid not null references items(id) on delete cascade,
  company_id uuid not null references companies(id) on delete cascade,
  qty numeric(14,3) not null check (qty >= 0),      -- in the item's smallest unit, every spot added up
  was numeric(14,3) not null,                       -- on the shelf in StoreOwl the moment it was first counted
  at timestamptz not null default now(),
  by_name text not null default '',
  first boolean not null default false,             -- never counted before: this count is where its stock starts
  primary key (count_id, item_id)
);
alter table count_lines add column if not exists first boolean not null default false;
alter table count_lines enable row level security;

create or replace function _on_hand(p_company uuid, p_item uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(qty), 0) from stock_moves where company_id = p_company and item_id = p_item $$;

-- What one smallest unit costs (from the smallest size you sell that has a cost).
create or replace function _unit_cost(p_item uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select cost / n from item_sizes where item_id = p_item and sells and cost is not null and n > 0 order by n, pos limit 1 $$;

create or replace function _my_name(p_company uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select nullif(name,'') from company_members where company_id = p_company and user_id = auth.uid()), _my_email(), '') $$;

-- One count. Lines show "was" only to managers and owners, and only once the count is sent to be checked.
create or replace function _count_json(c counts, p_mgr boolean, p_lines boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', c.id, 'number', c.number, 'kind', c.kind, 'what', c.what, 'category', c.category, 'item_ids', c.item_ids,
    'status', c.status, 'recount', c.recount, 'by_name', c.by_name, 'started_at', c.started_at, 'sent_at', c.sent_at, 'sent_by', c.sent_by,
    'done_at', c.done_at, 'done_by', c.done_by, 'changed', c.changed, 'worth', c.worth,
    'counted', (select count(*) from count_lines where count_id = c.id),
    'off', case when p_mgr and c.status in ('check','done') then (select count(*) from count_lines where count_id = c.id and qty <> was) end,
    'lines', case when p_lines then (select coalesce(jsonb_agg(jsonb_build_object('item_id', l.item_id, 'qty', l.qty, 'at', l.at, 'by', l.by_name,
        'was', case when p_mgr and c.status in ('check','done') then l.was end, 'first', l.first,
        'unit_cost', case when p_mgr and c.status in ('check','done') then _unit_cost(l.item_id) end) order by l.at desc), '[]'::jsonb)
      from count_lines l where l.count_id = c.id) end) $$;

-- Start a count (anyone). p = {kind, category?, item_ids?, what?}
create or replace function count_start(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare role text := _need(p_company, 'staff'); k text := coalesce(p->>'kind',''); c counts; ids jsonb := coalesce(p->'item_ids', '[]'::jsonb); w text := trim(coalesce(p->>'what',''));
begin
  if k not in ('start','cat','these','one') then raise exception 'pick what to count'; end if;
  if jsonb_typeof(ids) <> 'array' then raise exception 'bad item list'; end if;
  if exists (select 1 from jsonb_array_elements_text(ids) x where not exists (select 1 from items where id = x::uuid and company_id = p_company)) then
    raise exception 'an item on this count isn''t in your list'; end if;
  if k = 'cat' and coalesce(p->>'category','') = '' and jsonb_array_length(ids) = 0 then raise exception 'pick a category or the items to count'; end if;
  if k = 'these' and jsonb_array_length(ids) = 0 then raise exception 'nothing needs counting right now'; end if;
  if w = '' then w := case k when 'start' then 'Starting count' when 'these' then 'Count these' when 'one' then 'One item' else 'Items picked' end; end if;
  insert into counts(company_id, number, kind, what, category, item_ids, by_user, by_name)
    values (p_company, coalesce((select max(number) from counts where company_id = p_company), 0) + 1, k, left(w, 80),
      case when k = 'cat' then coalesce(p->>'category','') else '' end, case when k in ('cat','these','one') then ids else '[]'::jsonb end, auth.uid(), _my_name(p_company))
    returning * into c;
  perform _log(p_company, 'count started', jsonb_build_object('count', c.id, 'number', c.number, 'what', c.what));
  return _count_json(c, role <> 'staff', true);
end $$;

-- Type how many of an item were counted (in its smallest unit; the app adds up cases + cartons). Anyone, while counting.
-- p_qty null takes the item off the count.
create or replace function count_line(p_company uuid, p_count uuid, p_item uuid, p_qty numeric) returns jsonb
language plpgsql security definer set search_path = public as $$
declare role text := _need(p_company, 'staff'); c counts;
begin
  select * into c from counts where id = p_count and company_id = p_company for update;
  if c.id is null then raise exception 'count not found'; end if;
  if c.status <> 'counting' then raise exception 'this count was already sent to be checked'; end if;
  if not exists (select 1 from items where id = p_item and company_id = p_company) then raise exception 'item not found'; end if;
  if p_qty is null then
    delete from count_lines where count_id = c.id and item_id = p_item;
  else
    if p_qty < 0 or p_qty <> trunc(p_qty) then raise exception 'type a whole number, 0 or more'; end if;
    insert into count_lines(count_id, item_id, company_id, qty, was, by_name, first)
      values (c.id, p_item, p_company, p_qty, _on_hand(p_company, p_item), _my_name(p_company),
        not exists (select 1 from stock_moves where company_id = p_company and item_id = p_item and kind = 'count'))
    on conflict (count_id, item_id) do update set qty = excluded.qty, at = now(), by_name = excluded.by_name;
    update counts set recount = coalesce((select jsonb_agg(x) from jsonb_array_elements(recount) x where x #>> '{}' <> p_item::text), '[]'::jsonb) where id = c.id;
  end if;
  select * into c from counts where id = c.id;
  return _count_json(c, false, true);
end $$;

-- Done counting: send it to a manager to check (anyone).
create or replace function count_send(p_company uuid, p_count uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare role text := _need(p_company, 'staff'); c counts;
begin
  select * into c from counts where id = p_count and company_id = p_company for update;
  if c.id is null then raise exception 'count not found'; end if;
  if c.status <> 'counting' then raise exception 'this count was already sent to be checked'; end if;
  if not exists (select 1 from count_lines where count_id = c.id) then raise exception 'count at least one item first'; end if;
  update counts set status = 'check', sent_at = now(), sent_by = _my_name(p_company) where id = c.id returning * into c;
  perform _log(p_company, 'count sent to be checked', jsonb_build_object('count', c.id, 'number', c.number, 'what', c.what));
  return _count_json(c, role <> 'staff', true);
end $$;

create or replace function count_get(p_company uuid, p_count uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare role text := _need(p_company, 'staff'); c counts;
begin
  select * into c from counts where id = p_count and company_id = p_company;
  if c.id is null then raise exception 'count not found'; end if;
  return _count_json(c, role <> 'staff', true);
end $$;

create or replace function counts_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare role text := _need(p_company, 'staff');
begin
  return coalesce((select jsonb_agg(_count_json(c, role <> 'staff', false) order by c.started_at desc)
    from counts c where c.company_id = p_company and (c.status in ('counting','check') or c.started_at > now() - interval '120 days') and c.status <> 'cancelled'), '[]'::jsonb);
end $$;

-- Managers and owners: save = put the counted numbers on (a 'count' stock move for each item that was off);
-- back = send it back to be counted again, with the items to recount (their numbers are cleared).
create or replace function count_finish(p_company uuid, p_count uuid, p_action text, p_recount jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c counts; n int; w numeric;
begin
  perform _need(p_company, 'manager');
  select * into c from counts where id = p_count and company_id = p_company for update;
  if c.id is null then raise exception 'count not found'; end if;
  if c.status <> 'check' then raise exception 'this count isn''t waiting to be checked'; end if;
  if p_action = 'back' then
    delete from count_lines where count_id = c.id and item_id::text in (select jsonb_array_elements_text(coalesce(p_recount, '[]'::jsonb)));
    update counts set status = 'counting', recount = coalesce(p_recount, '[]'::jsonb), sent_at = null, sent_by = '' where id = c.id returning * into c;
    perform _log(p_company, 'count sent back to recount', jsonb_build_object('count', c.id, 'number', c.number, 'items', jsonb_array_length(c.recount)));
    return _count_json(c, true, true);
  end if;
  if p_action <> 'save' then raise exception 'unknown action'; end if;
  insert into stock_moves(company_id, item_id, qty, kind, ref)
    select p_company, l.item_id, l.qty - l.was, 'count', c.id from count_lines l where l.count_id = c.id and l.qty <> l.was;
  get diagnostics n = row_count;
  -- What the changes are worth at cost. A starting count sets where stock starts, so it has none; an item that was below
  -- zero (sold before it was received) or counted for the first time isn't counted either.
  if c.kind = 'start' then w := null;
  else w := round(coalesce((select sum((l.qty - l.was) * coalesce(_unit_cost(l.item_id), 0)) from count_lines l where l.count_id = c.id and l.qty <> l.was and l.was >= 0 and not l.first), 0), 2);
  end if;
  update counts set status = 'done', done_at = now(), done_by = _my_name(p_company), changed = n, worth = w, recount = '[]'::jsonb where id = c.id returning * into c;
  perform _log(p_company, 'count saved', jsonb_build_object('count', c.id, 'number', c.number, 'what', c.what, 'changed', n, 'worth', w));
  return _count_json(c, true, true);
end $$;

-- Throw a count away (nothing changes in stock). Managers, or the person who started it while still counting.
create or replace function count_cancel(p_company uuid, p_count uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare role text := _need(p_company, 'staff'); c counts;
begin
  select * into c from counts where id = p_count and company_id = p_company for update;
  if c.id is null then raise exception 'count not found'; end if;
  if c.status not in ('counting','check') then raise exception 'this count is already %', c.status; end if;
  if role = 'staff' and (c.status <> 'counting' or c.by_user is distinct from auth.uid()) then raise exception 'only a manager or owner can do this'; end if;
  update counts set status = 'cancelled', done_at = now(), done_by = _my_name(p_company) where id = c.id returning * into c;
  perform _log(p_company, 'count thrown away', jsonb_build_object('count', c.id, 'number', c.number, 'what', c.what));
  return _count_json(c, role <> 'staff', false);
end $$;

revoke execute on function count_start(uuid,jsonb), count_line(uuid,uuid,uuid,numeric), count_send(uuid,uuid), count_get(uuid,uuid),
  counts_list(uuid), count_finish(uuid,uuid,text,jsonb), count_cancel(uuid,uuid) from public, anon;
grant execute on function count_start(uuid,jsonb), count_line(uuid,uuid,uuid,numeric), count_send(uuid,uuid), count_get(uuid,uuid),
  counts_list(uuid), count_finish(uuid,uuid,text,jsonb), count_cancel(uuid,uuid) to authenticated;
revoke execute on function _on_hand(uuid,uuid), _unit_cost(uuid), _my_name(uuid), _count_json(counts,boolean,boolean) from public, anon, authenticated;

-- =====================================================================
-- Phase 4, part 4 (2026-11-30): Kept back (safety buffer). Moiz: start with what the ordering app needs.
-- items.keep_back = how much of an item (in its smallest unit) the ordering app never offers, to cover count mistakes.
-- The Counter can still sell it. Can sell = on the shelf − set aside − kept back (never below 0).
-- =====================================================================
alter table items add column if not exists keep_back numeric not null default 0;
do $$ begin
  alter table items add constraint items_keep_back_ok check (keep_back >= 0 and keep_back <= 1000000);
exception when duplicate_object then null; end $$;

create or replace function stock_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kb boolean;
begin
  perform _need(p_company, 'staff');
  kb := coalesce((select (settings->>'keep_back')::boolean from companies where id = p_company), false);
  return coalesce((select jsonb_agg(jsonb_build_object('item_id', i.id, 'on_hand', coalesce(m.q, 0), 'set_aside', coalesce(a.q, 0),
      'kept_back', case when kb then i.keep_back else 0 end, 'can_sell', greatest(coalesce(m.q, 0) - coalesce(a.q, 0) - case when kb then i.keep_back else 0 end, 0), 'moved', m.last))
    from items i
    left join (select item_id, sum(qty) q, max(at) last from stock_moves where company_id = p_company group by item_id) m on m.item_id = i.id
    left join (select z.item_id, sum((l->>'shipped')::numeric * z.n) q from sales s, jsonb_array_elements(s.lines) l
               join item_sizes z on z.id = nullif(l->>'size_id','')::uuid
               where s.company_id = p_company and s.kind = 'invoice' and s.status in ('suspended','review') group by z.item_id) a on a.item_id = i.id
    where i.company_id = p_company), '[]'::jsonb);
end $$;

-- (stock_list above: kept back only counts while Settings → Stock has it turned on; amounts stay saved when it's off.)
-- Managers and owners set how much to keep back. p = [{item_id, qty}] (qty in the item's smallest unit; 0 = keep nothing back).
create or replace function keep_back_set(p_company uuid, p jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare l jsonb; q numeric; n int := 0; old numeric; nm text;
begin
  perform _need(p_company, 'manager');
  if not coalesce((select (settings->>'keep_back')::boolean from companies where id = p_company), false) then
    raise exception 'turn on Kept back in Settings → Stock first'; end if;
  if jsonb_typeof(p) <> 'array' or jsonb_array_length(p) = 0 then raise exception 'pick an item'; end if;
  if jsonb_array_length(p) > 5000 then raise exception 'too many items at once'; end if;
  for l in select * from jsonb_array_elements(p) loop
    q := _num(l->'qty');
    if q is null or q < 0 or q <> trunc(q) or q > 1000000 then raise exception 'type a whole number, 0 or more'; end if;
    select keep_back, name into old, nm from items where id = (l->>'item_id')::uuid and company_id = p_company for update;
    if nm is null then raise exception 'item not found'; end if;
    if old is distinct from q then
      update items set keep_back = q, updated_at = now() where id = (l->>'item_id')::uuid;
      perform _log(p_company, 'kept back changed', jsonb_build_object('item', l->>'item_id', 'name', nm, 'from', old, 'to', q));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

revoke execute on function keep_back_set(uuid,jsonb) from public, anon;
grant execute on function keep_back_set(uuid,jsonb) to authenticated;

-- =====================================================================
-- Phase 5, part 1 (2026-11-30): the store ordering app — people at a store and app orders. Moiz approved the pictures, then
-- "lets build it". Stores never pick a wholesaler: the wholesaler invites a store's phone numbers (Customers → a customer →
-- Ordering app). A phone only ever sees the wholesalers that added it. App orders are never blocked: a missing license, being
-- over the credit limit or cash only becomes a flag the wholesaler sees, and the order still goes.
-- An app order is a sale with source = 'app':
--   ordered (to approve) → held (approved; stock set aside) → ready (picked) → posted (the invoice, completed at pickup) ·
--   declined · cancelled. Short items when it's completed become a new 'backorder' order for the same store.
-- =====================================================================
alter table sales drop constraint if exists sales_status_check;
alter table sales add constraint sales_status_check check (status in ('suspended','review','posted','cancelled','void','ordered','held','ready','declined','backorder'));
alter table sales add column if not exists source text not null default 'counter';
alter table sales add column if not exists how text not null default '';          -- pickup | delivery (app orders)
alter table sales add column if not exists note text not null default '';         -- the store's note
alter table sales add column if not exists flags jsonb not null default '[]'::jsonb; -- [{k, t}] what the wholesaler should check
alter table sales add column if not exists person_id uuid;                        -- who at the store sent it
alter table sales add column if not exists approved_at timestamptz;
alter table sales add column if not exists approved_by text not null default '';
alter table sales add column if not exists ready_at timestamptz;
alter table sales add column if not exists decline_why text not null default '';
alter table sales add column if not exists parent_id uuid;                        -- a backorder's first order
alter table sales add column if not exists order_no int;                          -- A-1001… for app orders
alter table companies add column if not exists next_order int not null default 1001;
create index if not exists sales_app on sales(company_id, source, status, created_at desc);

-- Ordering app per store: {on: bool, approve: bool (default true), pickup: bool, delivery: bool, day: text}
alter table customers add column if not exists app jsonb not null default '{}'::jsonb;

create table if not exists store_people (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  phone text not null check (phone ~ '^[0-9]{10}$'),
  name text not null default '',
  role text not null check (role in ('owner','account','orders')),
  added_by text not null default '',
  added_at timestamptz not null default now(),
  invited_at timestamptz,
  last_order_at timestamptz,
  removed_at timestamptz
);
create unique index if not exists store_people_one on store_people(customer_id, phone) where removed_at is null;
create index if not exists store_people_phone on store_people(phone) where removed_at is null;
alter table store_people enable row level security;
revoke all on store_people from anon, authenticated;

-- A US phone number as 10 digits (drops a leading 1 and anything that isn't a digit).
create or replace function _phone10(p text) returns text language sql immutable as $$
  select case when length(d) = 11 and left(d, 1) = '1' then right(d, 10) else d end from (select regexp_replace(coalesce(p,''), '\D', '', 'g') d) x $$;

-- The phone the signed-in person used (text-code sign in). Null for email sign in.
create or replace function _my_phone() returns text language sql stable security definer set search_path = public as $$
  select nullif(_phone10(coalesce(auth.jwt()->>'phone', '')), '') $$;

create or replace function _person_json(sp store_people) returns jsonb language sql stable as $$
  select jsonb_build_object('id', sp.id, 'customer_id', sp.customer_id, 'phone', sp.phone, 'name', sp.name, 'role', sp.role,
    'added_by', sp.added_by, 'added_at', sp.added_at, 'invited_at', sp.invited_at, 'last_order_at', sp.last_order_at) $$;

-- ----- the wholesaler's side -----
create or replace function store_people_list(p_company uuid, p_customer uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  return coalesce((select jsonb_agg(_person_json(sp) order by case sp.role when 'owner' then 0 else 1 end, sp.added_at)
    from store_people sp where sp.company_id = p_company and sp.customer_id = p_customer and sp.removed_at is null), '[]'::jsonb);
end $$;

-- Managers+ add or change a person. p = {id?, name, phone, role}. The first person added to a store is its owner.
create or replace function store_person_put(p_company uuid, p_customer uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare sp store_people; ph text := _phone10(p->>'phone'); rl text := coalesce(nullif(p->>'role',''), 'orders'); sid uuid := nullif(p->>'id','')::uuid;
begin
  perform _need(p_company, 'manager');
  if not exists (select 1 from customers where id = p_customer and company_id = p_company) then raise exception 'customer not found'; end if;
  if ph !~ '^[0-9]{10}$' then raise exception 'type a 10-digit phone number'; end if;
  if rl not in ('owner','account','orders') then raise exception 'pick what they can see'; end if;
  if length(trim(coalesce(p->>'name',''))) = 0 then raise exception 'type their name'; end if;
  if exists (select 1 from store_people where customer_id = p_customer and phone = ph and removed_at is null and id is distinct from sid) then
    raise exception 'that phone is already on this store'; end if;
  if sid is null then
    if not exists (select 1 from store_people where customer_id = p_customer and removed_at is null) then rl := 'owner'; end if;
    insert into store_people(company_id, customer_id, phone, name, role, added_by) values (p_company, p_customer, ph, left(trim(p->>'name'), 60), rl, _my_name(p_company)) returning * into sp;
    update customers set app = app || '{"on": true}'::jsonb where id = p_customer and coalesce((app->>'on')::boolean, false) = false;
    perform _log(p_company, 'app person added', jsonb_build_object('customer', p_customer, 'name', sp.name, 'phone', ph, 'role', sp.role));
  else
    update store_people set phone = ph, name = left(trim(p->>'name'), 60), role = rl where id = sid and company_id = p_company and customer_id = p_customer and removed_at is null returning * into sp;
    if sp.id is null then raise exception 'person not found'; end if;
    perform _log(p_company, 'app person changed', jsonb_build_object('customer', p_customer, 'name', sp.name, 'phone', ph, 'role', sp.role));
  end if;
  return _person_json(sp);
end $$;

create or replace function store_person_remove(p_company uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare sp store_people;
begin
  perform _need(p_company, 'manager');
  update store_people set removed_at = now() where id = p_id and company_id = p_company and removed_at is null returning * into sp;
  if sp.id is null then raise exception 'person not found'; end if;
  perform _log(p_company, 'app person removed', jsonb_build_object('customer', sp.customer_id, 'name', sp.name, 'phone', sp.phone));
end $$;

-- Managers+ set a store's app choices: {on, approve, pickup, delivery, day}
create or replace function customer_app_set(p_company uuid, p_customer uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a jsonb;
begin
  perform _need(p_company, 'manager');
  select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) into a from jsonb_each(coalesce(p, '{}'::jsonb)) x(k, v) where k in ('on','approve','pickup','delivery','day');
  if a ? 'day' and length(coalesce(a->>'day','')) > 40 then raise exception 'the delivery day is too long'; end if;
  update customers set app = app || a where id = p_customer and company_id = p_company returning app into a;
  if a is null then raise exception 'customer not found'; end if;
  perform _log(p_company, 'app settings changed', jsonb_build_object('customer', p_customer, 'after', a));
  return a;
end $$;

-- What a store owes now (opening + posted invoices and credits − posted payments).
create or replace function _owes_now(p_customer uuid) returns numeric language sql stable security definer set search_path = public as $$
  select round(c.opening + coalesce((select sum(total) from sales where customer_id = c.id and status = 'posted'), 0)
    - coalesce((select sum(amount) from payments where customer_id = c.id and status = 'posted'), 0), 2) from customers c where c.id = p_customer $$;

-- Flags on an app order, worked out when it's sent (licenses are checked by the app and the Orders page from the customer's licenses).
create or replace function _order_flags(c customers, p_total numeric) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(f), '[]'::jsonb) from (
    select jsonb_build_object('k', 'credit', 't', 'Over credit limit') f where coalesce(c.credit_limit, 0) > 0 and _owes_now(c.id) + p_total > c.credit_limit
    union all select jsonb_build_object('k', 'cash', 't', case c.terms when 'cod' then 'Cash on delivery' else 'Pays in advance' end) where c.terms in ('cod','advance')) x $$;

-- The Orders page: app orders by tab. new = to approve · held = approved · ready · back = backorders · done = last 60 days.
create or replace function orders_list(p_company uuid, p_tab text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  return coalesce((select jsonb_agg(_sale_json(s.id) || jsonb_build_object('person', (select sp.name from store_people sp where sp.id = s.person_id))
      order by case when p_tab = 'done' then 0 else 1 end * extract(epoch from s.created_at), s.updated_at desc)
    from sales s where s.company_id = p_company and s.source = 'app' and (
      (p_tab = 'new' and s.status = 'ordered') or (p_tab = 'held' and s.status = 'held') or (p_tab = 'ready' and s.status = 'ready')
      or (p_tab = 'back' and s.status = 'backorder')
      or (p_tab = 'done' and s.status in ('posted','void','declined','cancelled') and s.updated_at > now() - interval '60 days'))), '[]'::jsonb);
end $$;

create or replace function orders_counts(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _need(p_company, 'staff');
  return (select jsonb_build_object('new', count(*) filter (where status = 'ordered'), 'held', count(*) filter (where status = 'held'),
    'ready', count(*) filter (where status = 'ready'), 'back', count(*) filter (where status = 'backorder'))
    from sales where company_id = p_company and source = 'app');
end $$;

-- Work an app order. act: approve (managers+; to approve or a backorder → held) · decline (managers+, why) ·
-- ready (anyone: picked; p.lines = [{size_id, shipped}] marks short items) · unready (back to held) ·
-- change (managers+: new lines [{size_id, ordered, shipped}] on an order not yet completed).
create or replace function order_set(p_company uuid, p_sale uuid, p_act text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := _need(p_company, 'staff'); s sales; c customers; pr jsonb; who text := _my_name(p_company); l jsonb; nl jsonb := '[]'::jsonb; sh int;
begin
  select * into s from sales where id = p_sale and company_id = p_company and source = 'app' for update;
  if s.id is null then raise exception 'order not found'; end if;
  select * into c from customers where id = s.customer_id;
  if p_act in ('approve','decline','change') and r = 'staff' then raise exception 'only a manager or owner can do this'; end if;
  if p_act = 'approve' then
    if s.status not in ('ordered','backorder') then raise exception 'this order is already %', s.status; end if;
    update sales set status = 'held', approved_at = now(), approved_by = who, updated_at = now() where id = s.id;
    perform _log(p_company, 'app order approved', jsonb_build_object('sale', s.id, 'order', s.order_no, 'customer', s.customer_id, 'flags', s.flags));
  elsif p_act = 'decline' then
    if s.status not in ('ordered','held','ready','backorder') then raise exception 'this order is already %', s.status; end if;
    if length(trim(coalesce(p->>'why',''))) = 0 then raise exception 'say why, so the store knows'; end if;
    update sales set status = 'declined', decline_why = left(trim(p->>'why'), 200), updated_at = now() where id = s.id;
    perform _log(p_company, 'app order declined', jsonb_build_object('sale', s.id, 'order', s.order_no, 'customer', s.customer_id, 'why', trim(p->>'why')));
  elsif p_act in ('ready','change') then
    if s.status not in ('held','ready','ordered','backorder') or (p_act = 'ready' and s.status not in ('held','ready')) then raise exception 'this order is already %', s.status; end if;
    if p_act = 'ready' then
      for l in select * from jsonb_array_elements(s.lines) loop
        sh := coalesce((select (x->>'shipped')::int from jsonb_array_elements(coalesce(p->'lines','[]'::jsonb)) x where x->>'size_id' = l->>'size_id' limit 1), (l->>'shipped')::int);
        if sh < 0 or sh > (l->>'ordered')::int then raise exception 'shipped can be 0 to what they ordered'; end if;
        nl := nl || jsonb_build_array(jsonb_build_object('size_id', l->>'size_id', 'ordered', (l->>'ordered')::int, 'shipped', sh));
      end loop;
    else nl := coalesce(p->'lines','[]'::jsonb);
      if jsonb_array_length(nl) = 0 then raise exception 'an order needs at least one item'; end if;
    end if;
    pr := _sale_price(p_company, c.level, nl, _reward_for(c));
    update sales set lines = pr->'lines', total = (pr->>'total')::numeric, units = (pr->>'units')::int, updated_at = now(),
      status = case when p_act = 'ready' then 'ready' else s.status end, ready_at = case when p_act = 'ready' then now() else ready_at end where id = s.id;
    perform _log(p_company, case when p_act = 'ready' then 'app order ready' else 'app order changed' end, jsonb_build_object('sale', s.id, 'order', s.order_no, 'customer', s.customer_id, 'total', pr->'total'));
  elsif p_act = 'unready' then
    if s.status <> 'ready' then raise exception 'this order isn''t marked ready'; end if;
    update sales set status = 'held', ready_at = null, updated_at = now() where id = s.id;
  else raise exception 'unknown action'; end if;
  return _sale_json(s.id) || jsonb_build_object('person', (select sp.name from store_people sp where sp.id = s.person_id));
end $$;

-- Completing an app order at the Counter (sale_save complete on a held / ready order) posts the invoice as usual; this
-- trigger then turns its short items into a backorder for the same store, and records the store person's last order.
create or replace function _app_backorder() returns trigger language plpgsql security definer set search_path = public as $$
declare bl jsonb; c customers; pr jsonb;
begin
  if new.source <> 'app' or new.status <> 'posted' or old.status not in ('held','ready') then return new; end if;
  select coalesce(jsonb_agg(jsonb_build_object('size_id', l->>'size_id', 'ordered', (l->>'ordered')::int - (l->>'shipped')::int, 'shipped', (l->>'ordered')::int - (l->>'shipped')::int)), '[]'::jsonb)
    into bl from jsonb_array_elements(new.lines) l where (l->>'ordered')::int > (l->>'shipped')::int;
  if jsonb_array_length(bl) > 0 then
    select * into c from customers where id = new.customer_id;
    pr := _sale_price(new.company_id, c.level, bl, _reward_for(c));
    insert into sales(company_id, customer_id, status, kind, source, by_name, how, lines, total, units, person_id, parent_id, order_no)
      values (new.company_id, new.customer_id, 'backorder', 'invoice', 'app', new.by_name, new.how, pr->'lines', (pr->>'total')::numeric, (pr->>'units')::int, new.person_id, new.id, new.order_no);
    perform _log(new.company_id, 'backorder made', jsonb_build_object('customer', new.customer_id, 'order', new.order_no, 'total', pr->'total'));
  end if;
  return new;
end $$;
drop trigger if exists sales_app_backorder on sales;
create trigger sales_app_backorder after update of status on sales for each row execute function _app_backorder();

-- sale_save (the Counter) may now also open and complete an approved app order (held / ready). Same as before otherwise.
create or replace function sale_save(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := _need(p_company, 'staff'); act text := p->>'action'; s sales; cust customers; pr jsonb; num int; sid uuid; who text := _my_name(p_company); k text;
begin
  if act not in ('suspend','review','complete','cancel') then raise exception 'unknown action'; end if;
  sid := nullif(p->>'id','')::uuid;
  if sid is not null then
    select * into s from sales where id = sid and company_id = p_company for update;
    if s.id is null then raise exception 'sale not found'; end if;
    if s.status not in ('suspended','review','held','ready') then raise exception 'this sale is already %', case s.status when 'posted' then 'an invoice' when 'void' then 'void' when 'ordered' then 'waiting to be approved' else s.status end; end if;
    if s.status = 'review' and r = 'staff' then raise exception 'an owner or manager finishes sales sent for review'; end if;
    if s.status in ('held','ready') and act in ('review','cancel') then raise exception 'an app order is declined from the Orders page'; end if;
  end if;
  k := coalesce(s.kind, nullif(p->>'kind',''), 'invoice');
  if k not in ('invoice','credit') then raise exception 'unknown kind'; end if;
  if act = 'cancel' then
    if s.id is null then raise exception 'nothing to cancel'; end if;
    update sales set status = 'cancelled', updated_at = now() where id = s.id;
    perform _log(p_company, case when k = 'credit' then 'credit cancelled' else 'sale cancelled' end, jsonb_build_object('sale', s.id, 'customer', s.customer_id, 'was', s.status, 'total', s.total));
    return _sale_json(s.id);
  end if;
  select * into cust from customers where id = coalesce(case when s.status in ('held','ready') then s.customer_id end, nullif(p->>'customer_id','')::uuid, s.customer_id) and company_id = p_company;
  if cust.id is null then raise exception 'pick a customer'; end if;
  if jsonb_array_length(coalesce(p->'lines','[]'::jsonb)) = 0 then raise exception 'scan at least one item'; end if;
  if k = 'credit' then
    if act = 'suspend' then raise exception 'a credit is finished now or sent for review'; end if;
    if act = 'complete' and r = 'staff' then raise exception 'send the credit for review: an owner or manager posts it'; end if;
    pr := _credit_price(p_company, cust.id, cust.level, p->'lines');
  else
    pr := _sale_price(p_company, cust.level, p->'lines', _reward_for(cust));
    if act = 'complete' and (pr->>'units')::int = 0 then raise exception 'nothing is shipped on this sale'; end if;
  end if;
  if act = 'review' and length(trim(coalesce(p->>'why',''))) = 0 then raise exception 'say what the manager should check'; end if;
  if s.id is null then
    insert into sales(company_id, customer_id, status, by_name, kind) values (p_company, cust.id, 'suspended', who, k) returning * into s;
  end if;
  update sales set customer_id = cust.id, lines = pr->'lines', total = (pr->>'total')::numeric, units = (pr->>'units')::int, updated_at = now(),
    lic_reason = left(coalesce(nullif(trim(p->>'lic_reason'),''), lic_reason), 200) where id = s.id;
  if act = 'suspend' then
    if s.status not in ('held','ready') then update sales set status = 'suspended' where id = s.id; end if;
    perform _log(p_company, 'sale suspended', jsonb_build_object('sale', s.id, 'customer', cust.id, 'total', pr->'total'));
  elsif act = 'review' then
    update sales set status = 'review', why = left(trim(p->>'why'), 300), sent_at = now() where id = s.id;
    perform _log(p_company, case when k = 'credit' then 'credit sent for review' else 'sale sent for review' end,
      jsonb_build_object('sale', s.id, 'customer', cust.id, 'why', trim(p->>'why'), 'total', pr->'total'));
  else
    update companies set next_invoice = next_invoice + 1 where id = p_company returning next_invoice - 1 into num;
    update sales set status = 'posted', number = num, posted_at = now(), posted_by = who,
      invoice_date = case when s.status = 'review' then coalesce(s.sent_at, now())::date else current_date end where id = s.id;
    perform _log(p_company, case when k = 'credit' then 'credit memo posted' when s.source = 'app' then 'app order completed' else 'invoice posted' end,
      jsonb_build_object('sale', s.id, 'number', num, 'customer', cust.id, 'total', pr->'total', 'order', s.order_no,
      'license_reason', nullif(trim(coalesce(p->>'lic_reason','')),'')));
  end if;
  return _sale_json(s.id);
end $$;

-- Stock set aside now also counts approved and ready app orders.
create or replace function stock_list(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kb boolean;
begin
  perform _need(p_company, 'staff');
  kb := coalesce((select (settings->>'keep_back')::boolean from companies where id = p_company), false);
  return coalesce((select jsonb_agg(jsonb_build_object('item_id', i.id, 'on_hand', coalesce(m.q, 0), 'set_aside', coalesce(a.q, 0),
      'kept_back', case when kb then i.keep_back else 0 end, 'can_sell', greatest(coalesce(m.q, 0) - coalesce(a.q, 0) - case when kb then i.keep_back else 0 end, 0), 'moved', m.last))
    from items i
    left join (select item_id, sum(qty) q, max(at) last from stock_moves where company_id = p_company group by item_id) m on m.item_id = i.id
    left join (select z.item_id, sum((l->>'shipped')::numeric * z.n) q from sales s, jsonb_array_elements(s.lines) l
               join item_sizes z on z.id = nullif(l->>'size_id','')::uuid
               where s.company_id = p_company and s.kind = 'invoice' and s.status in ('suspended','review','held','ready') group by z.item_id) a on a.item_id = i.id
    where i.company_id = p_company), '[]'::jsonb);
end $$;

-- ----- the store's side (signed in with a text code) -----
-- The store person for this phone at this customer, or an error.
create or replace function _store_me(p_company uuid, p_customer uuid) returns store_people
language plpgsql stable security definer set search_path = public as $$
declare sp store_people; ph text := _my_phone();
begin
  if auth.uid() is null or ph is null then raise exception 'sign in with your phone'; end if;
  select * into sp from store_people where company_id = p_company and customer_id = p_customer and phone = ph and removed_at is null;
  if sp.id is null then raise exception 'this number isn''t set up with this wholesaler'; end if;
  if not coalesce((select (app->>'on')::boolean from customers where id = p_customer and active), false) then raise exception 'ordering in the app is turned off for this store'; end if;
  return sp;
end $$;

-- Every store this phone can order for: wholesaler name, color, logo, the store, and the person's role.
create or replace function app_accounts() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare ph text := _my_phone();
begin
  if auth.uid() is null or ph is null then raise exception 'sign in with your phone'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('company_id', co.id, 'company', co.name, 'color', coalesce(co.settings->'app'->>'color', ''),
      'logo', coalesce(co.settings->'app'->>'logo', ''), 'phone', co.phone, 'customer_id', c.id, 'store', c.name, 'store_no', c.store_no, 'acct', c.acct_no,
      'person_id', sp.id, 'name', sp.name, 'role', sp.role) order by co.name, c.name)
    from store_people sp join customers c on c.id = sp.customer_id join companies co on co.id = sp.company_id
    where sp.phone = ph and sp.removed_at is null and c.active and coalesce((c.app->>'on')::boolean, false)), '[]'::jsonb);
end $$;

-- What the app shows: items the store can buy with its own prices (level + quantity breaks) and stock as in / low / out
-- (or exact counts when Settings → Stock says so), the store's licenses (the app warns, never blocks) and, for owners /
-- "orders and account" people, what they owe.
create or replace function app_catalog(p_company uuid, p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sp store_people := _store_me(p_company, p_customer); c customers; co companies; st jsonb; exact boolean; low int;
begin
  select * into c from customers where id = p_customer;
  select * into co from companies where id = p_company;
  exact := coalesce((co.settings->'stock'->>'exact')::boolean, false);
  low := coalesce((co.settings->'stock'->>'low')::int, 5);
  select coalesce(jsonb_object_agg(x->>'item_id', x->'can_sell'), '{}'::jsonb) into st from jsonb_array_elements(_stock_raw(p_company)) x;
  return jsonb_build_object(
    'store', jsonb_build_object('name', c.name, 'store_no', c.store_no, 'state', c.state, 'terms', c.terms, 'app', c.app, 'licenses',
      coalesce((select jsonb_agg(jsonb_build_object('kind', l.kind, 'number', l.number, 'expires', l.expires)) from customer_licenses l where l.customer_id = c.id), '[]'::jsonb),
      'tobacco', c.tobacco),
    'me', _person_json(sp),
    'owes', case when sp.role <> 'orders' then _owes_now(c.id) end,
    'company', jsonb_build_object('name', co.name, 'phone', co.phone, 'home', (select state from company_states where company_id = co.id and is_home), 'lic_need', co.settings->'lic_need', 'remind_days', co.settings->'remind_days', 'exact', exact, 'no_adds', coalesce((co.settings->'stock'->>'no_adds')::boolean, false)),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'category', i.category, 'photo', i.photo, 'unit', i.unit,
        'stock', case when exact then floor(coalesce((st->>(i.id::text))::numeric, 0) / greatest(ms.n, 1)) end,
        'tag', case when coalesce((st->>(i.id::text))::numeric, 0) <= 0 then 'out' when coalesce((st->>(i.id::text))::numeric, 0) <= low * greatest(ms.n, 1) then 'low' else 'in' end,
        'sizes', (select jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'n', z.n, 'upc', z.upc, 'upcs', coalesce((select jsonb_agg(u.upc) from size_upcs u where u.size_id = z.id), '[]'::jsonb),
            'price', _num(z.prices -> (c.level::text)), 'breaks', z.breaks) order by z.pos, z.n)
          from item_sizes z where z.item_id = i.id and z.sells and _num(z.prices -> (c.level::text)) is not null),
        'single', coalesce((select y.upc from item_sizes y where y.item_id = i.id and y.n = 1 and y.upc <> '' limit 1), ''),
        'break_group', i.break_group) order by i.category, lower(i.name))
      from items i
      join lateral (select z.n from item_sizes z where z.item_id = i.id and z.sells order by z.pos, z.n limit 1) ms on true
      where i.company_id = p_company and i.active
        and exists (select 1 from item_sizes z where z.item_id = i.id and z.sells and _num(z.prices -> (c.level::text)) is not null)), '[]'::jsonb));
end $$;

-- stock_list without the role check, for the app (never sent to the app as it is).
create or replace function _stock_raw(p_company uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with kb as (select coalesce((settings->>'keep_back')::boolean, false) on_ from companies where id = p_company)
  select coalesce(jsonb_agg(jsonb_build_object('item_id', i.id, 'can_sell', greatest(coalesce(m.q, 0) - coalesce(a.q, 0) - case when kb.on_ then i.keep_back else 0 end, 0))), '[]'::jsonb)
  from items i cross join kb
  left join (select item_id, sum(qty) q from stock_moves where company_id = p_company group by item_id) m on m.item_id = i.id
  left join (select z.item_id, sum((l->>'shipped')::numeric * z.n) q from sales s, jsonb_array_elements(s.lines) l
             join item_sizes z on z.id = nullif(l->>'size_id','')::uuid
             where s.company_id = p_company and s.kind = 'invoice' and s.status in ('suspended','review','held','ready') group by z.item_id) a on a.item_id = i.id
  where i.company_id = p_company $$;

-- Send an order from the app. p = {lines:[{size_id, qty}], how: pickup|delivery, note}. Never blocked: flags only.
-- When the store's "Approve every order" is off and there's nothing to flag, it's approved by itself.
create or replace function app_order_send(p_company uuid, p_customer uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare sp store_people := _store_me(p_company, p_customer); c customers; pr jsonb; nl jsonb; fl jsonb; s sales; num int; auto boolean;
begin
  select * into c from customers where id = p_customer;
  select coalesce(jsonb_agg(jsonb_build_object('size_id', x->>'size_id', 'ordered', (x->>'qty')::int, 'shipped', (x->>'qty')::int)), '[]'::jsonb)
    into nl from jsonb_array_elements(coalesce(p->'lines','[]'::jsonb)) x where coalesce((x->>'qty')::int, 0) > 0;
  if jsonb_array_length(nl) = 0 then raise exception 'add at least one item'; end if;
  if jsonb_array_length(nl) > 300 then raise exception 'that''s too many items for one order'; end if;
  if coalesce(p->>'how','pickup') not in ('pickup','delivery') then raise exception 'pick pickup or delivery'; end if;
  if p->>'how' = 'delivery' and not coalesce((c.app->>'delivery')::boolean, false) then raise exception 'delivery isn''t offered to your store — pick up instead'; end if;
  pr := _sale_price(p_company, c.level, nl, _reward_for(c));
  fl := _order_flags(c, (pr->>'total')::numeric);
  auto := coalesce((c.app->>'approve')::boolean, true) = false and jsonb_array_length(fl) = 0;
  update companies set next_order = next_order + 1 where id = p_company returning next_order - 1 into num;
  insert into sales(company_id, customer_id, status, kind, source, by_name, how, note, lines, total, units, flags, person_id, order_no, approved_at, approved_by)
    values (p_company, p_customer, case when auto then 'held' else 'ordered' end, 'invoice', 'app', sp.name, coalesce(p->>'how','pickup'), left(trim(coalesce(p->>'note','')), 300),
      pr->'lines', (pr->>'total')::numeric, (pr->>'units')::int, fl, sp.id, num, case when auto then now() end, case when auto then 'Approved by itself' else '' end)
    returning * into s;
  update store_people set last_order_at = now() where id = sp.id;
  perform _log(p_company, 'app order sent', jsonb_build_object('sale', s.id, 'order', num, 'customer', p_customer, 'by', sp.name, 'total', pr->'total', 'flags', fl));
  return _app_order_json(s);
end $$;

create or replace function _app_order_json(s sales) returns jsonb language sql stable as $$
  select jsonb_build_object('id', s.id, 'order_no', s.order_no, 'status', s.status, 'how', s.how, 'note', s.note, 'lines', s.lines, 'total', s.total,
    'units', s.units, 'flags', s.flags, 'by', s.by_name, 'created_at', s.created_at, 'approved_at', s.approved_at, 'ready_at', s.ready_at,
    'posted_at', s.posted_at, 'number', s.number, 'decline_why', s.decline_why, 'parent_id', s.parent_id) $$;

-- The store's orders (open ones first, then the last 60 days). "Orders only" people see only the orders they sent.
create or replace function app_orders(p_company uuid, p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sp store_people := _store_me(p_company, p_customer);
begin
  return coalesce((select jsonb_agg(_app_order_json(s) order by case when s.status in ('ordered','held','ready','backorder') then 0 else 1 end, s.created_at desc)
    from sales s where s.company_id = p_company and s.customer_id = p_customer and s.source = 'app'
      and (sp.role <> 'orders' or s.person_id = sp.id)
      and (s.status in ('ordered','held','ready','backorder') or s.updated_at > now() - interval '60 days')), '[]'::jsonb);
end $$;

-- The store's owner adds, changes or removes people at the store (never another owner; never themselves).
create or replace function app_people(p_company uuid, p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sp store_people := _store_me(p_company, p_customer);
begin
  if sp.role <> 'owner' then raise exception 'only the store owner can see this'; end if;
  return store_people_list_raw(p_company, p_customer);
end $$;
create or replace function store_people_list_raw(p_company uuid, p_customer uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(_person_json(sp) order by case sp.role when 'owner' then 0 else 1 end, sp.added_at), '[]'::jsonb)
  from store_people sp where sp.company_id = p_company and sp.customer_id = p_customer and sp.removed_at is null $$;

create or replace function app_person_put(p_company uuid, p_customer uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me store_people := _store_me(p_company, p_customer); sp store_people; ph text := _phone10(p->>'phone'); rl text := coalesce(nullif(p->>'role',''), 'orders'); sid uuid := nullif(p->>'id','')::uuid;
begin
  if me.role <> 'owner' then raise exception 'only the store owner can add people'; end if;
  if rl not in ('account','orders') then raise exception 'pick Orders only or Orders and account'; end if;
  if ph !~ '^[0-9]{10}$' then raise exception 'type a 10-digit phone number'; end if;
  if length(trim(coalesce(p->>'name',''))) = 0 then raise exception 'type their name'; end if;
  if sid = me.id then raise exception 'you can''t change yourself here'; end if;
  if exists (select 1 from store_people where customer_id = p_customer and phone = ph and removed_at is null and id is distinct from sid) then raise exception 'that phone is already on this store'; end if;
  if sid is null then
    if (select count(*) from store_people where customer_id = p_customer and removed_at is null) >= 20 then raise exception 'a store can have up to 20 people'; end if;
    insert into store_people(company_id, customer_id, phone, name, role, added_by) values (p_company, p_customer, ph, left(trim(p->>'name'), 60), rl, me.name || ' (store)') returning * into sp;
  else
    update store_people set phone = ph, name = left(trim(p->>'name'), 60), role = rl where id = sid and customer_id = p_customer and removed_at is null and role <> 'owner' returning * into sp;
    if sp.id is null then raise exception 'person not found'; end if;
  end if;
  perform _log(p_company, case when sid is null then 'app person added' else 'app person changed' end, jsonb_build_object('customer', p_customer, 'name', sp.name, 'phone', ph, 'role', rl, 'by_store', me.name));
  return store_people_list_raw(p_company, p_customer);
end $$;

create or replace function app_person_remove(p_company uuid, p_customer uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me store_people := _store_me(p_company, p_customer); sp store_people;
begin
  if me.role <> 'owner' then raise exception 'only the store owner can remove people'; end if;
  update store_people set removed_at = now() where id = p_id and customer_id = p_customer and removed_at is null and role <> 'owner' returning * into sp;
  if sp.id is null then raise exception 'person not found'; end if;
  perform _log(p_company, 'app person removed', jsonb_build_object('customer', p_customer, 'name', sp.name, 'phone', sp.phone, 'by_store', me.name));
  return store_people_list_raw(p_company, p_customer);
end $$;

revoke execute on function store_people_list(uuid,uuid), store_person_put(uuid,uuid,jsonb), store_person_remove(uuid,uuid), customer_app_set(uuid,uuid,jsonb),
  orders_list(uuid,text), orders_counts(uuid), order_set(uuid,uuid,text,jsonb), app_accounts(), app_catalog(uuid,uuid), app_order_send(uuid,uuid,jsonb),
  app_orders(uuid,uuid), app_people(uuid,uuid), app_person_put(uuid,uuid,jsonb), app_person_remove(uuid,uuid,uuid) from public, anon;
grant execute on function store_people_list(uuid,uuid), store_person_put(uuid,uuid,jsonb), store_person_remove(uuid,uuid), customer_app_set(uuid,uuid,jsonb),
  orders_list(uuid,text), orders_counts(uuid), order_set(uuid,uuid,text,jsonb), app_accounts(), app_catalog(uuid,uuid), app_order_send(uuid,uuid,jsonb),
  app_orders(uuid,uuid), app_people(uuid,uuid), app_person_put(uuid,uuid,jsonb), app_person_remove(uuid,uuid,uuid) to authenticated;
revoke execute on function _store_me(uuid,uuid), _stock_raw(uuid), _owes_now(uuid), _order_flags(customers,numeric), store_people_list_raw(uuid,uuid),
  _app_backorder(), _my_phone() from public, anon, authenticated;

-- =====================================================================
-- Phase 5, part 2 (2026-12-01): the store app's sign-in page shows the wholesaler from the invite link (order…?w=<company>).
-- Only the name, color and logo — anyone with the link may see that much, nothing else.
-- =====================================================================
create or replace function app_brand(p_company uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('name', name, 'color', coalesce(settings->'app'->>'color', ''), 'logo', coalesce(settings->'app'->>'logo', ''))
  from companies where id = p_company $$;
revoke execute on function app_brand(uuid) from public;
grant execute on function app_brand(uuid) to anon, authenticated;

-- =====================================================================
-- Phase 5, part 3 (2026-12-01): order changes and invoices in the app. Moiz: "yes build it all together".
-- · Before it's approved (ordered) the store can change anything, or cancel it.
-- · After it's approved, until it's completed, the store can only ADD items. They go on the same order (sales.added keeps
--   what was added when). A Ready order goes back to Approved so the new items get picked. If the additions bring a new
--   flag (e.g. over the credit limit) the order goes back to To approve. Settings → Stock `stock.no_adds` (owners, off by
--   default) stops additions once an order is Ready.
-- · The wholesaler changing an order sets changed_at, so the store sees "changed by …".
-- · The store sees its invoices and credit memos (not "orders only" people) and can open each one.
-- =====================================================================
alter table sales add column if not exists added jsonb not null default '[]'::jsonb;  -- [{size_id, qty, at, by}]
alter table sales add column if not exists changed_at timestamptz;

create or replace function _store_order(p_company uuid, p_customer uuid, p_sale uuid, sp store_people) returns sales
language plpgsql stable security definer set search_path = public as $$
declare s sales;
begin
  select * into s from sales where id = p_sale and company_id = p_company and customer_id = p_customer and source = 'app';
  if s.id is null or (sp.role = 'orders' and s.person_id is distinct from sp.id) then raise exception 'order not found'; end if;
  return s;
end $$;

-- Change an order that isn't approved yet: new lines (qty), how, note. Empty lines = take everything off → cancel instead.
create or replace function app_order_edit(p_company uuid, p_customer uuid, p_sale uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare sp store_people := _store_me(p_company, p_customer); s sales; c customers; nl jsonb; pr jsonb;
begin
  s := _store_order(p_company, p_customer, p_sale, sp);
  if s.status <> 'ordered' then raise exception 'this order is already approved — you can add items to it'; end if;
  perform set_config('app.store_edit', 'on', true);
  select * into c from customers where id = p_customer;
  select coalesce(jsonb_agg(jsonb_build_object('size_id', x->>'size_id', 'ordered', (x->>'qty')::int, 'shipped', (x->>'qty')::int)), '[]'::jsonb)
    into nl from jsonb_array_elements(coalesce(p->'lines','[]'::jsonb)) x where coalesce((x->>'qty')::int, 0) > 0;
  if jsonb_array_length(nl) = 0 then raise exception 'to take everything off, cancel the order'; end if;
  if coalesce(p->>'how', s.how) = 'delivery' and not coalesce((c.app->>'delivery')::boolean, false) then raise exception 'delivery isn''t offered to your store — pick up instead'; end if;
  pr := _sale_price(p_company, c.level, nl, _reward_for(c));
  update sales set lines = pr->'lines', total = (pr->>'total')::numeric, units = (pr->>'units')::int, flags = _order_flags(c, (pr->>'total')::numeric),
    how = coalesce(nullif(p->>'how',''), how), note = case when p ? 'note' then left(trim(coalesce(p->>'note','')), 300) else note end, updated_at = now()
    where id = s.id returning * into s;
  perform _log(p_company, 'app order changed by the store', jsonb_build_object('sale', s.id, 'order', s.order_no, 'customer', p_customer, 'by', sp.name, 'total', s.total));
  return _app_order_json(s);
end $$;

create or replace function app_order_cancel(p_company uuid, p_customer uuid, p_sale uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare sp store_people := _store_me(p_company, p_customer); s sales;
begin
  s := _store_order(p_company, p_customer, p_sale, sp);
  if s.status <> 'ordered' then raise exception 'this order is already approved — call your wholesaler to cancel it'; end if;
  update sales set status = 'cancelled', updated_at = now() where id = s.id returning * into s;
  perform _log(p_company, 'app order cancelled by the store', jsonb_build_object('sale', s.id, 'order', s.order_no, 'customer', p_customer, 'by', sp.name));
  return _app_order_json(s);
end $$;

-- Add items to an approved (or ready) order. p = {lines:[{size_id, qty}]}
create or replace function app_order_add(p_company uuid, p_customer uuid, p_sale uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare sp store_people := _store_me(p_company, p_customer); s sales; c customers; a jsonb; nl jsonb; pr jsonb; fl jsonb; newflag boolean; st text;
begin
  s := _store_order(p_company, p_customer, p_sale, sp);
  if s.status not in ('held','ready') then raise exception 'you can add items to an approved order that isn''t picked up yet'; end if;
  if s.status = 'ready' and coalesce((select (settings->'stock'->>'no_adds')::boolean from companies where id = p_company), false) then
    raise exception 'your order is ready. Add anything at pickup, or send a new order'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('size_id', x->>'size_id', 'qty', (x->>'qty')::int)), '[]'::jsonb) into a
    from jsonb_array_elements(coalesce(p->'lines','[]'::jsonb)) x where coalesce((x->>'qty')::int, 0) > 0;
  if jsonb_array_length(a) = 0 then raise exception 'add at least one item'; end if;
  select * into c from customers where id = p_customer;
  -- old lines plus the new quantities (a new item becomes a new line)
  select coalesce(jsonb_agg(jsonb_build_object('size_id', sid, 'ordered', ord, 'shipped', shp) order by first), '[]'::jsonb) into nl from (
    select sid, sum(ord) ord, sum(shp) shp, min(first) first from (
      select l->>'size_id' sid, (l->>'ordered')::int ord, (l->>'shipped')::int shp, n first from jsonb_array_elements(s.lines) with ordinality t(l, n)
      union all select x->>'size_id', (x->>'qty')::int, (x->>'qty')::int, 1000 + n from jsonb_array_elements(a) with ordinality t(x, n)) u group by sid) g;
  pr := _sale_price(p_company, c.level, nl, _reward_for(c));
  fl := _order_flags(c, (pr->>'total')::numeric);
  newflag := exists (select 1 from jsonb_array_elements(fl) f where not exists (select 1 from jsonb_array_elements(s.flags) o where o->>'k' = f->>'k'));
  st := case when newflag then 'ordered' when s.status = 'ready' then 'held' else s.status end;
  update sales set lines = pr->'lines', total = (pr->>'total')::numeric, units = (pr->>'units')::int, flags = fl, status = st,
    ready_at = case when st = 'held' then null else ready_at end,
    added = added || (select jsonb_agg(x || jsonb_build_object('at', now(), 'by', sp.name)) from jsonb_array_elements(a) x), updated_at = now()
    where id = s.id returning * into s;
  perform _log(p_company, 'items added to an app order', jsonb_build_object('sale', s.id, 'order', s.order_no, 'customer', p_customer, 'by', sp.name, 'added', a, 'total', s.total, 'flags', fl));
  return _app_order_json(s);
end $$;

-- The order json for the app now also says what was added and when the wholesaler changed it.
create or replace function _app_order_json(s sales) returns jsonb language sql stable as $$
  select jsonb_build_object('id', s.id, 'order_no', s.order_no, 'status', s.status, 'how', s.how, 'note', s.note, 'lines', s.lines, 'total', s.total,
    'units', s.units, 'flags', s.flags, 'by', s.by_name, 'created_at', s.created_at, 'approved_at', s.approved_at, 'ready_at', s.ready_at,
    'posted_at', s.posted_at, 'number', s.number, 'decline_why', s.decline_why, 'parent_id', s.parent_id, 'added', s.added, 'changed_at', s.changed_at) $$;

-- The store's invoices and credit memos (last 2 years): what's still open on each and whether it's past due.
create or replace function app_invoices(p_company uuid, p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sp store_people := _store_me(p_company, p_customer); o jsonb;
begin
  if sp.role = 'orders' then raise exception 'ask the store owner to let you see the account'; end if;
  o := _open_items(p_customer, current_date);
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'number', s.number, 'kind', s.kind, 'status', s.status, 'date', s.invoice_date, 'total', s.total,
      'order_no', s.order_no, 'open', coalesce((select (x->>'open')::numeric from jsonb_array_elements(o->'invoices') x where x->>'id' = s.id::text), 0),
      'late', coalesce((select (x->>'late')::int from jsonb_array_elements(o->'invoices') x where x->>'id' = s.id::text), 0)) order by s.invoice_date desc, s.number desc)
    from sales s where s.company_id = p_company and s.customer_id = p_customer and s.status in ('posted','void') and s.invoice_date > current_date - 730), '[]'::jsonb);
end $$;

-- One invoice for the store, the same data the office prints from.
create or replace function app_invoice(p_company uuid, p_customer uuid, p_sale uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sp store_people := _store_me(p_company, p_customer); s sales;
begin
  if sp.role = 'orders' then raise exception 'ask the store owner to let you see the account'; end if;
  select * into s from sales where id = p_sale and company_id = p_company and customer_id = p_customer and status in ('posted','void');
  if s.id is null then raise exception 'invoice not found'; end if;
  return jsonb_build_object('sale', _sale_json(s.id), 'customer', _cust_json(s.customer_id), 'company', _company_json(p_company) - 'role');
end $$;

-- The wholesaler changing an order (order_set 'change') is shown to the store.
create or replace function _app_changed() returns trigger language plpgsql as $$
begin
  if new.source = 'app' and new.lines is distinct from old.lines and new.status = old.status and new.status in ('ordered','held','ready','backorder')
     and new.added is not distinct from old.added and current_setting('app.store_edit', true) is distinct from 'on' then
    new.changed_at := now();
  end if;
  return new;
end $$;
drop trigger if exists sales_app_changed on sales;
create trigger sales_app_changed before update on sales for each row execute function _app_changed();

revoke execute on function app_order_edit(uuid,uuid,uuid,jsonb), app_order_cancel(uuid,uuid,uuid), app_order_add(uuid,uuid,uuid,jsonb),
  app_invoices(uuid,uuid), app_invoice(uuid,uuid,uuid) from public, anon;
grant execute on function app_order_edit(uuid,uuid,uuid,jsonb), app_order_cancel(uuid,uuid,uuid), app_order_add(uuid,uuid,uuid,jsonb),
  app_invoices(uuid,uuid), app_invoice(uuid,uuid,uuid) to authenticated;
revoke execute on function _store_order(uuid,uuid,uuid,store_people), _app_changed() from public, anon, authenticated;

-- =====================================================================
-- Phase 5, part 4 (2026-12-01): Rewards for stores that buy regularly. All the wholesaler's choice (Moiz): Settings →
-- Rewards, owners only, off until turned on. settings.rewards = {on, type: pct | off | level | credit, goal: dollars | cartons
-- | orders, days: 30 | 90, levels: [{name, min, rate}] (1–5, goals going up), cats_out: [categories that don't count and get
-- no discount; cigarettes to start], up: auto | approve, down: grace | now, show: bool (in the app), lastrun: 'YYYY-MM'}.
--   pct = rate % off · off = $ rate off each carton / box · level = buys at price level <rate> · credit = rate % of last
--   month's buying back as store credit on the 1st (a credit memo).
-- customers.reward = {level (index), lock (index), out (bool), grace, pending (index waiting for the owner), value, at}.
-- A reward never takes a price below cost. Levels update on the 1st (daily job), or when an owner taps "Work out levels now".
-- =====================================================================
alter table customers add column if not exists reward jsonb not null default '{}'::jsonb;

create or replace function _rewards_ok(r jsonb) returns jsonb language plpgsql immutable as $$
declare l jsonb; i int := 0; prevmin numeric := 0; prevrate numeric := -1; t text := coalesce(r->>'type', 'pct');
begin
  if t not in ('pct','off','level','credit') then raise exception 'pick what stores get'; end if;
  if coalesce(r->>'goal','dollars') not in ('dollars','cartons','orders') then raise exception 'pick what the goal counts'; end if;
  if coalesce((r->>'days')::int, 30) not in (30, 90) then raise exception 'the goal is over 30 or 90 days'; end if;
  if coalesce(r->>'up','auto') not in ('auto','approve') or coalesce(r->>'down','grace') not in ('grace','now') then raise exception 'pick how stores move up and down'; end if;
  if jsonb_typeof(coalesce(r->'levels','[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(r->'levels','[]'::jsonb)) not between 1 and 5 then raise exception 'have 1 to 5 levels'; end if;
  for l in select * from jsonb_array_elements(r->'levels') loop
    i := i + 1;
    if length(trim(coalesce(l->>'name',''))) = 0 or length(l->>'name') > 20 then raise exception 'give level % a short name', i; end if;
    if _num(l->'min') is null or _num(l->'min') <= prevmin then raise exception 'each level''s goal must be more than the one before'; end if;
    if _num(l->'rate') is null or _num(l->'rate') <= 0 then raise exception 'give % a reward', l->>'name'; end if;
    if t in ('pct','credit') and _num(l->'rate') > 25 then raise exception '% off can be at most 25%%', l->>'name'; end if;
    if t = 'level' and _num(l->'rate') <> trunc(_num(l->'rate')) then raise exception 'pick a price level for %', l->>'name'; end if;
    if t <> 'level' and _num(l->'rate') < prevrate then raise exception 'a higher level can''t get less than the one before'; end if;
    prevmin := _num(l->'min'); prevrate := _num(l->'rate');
  end loop;
  return jsonb_build_object('on', coalesce((r->>'on')::boolean, false), 'type', t, 'goal', coalesce(r->>'goal','dollars'), 'days', coalesce((r->>'days')::int, 30),
    'levels', (select jsonb_agg(jsonb_build_object('name', trim(x->>'name'), 'min', _num(x->'min'), 'rate', _num(x->'rate')) order by n) from jsonb_array_elements(r->'levels') with ordinality t(x, n)),
    'cats_out', coalesce(r->'cats_out', '["cigarettes"]'::jsonb), 'up', coalesce(r->>'up','auto'), 'down', coalesce(r->>'down','grace'),
    'show', coalesce((r->>'show')::boolean, true));
end $$;

-- The reward a store gets right now, or null.
create or replace function _reward_for(c customers) returns jsonb language sql stable security definer set search_path = public as $$
  select case when coalesce((r->>'on')::boolean, false) and not coalesce((c.reward->>'out')::boolean, false) and idx is not null and r->'levels'->idx is not null
    then jsonb_build_object('name', r->'levels'->idx->>'name', 'type', r->>'type', 'rate', _num(r->'levels'->idx->'rate'), 'cats_out', coalesce(r->'cats_out','[]'::jsonb), 'idx', idx) end
  from (select co.settings->'rewards' r, coalesce((c.reward->>'lock')::int, (c.reward->>'level')::int) idx from companies co where co.id = c.company_id) x $$;

-- Prices with the reward: % off or $ off after quantity breaks, or a better price level; never below cost; not on categories left out.
-- Lines carry off (all money off each, breaks + reward), rew (the reward part) and rew_name.
create or replace function _sale_price(p_company uuid, p_level int, p_lines jsonb, p_rew jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb; n_in int; nsell text; rt text := p_rew->>'type'; rr numeric := _num(p_rew->'rate'); outc jsonb := coalesce(p_rew->'cats_out', '[]'::jsonb);
begin
  n_in := jsonb_array_length(coalesce(p_lines, '[]'::jsonb));
  select i.name || ' (' || z.name || ')' into nsell from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) t(x)
    join item_sizes z on z.id = (t.x->>'size_id')::uuid and z.company_id = p_company join items i on i.id = z.item_id
    where not z.sells limit 1;
  if nsell is not null then raise exception '% isn''t a size you sell (it''s only the store''s barcode)', nsell; end if;
  with l as (
    select t.ord, (t.x->>'size_id')::uuid sid,
      greatest(coalesce((t.x->>'ordered')::int, 0), 0) ordered, greatest(coalesce((t.x->>'shipped')::int, 0), 0) shipped
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality t(x, ord)),
  j as (
    select l.*, z.name zname, z.n zn, z.upc, z.prices, z.breaks, z.cost, i.id iid, i.name iname, i.category, i.unit, i.item_no,
      coalesce((select y.upc from item_sizes y where y.item_id = i.id and y.n = 1 and y.upc <> '' order by y.pos limit 1), '') single_upc,
      case when trim(i.break_group) <> '' then 'g:' || lower(trim(i.break_group)) || '|' || lower(trim(z.name)) else 's:' || z.id::text end gk
    from l join item_sizes z on z.id = l.sid and z.company_id = p_company join items i on i.id = z.item_id),
  g as (select gk, sum(shipped) gq from j group by gk),
  p as (
    select j.*, g.gq, _num(j.prices -> (p_level::text)) price,
      coalesce((select max(_num(b->'off')) from jsonb_array_elements(j.breaks) b where (b->>'min')::int <= g.gq), 0) off,
      (rt is not null and rt <> 'credit' and not (outc ? j.category)) rok
    from j join g using (gk)),
  b as (select p.*, round(p.price - p.off, 2) after_break from p),
  w as (select b.*, case when not b.rok or b.price is null then 0
      when rt = 'pct' then round(b.after_break * rr / 100, 2)
      when rt = 'off' then rr
      when rt = 'level' then greatest(b.price - coalesce(_num(b.prices -> (rr::int::text)), b.price), 0)
      else 0 end want from b),
  q as (select w.*, least(w.want, greatest(w.after_break - coalesce(w.cost, 0), 0)) rew from w),
  q2 as (select q.*, round(q.after_break - q.rew, 2) unit_price from q)
  select jsonb_build_object(
    'lines', coalesce(jsonb_agg(jsonb_build_object('size_id', sid, 'item_id', iid, 'name', iname, 'size', zname, 'n', zn, 'unit_name', unit, 'upc', upc, 'item_no', item_no, 'single_upc', single_upc,
      'category', category, 'ordered', ordered, 'shipped', shipped, 'price', price, 'off', round(off + rew, 2), 'rew', rew, 'rew_name', case when rew > 0 then p_rew->>'name' end,
      'unit_price', unit_price, 'total', round(unit_price * shipped, 2), 'group_qty', gq) order by ord), '[]'::jsonb),
    'total', coalesce(sum(round(unit_price * shipped, 2)), 0), 'units', coalesce(sum(shipped), 0), 'n', count(*),
    'rewards', coalesce(sum(round(rew * shipped, 2)), 0),
    'noprice', (select iname || ' (' || zname || ')' from q2 q3 where q3.price is null limit 1))
  into r from q2;
  if (r->>'n')::int <> n_in then raise exception 'an item on this sale isn''t in your list any more'; end if;
  if r->>'noprice' is not null then raise exception '% has no price for this customer''s level', r->>'noprice'; end if;
  return r;
end $$;
-- The old 3-argument call = no reward.
create or replace function _sale_price(p_company uuid, p_level int, p_lines jsonb) returns jsonb
language sql stable security definer set search_path = public as $$ select _sale_price(p_company, p_level, p_lines, null::jsonb) $$;

-- What a store bought in the categories that count, between two dates: dollars (credits taken off), cartons / boxes, or orders.
create or replace function _rewards_value(c customers, r jsonb, p_from date, p_to date) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(case coalesce(r->>'goal','dollars')
    when 'orders' then (select count(*) from sales s where s.customer_id = c.id and s.status = 'posted' and s.kind = 'invoice' and s.invoice_date between p_from and p_to)::numeric
    else (select sum(case when r->>'goal' = 'cartons' then (l->>'shipped')::numeric else (l->>'total')::numeric end)
      from sales s, jsonb_array_elements(s.lines) l
      where s.customer_id = c.id and s.status = 'posted' and s.invoice_date between p_from and p_to
        and coalesce(l->>'category','') not in ('credit','') and not (coalesce(r->'cats_out','[]'::jsonb) ? (l->>'category'))) end, 0) $$;

-- Work out every store's level. p_mode: 'month' (the 1st: store-credit rewards are paid, grace months count) or 'now' (an owner
-- tapped it: no credit is paid). Returns a summary.
create or replace function _rewards_eval(p_company uuid, p_mode text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare co companies; r jsonb; c customers; v numeric; q int; cur int; rw jsonb; nl int := 0; up int := 0; dn int := 0; gr int := 0; pend int := 0; cred int := 0; credt numeric := 0;
  lv jsonb; amt numeric; num int; lm_from date := (date_trunc('month', current_date) - interval '1 month')::date; lm_to date := (date_trunc('month', current_date) - interval '1 day')::date; i int;
begin
  select * into co from companies where id = p_company;
  r := co.settings->'rewards';
  if not coalesce((r->>'on')::boolean, false) then raise exception 'rewards are off'; end if;
  nl := jsonb_array_length(r->'levels');
  for c in select * from customers where company_id = p_company and active loop
    rw := c.reward;
    if coalesce((rw->>'out')::boolean, false) then continue; end if;
    cur := (rw->>'level')::int;
    -- Store credit for last month, at the level the store had (or is locked at).
    if p_mode = 'month' and r->>'type' = 'credit' and coalesce((rw->>'lock')::int, cur) is not null then
      lv := r->'levels'->coalesce((rw->>'lock')::int, cur);
      amt := round(_rewards_value(c, r || '{"goal":"dollars"}'::jsonb, lm_from, lm_to) * _num(lv->'rate') / 100, 2);
      if lv is not null and amt >= 0.01 then
        update companies set next_invoice = next_invoice + 1 where id = p_company returning next_invoice - 1 into num;
        insert into sales(company_id, customer_id, status, kind, number, by_name, lines, total, units, posted_at, posted_by, invoice_date)
          values (p_company, c.id, 'posted', 'credit', num, 'StoreOwl (rewards)',
            jsonb_build_array(jsonb_build_object('other', true, 'size_id', null, 'item_id', null, 'name', left('Rewards · ' || (lv->>'name') || ' · ' || to_char(lm_from, 'FMMonth YYYY'), 80),
              'size', '', 'n', 1, 'unit_name', '', 'upc', '', 'item_no', '', 'single_upc', '', 'category', 'credit', 'ordered', -1, 'shipped', -1, 'qty', 1,
              'price', amt, 'off', 0, 'unit_price', amt, 'total', -amt, 'reason', 'other', 'from', 'other')),
            -amt, -1, now(), 'StoreOwl (rewards)', current_date);
        perform _log(p_company, 'rewards credit', jsonb_build_object('customer', c.id, 'number', num, 'amount', amt, 'level', lv->>'name'));
        cred := cred + 1; credt := credt + amt;
      end if;
    end if;
    -- The 1st: the last N days up to yesterday. "Now": up to today.
    v := case when p_mode = 'month' then _rewards_value(c, r, current_date - coalesce((r->>'days')::int, 30), current_date - 1)
      else _rewards_value(c, r, current_date - coalesce((r->>'days')::int, 30) + 1, current_date) end;
    q := null;
    for i in 0 .. nl - 1 loop if v >= _num(r->'levels'->i->'min') then q := i; end if; end loop;
    if q is not null and (cur is null or q > cur) then
      if r->>'up' = 'approve' then rw := rw || jsonb_build_object('pending', q); pend := pend + 1;
      else rw := rw || jsonb_build_object('level', q, 'grace', false) - 'pending'; up := up + 1; end if;
    elsif cur is not null and (q is null or q < cur) then
      if p_mode = 'month' and r->>'down' = 'grace' and not coalesce((rw->>'grace')::boolean, false) then rw := rw || '{"grace": true}'::jsonb; gr := gr + 1;
      elsif p_mode = 'month' or r->>'down' = 'now' then rw := rw || jsonb_build_object('level', q, 'grace', false) - 'pending'; dn := dn + 1; end if;
    else rw := rw || '{"grace": false}'::jsonb - 'pending';
    end if;
    rw := rw || jsonb_build_object('value', v, 'at', now());
    if (rw->>'level') is distinct from (c.reward->>'level') then
      perform _log(p_company, 'rewards level changed', jsonb_build_object('customer', c.id, 'from', r->'levels'->((c.reward->>'level')::int)->>'name', 'to', r->'levels'->((rw->>'level')::int)->>'name', 'value', v));
    end if;
    update customers set reward = rw where id = c.id;
  end loop;
  if p_mode = 'month' then update companies set settings = jsonb_set(settings, '{rewards,lastrun}', to_jsonb(to_char(current_date, 'YYYY-MM'))) where id = p_company; end if;
  return jsonb_build_object('up', up, 'down', dn, 'grace', gr, 'pending', pend, 'credits', cred, 'credit_total', credt);
end $$;

-- Owners: "Work out levels now".
create or replace function rewards_run(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare res jsonb;
begin
  perform _need(p_company, 'owner');
  res := _rewards_eval(p_company, 'now');
  perform _log(p_company, 'rewards worked out', res);
  return res;
end $$;

-- The daily job: on or after the 1st, once a month, for every company with rewards on.
create or replace function rewards_auto() returns int
language plpgsql security definer set search_path = public as $$
declare co companies; n int := 0;
begin
  for co in select * from companies where coalesce((settings->'rewards'->>'on')::boolean, false)
    and coalesce(settings->'rewards'->>'lastrun', '') <> to_char(current_date, 'YYYY-MM') loop
    perform _rewards_eval(co.id, 'month'); n := n + 1;
  end loop;
  return n;
end $$;
do $do$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('storeowl-rewards', '10 13 * * *', $c$ select rewards_auto() $c$);
  end if;
end $do$;

-- Owners: lock a store at a level (null = no lock), leave it out, or approve a move up.
create or replace function customer_reward_set(p_company uuid, p_customer uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c customers; rw jsonb; nl int;
begin
  perform _need(p_company, 'owner');
  select * into c from customers where id = p_customer and company_id = p_company for update;
  if c.id is null then raise exception 'customer not found'; end if;
  nl := coalesce(jsonb_array_length((select settings->'rewards'->'levels' from companies where id = p_company)), 0);
  rw := c.reward;
  if p ? 'lock' then
    if p->'lock' = 'null'::jsonb then rw := rw - 'lock';
    elsif (p->>'lock')::int not between 0 and nl - 1 then raise exception 'pick a level';
    else rw := rw || jsonb_build_object('lock', (p->>'lock')::int); end if;
  end if;
  if p ? 'out' then rw := rw || jsonb_build_object('out', coalesce((p->>'out')::boolean, false)); end if;
  if coalesce((p->>'approve')::boolean, false) then
    if rw->>'pending' is null then raise exception 'nothing is waiting'; end if;
    rw := rw || jsonb_build_object('level', (rw->>'pending')::int, 'grace', false) - 'pending';
  end if;
  update customers set reward = rw where id = c.id;
  perform _log(p_company, 'customer rewards changed', jsonb_build_object('customer', c.id, 'before', c.reward, 'after', rw));
  return rw;
end $$;

-- Settings → Rewards: how many stores are at each level, who's waiting for the owner, who's close to moving.
create or replace function rewards_info(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform _need(p_company, 'manager');
  select settings->'rewards' into r from companies where id = p_company;
  return jsonb_build_object(
    'counts', coalesce((select jsonb_object_agg(k, n) from (select coalesce(reward->>'lock', reward->>'level', 'none') k, count(*) n from customers
      where company_id = p_company and active and not coalesce((reward->>'out')::boolean, false) group by 1) x), '{}'::jsonb),
    'pending', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'from', reward->'level', 'to', reward->'pending')) from customers
      where company_id = p_company and active and reward ? 'pending'), '[]'::jsonb),
    'out', (select count(*) from customers where company_id = p_company and active and coalesce((reward->>'out')::boolean, false)),
    'lastrun', r->>'lastrun');
end $$;

revoke execute on function rewards_run(uuid), customer_reward_set(uuid,uuid,jsonb), rewards_info(uuid) from public, anon;
grant execute on function rewards_run(uuid), customer_reward_set(uuid,uuid,jsonb), rewards_info(uuid) to authenticated;
revoke execute on function _rewards_ok(jsonb), _reward_for(customers), _sale_price(uuid,int,jsonb,jsonb), _rewards_value(customers,jsonb,date,date),
  _rewards_eval(uuid,text), rewards_auto() from public, anon, authenticated;

-- app_catalog now carries the store's reward (see Phase 5, part 4).
create or replace function app_catalog(p_company uuid, p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sp store_people := _store_me(p_company, p_customer); c customers; co companies; st jsonb; exact boolean; low int; rw jsonb; rr jsonb; prog jsonb; v numeric; idx int; nx jsonb;
begin
  select * into c from customers where id = p_customer;
  select * into co from companies where id = p_company;
  exact := coalesce((co.settings->'stock'->>'exact')::boolean, false);
  low := coalesce((co.settings->'stock'->>'low')::int, 5);
  select coalesce(jsonb_object_agg(x->>'item_id', x->'can_sell'), '{}'::jsonb) into st from jsonb_array_elements(_stock_raw(p_company)) x;
  -- Rewards: what this store gets now, and how close it is (shown only when the wholesaler shows rewards in the app).
  rw := _reward_for(c); rr := co.settings->'rewards';
  if coalesce((rr->>'on')::boolean, false) and coalesce((rr->>'show')::boolean, true) and not coalesce((c.reward->>'out')::boolean, false) then
    v := _rewards_value(c, rr, current_date - coalesce((rr->>'days')::int, 30), current_date);
    idx := coalesce((c.reward->>'lock')::int, (c.reward->>'level')::int);
    nx := (select x from jsonb_array_elements(rr->'levels') with ordinality t(x, n) where (n - 1) > coalesce(idx, -1) order by n limit 1);
    prog := jsonb_build_object('type', rr->>'type', 'goal', rr->>'goal', 'days', rr->'days', 'cats_out', rr->'cats_out', 'levels', rr->'levels',
      'now', rw, 'value', v, 'locked', c.reward ? 'lock', 'grace', coalesce((c.reward->>'grace')::boolean, false),
      'stay', case when idx is not null then _num(rr->'levels'->idx->'min') end, 'next', nx, 'by', (date_trunc('month', current_date) + interval '1 month - 1 day')::date);
  end if;
  return jsonb_build_object(
    'store', jsonb_build_object('name', c.name, 'store_no', c.store_no, 'state', c.state, 'terms', c.terms, 'app', c.app, 'licenses',
      coalesce((select jsonb_agg(jsonb_build_object('kind', l.kind, 'number', l.number, 'expires', l.expires)) from customer_licenses l where l.customer_id = c.id), '[]'::jsonb),
      'tobacco', c.tobacco),
    'me', _person_json(sp), 'reward', prog,
    'owes', case when sp.role <> 'orders' then _owes_now(c.id) end,
    'company', jsonb_build_object('name', co.name, 'phone', co.phone, 'home', (select state from company_states where company_id = co.id and is_home), 'lic_need', co.settings->'lic_need', 'remind_days', co.settings->'remind_days', 'exact', exact, 'no_adds', coalesce((co.settings->'stock'->>'no_adds')::boolean, false)),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'category', i.category, 'photo', i.photo, 'unit', i.unit,
        'stock', case when exact then floor(coalesce((st->>(i.id::text))::numeric, 0) / greatest(ms.n, 1)) end,
        'tag', case when coalesce((st->>(i.id::text))::numeric, 0) <= 0 then 'out' when coalesce((st->>(i.id::text))::numeric, 0) <= low * greatest(ms.n, 1) then 'low' else 'in' end,
        'sizes', (select jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'n', z.n, 'upc', z.upc, 'upcs', coalesce((select jsonb_agg(u.upc) from size_upcs u where u.size_id = z.id), '[]'::jsonb),
            'price', _num(z.prices -> (c.level::text)), 'breaks', z.breaks,
            'rprice', case when rw->>'type' = 'level' then _num(z.prices -> ((rw->>'rate')::numeric::int::text)) end) order by z.pos, z.n)
          from item_sizes z where z.item_id = i.id and z.sells and _num(z.prices -> (c.level::text)) is not null),
        'single', coalesce((select y.upc from item_sizes y where y.item_id = i.id and y.n = 1 and y.upc <> '' limit 1), ''),
        'break_group', i.break_group) order by i.category, lower(i.name))
      from items i
      join lateral (select z.n from item_sizes z where z.item_id = i.id and z.sells order by z.pos, z.n limit 1) ms on true
      where i.company_id = p_company and i.active
        and exists (select 1 from item_sizes z where z.item_id = i.id and z.sells and _num(z.prices -> (c.level::text)) is not null)), '[]'::jsonb));
end $$;


-- =====================================================================
-- Phase 6, part 1 (2026-11-30): State rules, Tennessee first. Moiz approved the pictures, then "yes".
-- Each state gives a LAYOUT (_tax_layout: what it taxes and how); the wholesaler types his own rates in Settings → State
-- rules (owners). settings.tax = {ST: {rates: {k: [{rate, from}]}, show: {k: incl | line | bottom}, paid: {on, text},
-- shelf: bool, checks: {vapor_dir, cig_cost, hemp_reg}}}. Items get tax boxes: items.tax = {mg, cart, vapor_dir, hemp_reg}.
-- Every invoice / credit line gets its taxes (trigger sales_a_tax → _sale_tax): [{k, a, incl}] + tax_add; tax shown apart
-- is added to the total. Tax included in the price is only written down when it's paid at the sale (hemp), since
-- Tennessee's cigarette, tobacco and vapor taxes are paid on what the wholesaler paid (stamps / when it's received).
-- Same rules as src/taxes.js.
-- =====================================================================
alter table items add column if not exists tax jsonb not null default '{}'::jsonb;

create or replace function _tax_layout(p_state text) returns jsonb language sql immutable as $$
  select case p_state
    when 'TN' then '[{"k":"cig","name":"Cigarettes · little cigars","cats":["cigarettes"],"how":"pack","when":"stamp"},
      {"k":"otp","name":"Cigars · pipe · roll your own · chew · snuff","cats":["cigars","otp","snuff"],"how":"paid","when":"receive"},
      {"k":"vapor","name":"Vapor","cats":["vapor"],"how":"paid","when":"receive"},
      {"k":"hemp","name":"Hemp (THC / CBD)","cats":["hemp"],"how":"mg","when":"sell"},
      {"k":"cart","name":"Hemp vape cartridges","cats":["hemp"],"only":"cart","how":"paid","when":"sell"},
      {"k":"pouch","name":"Nicotine pouches","cats":["pouches"],"how":"none"}]'::jsonb
    else '[]'::jsonb end $$;

-- The rate on a day: the entry with the latest start on or before it ('' = from the start).
create or replace function _tax_rate(p jsonb, p_date date) returns numeric language sql immutable as $$
  select _num(x->'rate') from jsonb_array_elements(coalesce(p, '[]'::jsonb)) x
  where _num(x->'rate') is not null and (coalesce(x->>'from','') = '' or (x->>'from')::date <= p_date)
  order by coalesce(nullif(x->>'from',''), '0001-01-01') desc limit 1 $$;

create or replace function _item_tax(t jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('mg', case when _num(t->'mg') >= 0 then _num(t->'mg') end, 'cart', coalesce((t->>'cart')::boolean, false),
    'vapor_dir', case when t->>'vapor_dir' in ('yes','no') then t->>'vapor_dir' else '' end,
    'hemp_reg', case when t->>'hemp_reg' in ('yes','no') then t->>'hemp_reg' else '' end) $$;

-- Taxes on each line of a sale for the store's state. Returns {lines, add}.
create or replace function _sale_tax(p_company uuid, p_customer uuid, p_lines jsonb, p_date date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare st text; v_set jsonb; lay jsonb; r jsonb; l jsonb; outl jsonb := '[]'::jsonb; v_add numeric := 0; z item_sizes; it items;
  q numeric; rt numeric; a numeric; tx jsonb; shw text; inc boolean; la numeric;
begin
  select coalesce(nullif(c.state,''), (select cs.state from company_states cs where cs.company_id = p_company and cs.is_home limit 1)) into st from customers c where c.id = p_customer;
  lay := _tax_layout(st);
  v_set := (select settings->'tax'->st from companies where id = p_company);
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    l := l - 'taxes' - 'tax_add'; tx := '[]'::jsonb; la := 0;
    if jsonb_array_length(lay) > 0 and v_set is not null and nullif(l->>'size_id','') is not null and not coalesce((l->>'other')::boolean, false) then
      select * into z from item_sizes where id = (l->>'size_id')::uuid;
      select * into it from items where id = z.item_id;
      if it.id is not null then
        q := coalesce((l->>'shipped')::numeric, 0);
        if coalesce((l->>'total')::numeric, 0) < 0 and q > 0 then q := -q; end if;
        for r in select * from jsonb_array_elements(lay) loop
          if not (r->'cats' ? it.category) or r->>'how' = 'none' then continue; end if;
          if r->>'only' = 'cart' and not coalesce((it.tax->>'cart')::boolean, false) then continue; end if;
          shw := coalesce(v_set->'show'->>(r->>'k'), 'incl'); inc := shw = 'incl';
          if inc and r->>'when' <> 'sell' then continue; end if;
          rt := _tax_rate(v_set->'rates'->(r->>'k'), p_date);
          if coalesce(rt, 0) = 0 then continue; end if;
          a := round(case r->>'how' when 'pack' then rt * z.n * q
                 when 'paid' then rt / 100 * coalesce(z.cost, 0) * q
                 when 'mg' then rt * coalesce(_num(it.tax->'mg'), 0) * z.n * q else 0 end, 2);
          if a = 0 then continue; end if;
          tx := tx || jsonb_build_array(jsonb_build_object('k', r->>'k', 'a', a, 'incl', inc));
          if not inc then la := la + a; end if;
        end loop;
      end if;
    end if;
    if jsonb_array_length(tx) > 0 then l := l || jsonb_build_object('taxes', tx, 'tax_add', la); v_add := v_add + la; end if;
    outl := outl || jsonb_build_array(l);
  end loop;
  return jsonb_build_object('lines', outl, 'add', v_add);
end $$;

-- Every invoice / credit memo: taxes worked out while it can still change (never once it's posted or void).
create or replace function _sales_tax() returns trigger language plpgsql security definer set search_path = public as $$
declare t jsonb;
begin
  if new.kind not in ('invoice','credit') then return new; end if;
  if tg_op = 'UPDATE' then
    if old.status in ('posted','void') then return new; end if;
    if new.lines is not distinct from old.lines and new.customer_id is not distinct from old.customer_id and new.status = old.status then return new; end if;
  end if;
  t := _sale_tax(new.company_id, new.customer_id, new.lines, coalesce(new.invoice_date, current_date));
  new.lines := t->'lines';
  new.total := round(coalesce((select sum(coalesce((x->>'total')::numeric, 0)) from jsonb_array_elements(new.lines) x), 0) + (t->>'add')::numeric, 2);
  return new;
end $$;
drop trigger if exists sales_a_tax on sales;
create trigger sales_a_tax before insert or update on sales for each row execute function _sales_tax();

-- Settings → State rules, checked (owners; see company_settings_set).
create or replace function _tax_ok(p_company uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare st text; s jsonb; r jsonb; x jsonb; o jsonb := '{}'::jsonb; seen text[];
begin
  if jsonb_typeof(p) <> 'object' then raise exception 'state rules look wrong'; end if;
  for st, s in select * from jsonb_each(p) loop
    if not exists (select 1 from company_states where company_id = p_company and state = st) then raise exception 'you don''t sell in %', st; end if;
    if length(coalesce(s->'paid'->>'text','')) > 120 then raise exception 'the tax paid line is too long (120 letters at most)'; end if;
    for r in select * from jsonb_array_elements(_tax_layout(st)) loop
      seen := '{}';
      for x in select * from jsonb_array_elements(coalesce(s->'rates'->(r->>'k'), '[]'::jsonb)) loop
        if coalesce(x->>'rate','') = '' then
          if coalesce(x->>'from','') <> '' then raise exception 'type the rate for % from %', r->>'name', x->>'from'; end if;
          continue; end if;
        if (x->>'rate') !~ '^\s*[0-9]*\.?[0-9]+\s*$' then raise exception 'the rate for % should be a number', r->>'name'; end if;
        if r->>'how' = 'paid' and _num(x->'rate') > 100 then raise exception 'the rate for % is a percent: 100 at most', r->>'name'; end if;
        if coalesce(x->>'from','') <> '' and (x->>'from') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'pick a start date for %', r->>'name'; end if;
        if coalesce(x->>'from','') = any(seen) then raise exception '% has two rates from the same day', r->>'name'; end if;
        seen := seen || coalesce(x->>'from','');
      end loop;
      if coalesce(s->'show'->>(r->>'k'), 'incl') not in ('incl','line','bottom') then raise exception 'pick how % shows on the invoice', r->>'name'; end if;
    end loop;
    o := o || jsonb_build_object(st, jsonb_build_object('rates', coalesce(s->'rates', '{}'::jsonb), 'show', coalesce(s->'show', '{}'::jsonb),
      'paid', jsonb_build_object('on', coalesce((s->'paid'->>'on')::boolean, true), 'text', trim(coalesce(s->'paid'->>'text',''))),
      'shelf', coalesce((s->>'shelf')::boolean, false), 'checks', coalesce(s->'checks', '{}'::jsonb)));
  end loop;
  return o;
end $$;

create or replace function _item_json(p_id uuid, p_cost boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', i.id, 'name', i.name, 'item_no', i.item_no, 'category', i.category, 'nacs', i.nacs,
    'vendor', i.vendor, 'unit', i.unit, 'ml', i.ml, 'oz', i.oz, 'age', i.age, 'active', i.active, 'updated_at', i.updated_at,
    'cost_hidden', not p_cost, 'photo', i.photo, 'break_group', i.break_group, 'tax', i.tax,
    'sizes', coalesce((select jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'n', z.n, 'upc', z.upc,
      'cost', case when p_cost then z.cost end, 'prices', z.prices, 'breaks', z.breaks, 'sells', z.sells,
      'upcs', coalesce((select jsonb_agg(x.upc order by x.added_at) from size_upcs x where x.size_id = z.id), '[]'::jsonb)) order by z.pos, z.n) from item_sizes z where z.item_id = i.id), '[]'::jsonb))
  from items i where i.id = p_id $$;

create or replace function item_put(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x text; iid uuid; z jsonb; v_pos int := 0; keep uuid[] := '{}'; u text; other text; zid uuid; before jsonb; isnew boolean;
begin
  perform _need(p_company, 'manager');
  if length(trim(coalesce(p->>'name',''))) = 0 then raise exception 'type the item name'; end if;
  if jsonb_array_length(coalesce(p->'sizes','[]'::jsonb)) = 0 then raise exception 'add at least one size'; end if;
  iid := nullif(p->>'id','')::uuid;
  isnew := iid is null;
  if not isnew then
    if not exists (select 1 from items where id = iid and company_id = p_company) then raise exception 'item not found'; end if;
    before := _item_json(iid, true);
    update items set name = trim(p->>'name'), item_no = trim(coalesce(p->>'item_no','')), category = coalesce(nullif(p->>'category',''),'other'),
      nacs = trim(coalesce(p->>'nacs','')), vendor = trim(coalesce(p->>'vendor','')), unit = coalesce(nullif(trim(p->>'unit'),''),'each'),
      ml = _num(p->'ml'), oz = _num(p->'oz'), age = coalesce((p->>'age')::int, 0), active = coalesce((p->>'active')::boolean, true),
      break_group = left(trim(coalesce(p->>'break_group','')), 60), tax = case when p ? 'tax' then _item_tax(p->'tax') else tax end, updated_at = now() where id = iid;
  else
    insert into items(company_id, name, item_no, category, nacs, vendor, unit, ml, oz, age, break_group, tax)
      values (p_company, trim(p->>'name'), trim(coalesce(p->>'item_no','')), coalesce(nullif(p->>'category',''),'other'), trim(coalesce(p->>'nacs','')),
        trim(coalesce(p->>'vendor','')), coalesce(nullif(trim(p->>'unit'),''),'each'), _num(p->'ml'), _num(p->'oz'), coalesce((p->>'age')::int, 0), left(trim(coalesce(p->>'break_group','')), 60), _item_tax(p->'tax'))
      returning id into iid;
  end if;
  for z in select * from jsonb_array_elements(p->'sizes') loop
    if nullif(z->>'id','') is not null then keep := keep || (z->>'id')::uuid; end if;
    u := regexp_replace(coalesce(z->>'upc',''), '\D', '', 'g');
    if length(trim(coalesce(z->>'name',''))) = 0 then raise exception 'every size needs a name, like Carton or Box'; end if;
    if coalesce((z->>'n')::int, 0) < 1 then raise exception 'how many in a %? Type a whole number, 1 or more', z->>'name'; end if;
    if u <> '' and length(u) not between 6 and 14 then raise exception 'the UPC on % should be 6 to 14 digits', z->>'name'; end if;
    perform _breaks_clean(z->'breaks', z->>'name');
    if u <> '' then
      other := _upc_owner(p_company, u, iid);
      if other is not null then raise exception 'UPC % is already on %', u, other; end if;
    end if;
    for x in select regexp_replace(e, '\D', '', 'g') from jsonb_array_elements_text(coalesce(z->'upcs','[]'::jsonb)) e loop
      if x = '' then continue; end if;
      if length(x) not between 6 and 14 then raise exception 'barcode % should be 6 to 14 digits', x; end if;
      other := _upc_owner(p_company, x, iid);
      if other is not null then raise exception 'barcode % is already on %', x, other; end if;
    end loop;
  end loop;
  with a as (select regexp_replace(coalesce(q->>'upc',''), '\D', '', 'g') bc from jsonb_array_elements(p->'sizes') q
             union all select regexp_replace(e, '\D', '', 'g') from jsonb_array_elements(p->'sizes') q, jsonb_array_elements_text(coalesce(q->'upcs','[]'::jsonb)) e)
  select count(*) - count(distinct a.bc) into v_pos from a where a.bc <> '';
  if v_pos > 0 then raise exception 'the same barcode is typed twice on this item'; end if;
  v_pos := 0;
  if not exists (select 1 from jsonb_array_elements(p->'sizes') q where coalesce((q->>'sells')::boolean, true)) then
    raise exception 'at least one size has to be one you sell'; end if;
  delete from item_sizes where item_id = iid and not (id = any(keep));
  delete from size_upcs where size_id in (select id from item_sizes where item_id = iid);
  update item_sizes set upc = '' where item_id = iid;          -- UPCs go back on below, so two sizes can swap them in one save
  for z in select * from jsonb_array_elements(p->'sizes') loop
    v_pos := v_pos + 1;
    u := regexp_replace(coalesce(z->>'upc',''), '\D', '', 'g');
    zid := nullif(z->>'id','')::uuid;
    if zid is not null and exists (select 1 from item_sizes where id = zid and item_id = iid) then
      update item_sizes set pos = v_pos, name = trim(z->>'name'), n = (z->>'n')::int, sells = coalesce((z->>'sells')::boolean, true), cost = _num(z->'cost'), breaks = _breaks_clean(z->'breaks', z->>'name'),
        prices = coalesce((select jsonb_object_agg(k, _num(v)) from jsonb_each(coalesce(z->'prices','{}'::jsonb)) e(k,v) where _num(v) is not null), '{}'::jsonb)
        where id = zid;
    else
      insert into item_sizes(item_id, company_id, pos, name, n, upc, cost, breaks, prices, sells)
        values (iid, p_company, v_pos, trim(z->>'name'), (z->>'n')::int, '', _num(z->'cost'), _breaks_clean(z->'breaks', z->>'name'),
          coalesce((select jsonb_object_agg(k, _num(v)) from jsonb_each(coalesce(z->'prices','{}'::jsonb)) e(k,v) where _num(v) is not null), '{}'::jsonb), coalesce((z->>'sells')::boolean, true))
        returning id into zid;
    end if;
    update item_sizes set upc = u where id = zid;
    insert into size_upcs(company_id, upc, size_id)
      select p_company, b, zid from (select distinct regexp_replace(e, '\D', '', 'g') b from jsonb_array_elements_text(coalesce(z->'upcs','[]'::jsonb)) e) t
      where b <> '' and b <> u;
  end loop;
  perform _log(p_company, case when isnew then 'item added' else 'item changed' end,
    jsonb_build_object('item', iid, 'name', trim(p->>'name'), 'before', before));
  return _item_json(iid, true);
end $$;

create or replace function app_catalog(p_company uuid, p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sp store_people := _store_me(p_company, p_customer); c customers; co companies; st jsonb; exact boolean; low int; rw jsonb; rr jsonb; prog jsonb; v numeric; idx int; nx jsonb;
begin
  select * into c from customers where id = p_customer;
  select * into co from companies where id = p_company;
  exact := coalesce((co.settings->'stock'->>'exact')::boolean, false);
  low := coalesce((co.settings->'stock'->>'low')::int, 5);
  select coalesce(jsonb_object_agg(x->>'item_id', x->'can_sell'), '{}'::jsonb) into st from jsonb_array_elements(_stock_raw(p_company)) x;
  -- Rewards: what this store gets now, and how close it is (shown only when the wholesaler shows rewards in the app).
  rw := _reward_for(c); rr := co.settings->'rewards';
  if coalesce((rr->>'on')::boolean, false) and coalesce((rr->>'show')::boolean, true) and not coalesce((c.reward->>'out')::boolean, false) then
    v := _rewards_value(c, rr, current_date - coalesce((rr->>'days')::int, 30), current_date);
    idx := coalesce((c.reward->>'lock')::int, (c.reward->>'level')::int);
    nx := (select x from jsonb_array_elements(rr->'levels') with ordinality t(x, n) where (n - 1) > coalesce(idx, -1) order by n limit 1);
    prog := jsonb_build_object('type', rr->>'type', 'goal', rr->>'goal', 'days', rr->'days', 'cats_out', rr->'cats_out', 'levels', rr->'levels',
      'now', rw, 'value', v, 'locked', c.reward ? 'lock', 'grace', coalesce((c.reward->>'grace')::boolean, false),
      'stay', case when idx is not null then _num(rr->'levels'->idx->'min') end, 'next', nx, 'by', (date_trunc('month', current_date) + interval '1 month - 1 day')::date);
  end if;
  return jsonb_build_object(
    'store', jsonb_build_object('name', c.name, 'store_no', c.store_no, 'state', c.state, 'terms', c.terms, 'app', c.app, 'licenses',
      coalesce((select jsonb_agg(jsonb_build_object('kind', l.kind, 'number', l.number, 'expires', l.expires)) from customer_licenses l where l.customer_id = c.id), '[]'::jsonb),
      'tobacco', c.tobacco),
    'me', _person_json(sp), 'reward', prog,
    'owes', case when sp.role <> 'orders' then _owes_now(c.id) end,
    'company', jsonb_build_object('name', co.name, 'phone', co.phone, 'home', (select state from company_states where company_id = co.id and is_home), 'lic_need', co.settings->'lic_need', 'remind_days', co.settings->'remind_days', 'exact', exact, 'no_adds', coalesce((co.settings->'stock'->>'no_adds')::boolean, false), 'tax', coalesce(co.settings->'tax', '{}'::jsonb)),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'category', i.category, 'photo', i.photo, 'unit', i.unit,
        'stock', case when exact then floor(coalesce((st->>(i.id::text))::numeric, 0) / greatest(ms.n, 1)) end,
        'tag', case when coalesce((st->>(i.id::text))::numeric, 0) <= 0 then 'out' when coalesce((st->>(i.id::text))::numeric, 0) <= low * greatest(ms.n, 1) then 'low' else 'in' end,
        'sizes', (select jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'n', z.n, 'upc', z.upc, 'upcs', coalesce((select jsonb_agg(u.upc) from size_upcs u where u.size_id = z.id), '[]'::jsonb),
            'price', _num(z.prices -> (c.level::text)), 'breaks', z.breaks,
            'rprice', case when rw->>'type' = 'level' then _num(z.prices -> ((rw->>'rate')::numeric::int::text)) end) order by z.pos, z.n)
          from item_sizes z where z.item_id = i.id and z.sells and _num(z.prices -> (c.level::text)) is not null),
        'single', coalesce((select y.upc from item_sizes y where y.item_id = i.id and y.n = 1 and y.upc <> '' limit 1), ''),
        'break_group', i.break_group, 'tax', i.tax) order by i.category, lower(i.name))
      from items i
      join lateral (select z.n from item_sizes z where z.item_id = i.id and z.sells order by z.pos, z.n limit 1) ms on true
      where i.company_id = p_company and i.active
        and exists (select 1 from item_sizes z where z.item_id = i.id and z.sells and _num(z.prices -> (c.level::text)) is not null)), '[]'::jsonb));
end $$;

create or replace function company_settings_set(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s jsonb := '{}'::jsonb; before jsonb; st text; ks jsonb; r text := _need(p_company, 'manager');
begin
  select settings into before from companies where id = p_company;
  if p ? 'lic_mode' then
    if p->>'lic_mode' not in ('warn','ask','off') then raise exception 'pick only warn, ask for a manager''s OK, or don''t warn at the Counter'; end if;
    if p->>'lic_mode' = 'off' and r <> 'owner' then raise exception 'only owners can turn off the warning at the Counter'; end if;
    s := s || jsonb_build_object('lic_mode', p->>'lic_mode'); end if;
  if p ? 'lic_need' then
    if jsonb_typeof(p->'lic_need') <> 'object' then raise exception 'pick licenses for each state'; end if;
    for st, ks in select * from jsonb_each(p->'lic_need') loop
      if not exists (select 1 from company_states where company_id = p_company and state = st) then raise exception 'you don''t sell in %', st; end if;
      if jsonb_typeof(ks) <> 'array' or exists (select 1 from jsonb_array_elements_text(ks) k where k not in ('resale','location','tobacco','vapor','hemp','beer'))
        then raise exception 'pick licenses from the list'; end if;
    end loop;
    s := s || jsonb_build_object('lic_need', p->'lic_need'); end if;
  if p ? 'remind_days' then
    if (p->>'remind_days')::int not between 0 and 120 then raise exception 'reminders can be 0 to 120 days ahead'; end if;
    s := s || jsonb_build_object('remind_days', (p->>'remind_days')::int); end if;
  if p ? 'default_level' then
    if not exists (select 1 from price_levels where company_id = p_company and n = (p->>'default_level')::int) then raise exception 'pick a price level'; end if;
    s := s || jsonb_build_object('default_level', (p->>'default_level')::int); end if;
  if p ? 'inv' then
    if jsonb_typeof(p->'inv') <> 'object' then raise exception 'invoice settings look wrong'; end if;
    if length(coalesce(p->'inv'->>'lic','')) > 600 or length(coalesce(p->'inv'->>'footer','')) > 600 or length(coalesce(p->'inv'->>'tax_text','')) > 120
      then raise exception 'that text is too long for the invoice'; end if;
    if coalesce((p->'inv'->>'copies')::int, 1) not between 1 and 5 then raise exception 'print 1 to 5 copies'; end if;
    s := s || jsonb_build_object('inv', (select jsonb_object_agg(k, v) from jsonb_each(p->'inv') x(k, v)
      where k in ('lic','msa','photos','barcodes','owes','sign','tax_line','tax_text','footer','after','copies'))); end if;
  if p ? 'stmt' then
    if r <> 'owner' then raise exception 'only owners can change monthly statements'; end if;
    if jsonb_typeof(p->'stmt') <> 'object' then raise exception 'statement settings look wrong'; end if;
    if coalesce((p->'stmt'->>'day')::int, 1) not in (1,2,3,5) then raise exception 'send on the 1st, 2nd, 3rd or 5th'; end if;
    if coalesce(p->'stmt'->>'who','owe') not in ('owe','all') then raise exception 'pick who gets statements'; end if;
    if length(coalesce(p->'stmt'->>'note','')) > 300 then raise exception 'the note is too long'; end if;
    s := s || jsonb_build_object('stmt', coalesce(before->'stmt','{}'::jsonb) || (select jsonb_object_agg(k, v) from jsonb_each(p->'stmt') x(k, v) where k in ('auto','day','who','copy','note'))); end if;
  if p ? 'rcpt' then
    if coalesce(p->'rcpt'->>'after','print') not in ('ask','print','email','both','none') then raise exception 'pick what happens after a payment'; end if;
    s := s || jsonb_build_object('rcpt', jsonb_build_object('after', coalesce(p->'rcpt'->>'after','print'))); end if;
  if p ? 'keep_back' then
    if r <> 'owner' then raise exception 'only owners can turn Kept back on or off'; end if;
    if jsonb_typeof(p->'keep_back') <> 'boolean' then raise exception 'turn Kept back on or off'; end if;
    s := s || jsonb_build_object('keep_back', p->'keep_back'); end if;
  if p ? 'stock' then
    if r <> 'owner' then raise exception 'only owners can change what the ordering app shows'; end if;
    if coalesce((p->'stock'->>'low')::int, 5) not between 0 and 999 then raise exception 'low can be 0 to 999'; end if;
    s := s || jsonb_build_object('stock', coalesce(before->'stock','{}'::jsonb) || (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(p->'stock') x(k, v) where k in ('exact','low','no_adds'))); end if;
  if p ? 'rewards' then
    if r <> 'owner' then raise exception 'only owners can change rewards'; end if;
    s := s || jsonb_build_object('rewards', _rewards_ok(p->'rewards') || jsonb_strip_nulls(jsonb_build_object('lastrun', before->'rewards'->'lastrun'))); end if;
  if p ? 'app' then
    if r <> 'owner' then raise exception 'only owners can change how the ordering app looks'; end if;
    if coalesce(p->'app'->>'color','') !~ '^(#[0-9A-Fa-f]{6})?$' then raise exception 'pick a color'; end if;
    s := s || jsonb_build_object('app', coalesce(before->'app','{}'::jsonb) || (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(p->'app') x(k, v) where k in ('color','logo'))); end if;
  if p ? 'tax' then
    if r <> 'owner' then raise exception 'only owners can change state rules'; end if;
    s := s || jsonb_build_object('tax', coalesce(before->'tax','{}'::jsonb) || _tax_ok(p_company, p->'tax')); end if;
  update companies set settings = settings || s where id = p_company;
  perform _log(p_company, 'settings changed', jsonb_build_object('before', before, 'after', s));
  return _company_json(p_company);
end $$;

revoke execute on function _tax_layout(text), _tax_rate(jsonb,date), _item_tax(jsonb), _sale_tax(uuid,uuid,jsonb,date), _sales_tax(), _tax_ok(uuid,jsonb) from public, anon, authenticated;

-- =====================================================================
-- Reports, part 1 (2026-11-30): the sales reports (Moiz: "yes build reports page"). One read for any dates: posted and
-- void invoices and credit memos with their lines (no costs). Owners and managers only. The math is in src/reports.js.
-- =====================================================================
create or replace function report_sales(p_company uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _need(p_company, 'manager');
  if p_to < p_from or p_to - p_from > 1100 then raise exception 'pick dates up to 3 years apart'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'number', s.number, 'kind', s.kind, 'status', s.status, 'date', s.invoice_date,
      'customer_id', s.customer_id, 'by', coalesce(nullif(s.posted_by, ''), s.by_name), 'total', s.total, 'source', s.source,
      'void_by', s.void_by, 'void_why', s.void_why, 'void_at', s.void_at,
      'lines', (select coalesce(jsonb_agg(jsonb_build_object('item_id', l->>'item_id', 'size_id', l->>'size_id', 'name', l->>'name', 'size', l->>'size',
          'category', l->>'category', 'shipped', (l->>'shipped')::numeric, 'total', (l->>'total')::numeric, 'reason', l->>'reason',
          'other', coalesce((l->>'other')::boolean, false))), '[]'::jsonb) from jsonb_array_elements(s.lines) l))
      order by s.invoice_date, s.number)
    from sales s where s.company_id = p_company and s.status in ('posted','void') and s.invoice_date between p_from and p_to), '[]'::jsonb);
end $$;
revoke execute on function report_sales(uuid,date,date) from public, anon;
grant execute on function report_sales(uuid,date,date) to authenticated;

-- =====================================================================
-- Reports, part 2 (2026-12-01): Profit + Money owed (Moiz approved the pictures, then "build it").
-- Every invoice / credit memo now saves what each line cost the moment it posts (sales.costs, one per line, by position),
-- so changing a cost later never changes old profit. Invoices posted before this have none: the reports use today's cost
-- and say "Estimated". Staff never see costs: _sale_json leaves them out.
-- =====================================================================
alter table sales add column if not exists costs jsonb;

create or replace function _sale_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(s) - 'company_id' - 'costs' || jsonb_build_object('customer', jsonb_build_object('id', c.id, 'name', c.name, 'store_no', c.store_no, 'city', c.city, 'level', c.level, 'terms', c.terms))
  from sales s join customers c on c.id = s.customer_id where s.id = p_id $$;

create or replace function _sale_costs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'posted' and new.costs is null and (tg_op = 'INSERT' or old.status is distinct from 'posted') then
    new.costs := coalesce((select jsonb_agg(case when coalesce((t.l->>'other')::boolean, false) or coalesce(t.l->>'size_id', '') = '' then null
        else (select to_jsonb(z.cost) from item_sizes z where z.id = (t.l->>'size_id')::uuid and z.company_id = new.company_id) end order by t.ord)
      from jsonb_array_elements(new.lines) with ordinality t(l, ord)), '[]'::jsonb);
  end if;
  return new;
end $$;
drop trigger if exists sales_cost on sales;
create trigger sales_cost before insert or update on sales for each row execute function _sale_costs();

-- Posted invoices and credit memos with each line's price, money off (quantity break + reward) and cost.
-- est = posted before costs were saved (today's cost is used). Owners and managers only.
create or replace function report_profit(p_company uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _need(p_company, 'manager');
  if p_to < p_from or p_to - p_from > 1100 then raise exception 'pick dates up to 3 years apart'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'number', s.number, 'kind', s.kind, 'status', s.status, 'date', s.invoice_date,
      'customer_id', s.customer_id, 'total', s.total, 'est', s.costs is null,
      'lines', (select coalesce(jsonb_agg(jsonb_build_object('item_id', t.l->>'item_id', 'size_id', t.l->>'size_id', 'name', t.l->>'name', 'size', t.l->>'size',
          'category', t.l->>'category', 'shipped', _num(t.l->'shipped'), 'total', _num(t.l->'total'), 'reason', t.l->>'reason',
          'other', coalesce((t.l->>'other')::boolean, false), 'price', _num(t.l->'price'), 'off', coalesce(_num(t.l->'off'), 0),
          'rew', coalesce(_num(t.l->'rew'), 0), 'rew_name', t.l->>'rew_name',
          'cost', case when s.costs is not null then _num(s.costs -> (t.ord::int - 1))
            when coalesce(t.l->>'size_id', '') = '' then null
            else (select z.cost from item_sizes z where z.id = (t.l->>'size_id')::uuid and z.company_id = p_company) end) order by t.ord), '[]'::jsonb)
        from jsonb_array_elements(s.lines) with ordinality t(l, ord)))
      order by s.invoice_date, s.number)
    from sales s where s.company_id = p_company and s.status = 'posted' and s.invoice_date between p_from and p_to), '[]'::jsonb);
end $$;
revoke execute on function report_profit(uuid,date,date) from public, anon;
grant execute on function report_profit(uuid,date,date) to authenticated;

-- Over credit limit and slow payers: every store with what it owes, its limit, past due by age, how many days it takes
-- to pay (payments in the last 90 days, by amount), its last payment and checks that came back in the last 90 days.
create or replace function report_payers(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c customers; o jsonb; owes numeric; rows jsonb := '[]'::jsonb;
begin
  perform _need(p_company, 'manager');
  for c in select * from customers where company_id = p_company and active order by name loop
    o := _open_items(c.id, current_date);
    owes := round(c.opening + coalesce((select sum(total) from sales where customer_id = c.id and status = 'posted'), 0)
      - coalesce((select sum(amount) from payments where customer_id = c.id and status = 'posted'), 0), 2);
    rows := rows || jsonb_build_array(jsonb_build_object('id', c.id, 'name', c.name, 'store_no', c.store_no, 'city', c.city, 'phone', c.phone,
      'terms', c.terms, 'due_days', _due_days(c.terms), 'credit_limit', c.credit_limit, 'owes', owes, 'past_due', o->'past_due',
      'past31', (o->'aging'->>'d60')::numeric + (o->'aging'->>'d90')::numeric + (o->'aging'->>'over')::numeric,
      'oldest', coalesce((select max((x->>'late')::int) from jsonb_array_elements(o->'invoices') x), 0),
      'pays_in', (select round(sum((p.received - s.invoice_date) * a.amount) / nullif(sum(a.amount), 0)) from pay_applies a
          join payments p on p.id = a.from_pay join sales s on s.id = a.to_sale
          where a.customer_id = c.id and p.status = 'posted' and s.kind = 'invoice' and p.received >= current_date - 90),
      'last_pay', (select jsonb_build_object('date', received, 'amount', amount) from payments where customer_id = c.id and status = 'posted' order by received desc, number desc limit 1),
      'bounced', coalesce((select jsonb_agg(jsonb_build_object('date', p.void_at::date, 'amount', p.amount, 'check_no', p.check_no) order by p.void_at desc)
          from payments p where p.customer_id = c.id and p.bounced and p.void_at >= now() - interval '90 days'), '[]'::jsonb)));
  end loop;
  return rows;
end $$;
revoke execute on function report_payers(uuid) from public, anon;
grant execute on function report_payers(uuid) to authenticated;

-- Target margin per category for Price check (owners only). p = {category: percent 0–100, or null to clear}.
create or replace function margins_set(p_company uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := _need(p_company, 'manager'); before jsonb; k text; v jsonb; out jsonb := '{}'::jsonb;
begin
  if r <> 'owner' then raise exception 'only owners can change target margins'; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'target margins look wrong'; end if;
  for k, v in select * from jsonb_each(p) loop
    if k not in ('cigarettes','cigars','otp','snuff','vapor','pouches','hemp','beer','other') then raise exception 'pick a category from the list'; end if;
    if _num(v) is null then continue; end if;
    if _num(v) < 0 or _num(v) > 100 then raise exception 'a target margin is 0 to 100%%'; end if;
    out := out || jsonb_build_object(k, round(_num(v), 1));
  end loop;
  select settings->'margins' into before from companies where id = p_company;
  update companies set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{margins}', out) where id = p_company;
  perform _log(p_company, 'target margins changed', jsonb_build_object('before', before, 'after', out));
  return out;
end $$;
revoke execute on function margins_set(uuid,jsonb) from public, anon;
grant execute on function margins_set(uuid,jsonb) to authenticated;
