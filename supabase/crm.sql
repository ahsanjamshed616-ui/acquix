-- Run once in the Acquix Supabase project, using its SQL editor.
begin;
create table public.crm_clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  launched date not null,
  target integer not null check (target > 0)
);
create table public.crm_accounts (
  id uuid primary key references auth.users(id) on delete cascade,
  handle text not null unique check (handle ~ '^[a-z0-9][a-z0-9._-]{2,63}$'),
  client_id uuid references public.crm_clients,
  is_admin boolean not null default false,
  active boolean not null default true,
  must_change boolean not null default true,
  valid_after bigint not null default 0,
  check (is_admin = (client_id is null))
);
create table public.crm_campaigns (
  id bigint primary key,
  client_id uuid not null references public.crm_clients,
  name text not null,
  status text, sent integer, replies integer, metrics jsonb not null default '{}'::jsonb,
  synced_at timestamptz, attempted_at timestamptz,
  history_offset integer not null default 0,
  history_complete boolean not null default false
);
create table public.crm_buyers (
  id uuid primary key default gen_random_uuid(),
  campaign_id bigint not null references public.crm_campaigns,
  email text not null, name text, contacted_at timestamptz, replied_at timestamptz,
  last_reply text, category text, category_at timestamptz, qualified boolean not null default false,
  qualified_at timestamptz, outcome text not null default 'ready' check(outcome in ('ready','quoted','won','lost')),
  po_value numeric(16,2) check(po_value >= 0), currency text, changed_at timestamptz not null,
  unique(campaign_id,email)
);
create table public.crm_events (
  event_key text primary key, campaign_id bigint not null references public.crm_campaigns,
  email text, kind text not null, happened_at timestamptz not null, detail text
);
create index on public.crm_events(campaign_id,happened_at desc);
create index on public.crm_buyers(campaign_id,changed_at desc);
create index on public.crm_campaigns(client_id);
alter table public.crm_clients enable row level security;
alter table public.crm_accounts enable row level security;
alter table public.crm_campaigns enable row level security;
alter table public.crm_buyers enable row level security;
alter table public.crm_events enable row level security;
revoke all on public.crm_clients,public.crm_accounts,public.crm_campaigns,public.crm_buyers,public.crm_events from anon,authenticated,public;
grant select,insert,update,delete on public.crm_clients,public.crm_accounts,public.crm_campaigns,public.crm_buyers,public.crm_events to service_role;

-- Event receipt and buyer projection share one transaction. Unassigned campaigns are ignored.
create function public.crm_ingest(p_campaign bigint,p_items jsonb)
returns void language plpgsql set search_path = public,pg_temp as $$
declare e jsonb; at_time timestamptz; mail text; q boolean;
begin
  if not exists(select 1 from crm_campaigns where id=p_campaign) then return; end if;
  for e in select value from jsonb_array_elements(p_items) loop
    at_time := (e->>'at')::timestamptz;
    mail := lower(nullif(trim(e->>'email'),''));
    if e ? 'key' then
      insert into crm_events values(e->>'key',p_campaign,mail,e->>'kind',at_time,e->>'detail') on conflict do nothing;
      if not found then continue; end if;
    end if;
    if mail is null then continue; end if;
    q := coalesce((e->>'qualified')::boolean,false);
    insert into crm_buyers as b(campaign_id,email,name,contacted_at,replied_at,last_reply,category,category_at,qualified,qualified_at,changed_at)
    values(p_campaign,mail,e->>'name',(e->>'sent')::timestamptz,(e->>'reply')::timestamptz,e->>'message',e->>'category',
      (e->>'categoryAt')::timestamptz,q,(e->>'qualifiedAt')::timestamptz,at_time)
    on conflict(campaign_id,email) do update set
      name=coalesce(excluded.name,b.name),
      contacted_at=least(b.contacted_at,excluded.contacted_at),
      replied_at=greatest(b.replied_at,excluded.replied_at),
      last_reply=case when excluded.last_reply is not null and (b.replied_at is null or excluded.replied_at >= b.replied_at)
                      then excluded.last_reply else b.last_reply end,
      category=case when excluded.category_at >= coalesce(b.category_at,'-infinity') then excluded.category else b.category end,
      qualified=case when excluded.category_at >= coalesce(b.category_at,'-infinity') then excluded.qualified else b.qualified end,
      qualified_at=case
        when excluded.qualified and excluded.qualified_at is not null and b.qualified and b.qualified_at is null then excluded.qualified_at
        when excluded.category_at >= coalesce(b.category_at,'-infinity') and excluded.qualified then coalesce(b.qualified_at,excluded.qualified_at)
        when excluded.category_at >= coalesce(b.category_at,'-infinity') then null else b.qualified_at end,
      category_at=greatest(b.category_at,excluded.category_at),
      changed_at=greatest(b.changed_at,excluded.changed_at);
  end loop;
end $$;

create function public.crm_summary(p_client uuid) returns jsonb language sql stable set search_path=public,pg_temp as $$
select jsonb_build_object(
  'buyers',count(distinct b.email) filter(where b.contacted_at is not null),
  'responses',count(distinct b.email) filter(where b.replied_at is not null),
  'ready',count(*) filter(where b.qualified and b.outcome='ready'),
  'rfqs',count(*) filter(where b.qualified and b.qualified_at >= (c.launched::timestamp at time zone 'UTC')),
  'first30',count(*) filter(where b.qualified and b.qualified_at >= (c.launched::timestamp at time zone 'UTC')
      and b.qualified_at < ((c.launched+30)::timestamp at time zone 'UTC')),
  'won',count(*) filter(where b.outcome='won')
) from crm_clients c left join crm_campaigns g on g.client_id=c.id left join crm_buyers b on b.campaign_id=g.id
where c.id=p_client
$$;
revoke all on function public.crm_ingest(bigint,jsonb),public.crm_summary(uuid) from public,anon,authenticated;
grant execute on function public.crm_ingest(bigint,jsonb),public.crm_summary(uuid) to service_role;
create table public.crm_login_windows (
  bucket text primary key, window_at timestamptz not null, tries integer not null
);
alter table public.crm_login_windows enable row level security;
revoke all on public.crm_login_windows from public,anon,authenticated;
grant select,insert,update,delete on public.crm_login_windows to service_role;
create function public.crm_login_allowed(p_bucket text, p_limit integer) returns boolean
language plpgsql set search_path=public,pg_temp as $$
declare n integer;
begin
  delete from crm_login_windows where window_at < now() - interval '1 hour';
  insert into crm_login_windows as w values(p_bucket,now(),1)
  on conflict(bucket) do update set
    tries=case when w.window_at <= now()-interval '5 minutes' then 1 else w.tries+1 end,
    window_at=case when w.window_at <= now()-interval '5 minutes' then now() else w.window_at end
  returning tries into n;
  return n<=p_limit;
end $$;
create function public.crm_provision(p_user uuid,p_handle text,p_name text,p_launch date,p_target integer)
returns uuid language plpgsql set search_path=public,pg_temp as $$
declare company uuid;
begin
  insert into crm_clients(name,launched,target) values(p_name,p_launch,p_target) returning id into company;
  insert into crm_accounts(id,handle,client_id) values(p_user,p_handle,company);
  return company;
end $$;
revoke all on function public.crm_login_allowed(text,integer),public.crm_provision(uuid,text,text,date,integer) from public,anon,authenticated;
grant execute on function public.crm_login_allowed(text,integer),public.crm_provision(uuid,text,text,date,integer) to service_role;
commit;
