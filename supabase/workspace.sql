-- Run after crm.sql. The portal's authenticated server is the only Data API caller.
begin;
alter table public.crm_campaigns add column roster_offset integer not null default 0,
  add column roster_complete boolean not null default false;
alter table public.crm_buyers add column provider_id bigint, add column company text,
  add column phone text, add column website text, add column linkedin text, add column location text,
  add column job_title text;

create table public.crm_mail (
  id uuid primary key default gen_random_uuid(),
  buyer_id uuid not null references public.crm_buyers(id),
  direction text not null check(direction in ('sent','reply')),
  occurred_at timestamptz not null, provider_key text, fallback_key text not null,
  sender text, recipient text, subject text, body text
);
create unique index crm_mail_provider on public.crm_mail(buyer_id,direction,provider_key) where provider_key is not null;
create unique index crm_mail_fallback on public.crm_mail(buyer_id,direction,fallback_key) where provider_key is null;
create index crm_mail_buyer_time on public.crm_mail(buyer_id,occurred_at desc,id desc);
create index crm_mail_time on public.crm_mail(occurred_at desc,id desc);
alter table public.crm_mail enable row level security;
revoke all on public.crm_mail from public, anon, authenticated;
grant select,insert,update,delete on public.crm_mail to service_role;

create function public.crm_save_contacts(p_campaign bigint,p_contacts jsonb) returns void
language plpgsql set search_path=public,pg_temp as $$
declare r jsonb;
begin
  if not exists(select from crm_campaigns where id=p_campaign) then return; end if;
  for r in select value from jsonb_array_elements(p_contacts) loop
    insert into crm_buyers as b(campaign_id,email,name,provider_id,company,phone,website,linkedin,location,job_title,changed_at)
    values(p_campaign,lower(trim(r->>'email')),r->>'name',(r->>'id')::bigint,r->>'company',r->>'phone',r->>'website',
      r->>'linkedin',r->>'location',r->>'jobTitle',now())
    on conflict(campaign_id,email) do update set name=coalesce(excluded.name,b.name),provider_id=excluded.provider_id,
      company=excluded.company,phone=excluded.phone,website=excluded.website,linkedin=excluded.linkedin,
      location=excluded.location,job_title=excluded.job_title;
  end loop;
end $$;

create function public.crm_save_mail(p_campaign bigint,p_items jsonb) returns void
language plpgsql set search_path=public,pg_temp as $$
declare m jsonb; prospect uuid; existing uuid; moment timestamptz;
begin
  if not exists(select from crm_campaigns where id=p_campaign) then return; end if;
  for m in select value from jsonb_array_elements(p_items) loop
    moment := (m->>'at')::timestamptz;
    -- The buyer row serializes webhook and backfill for the same prospect.
    insert into crm_buyers as b(campaign_id,email,name,contacted_at,replied_at,changed_at)
    values(p_campaign,lower(trim(m->>'email')),m->>'name',case when m->>'direction'='sent' then moment end,
      case when m->>'direction'='reply' then moment end,moment)
    on conflict(campaign_id,email) do update set contacted_at=least(b.contacted_at,excluded.contacted_at),
      replied_at=greatest(b.replied_at,excluded.replied_at),changed_at=greatest(b.changed_at,excluded.changed_at)
    returning id into prospect;

    select id into existing from crm_mail where buyer_id=prospect and direction=m->>'direction'
      and ((m->>'provider' is not null and provider_key=m->>'provider')
        or (fallback_key=m->>'fallback' and (provider_key is null or m->>'provider' is null)))
      order by (provider_key=m->>'provider') desc nulls last,id limit 1;
    if existing is null then
      insert into crm_mail(buyer_id,direction,occurred_at,provider_key,fallback_key,sender,recipient,subject,body)
      values(prospect,m->>'direction',moment,m->>'provider',m->>'fallback',m->>'sender',m->>'recipient',m->>'subject',m->>'body');
    else
      update crm_mail set provider_key=coalesce(provider_key,m->>'provider'),sender=coalesce(m->>'sender',sender),
        recipient=coalesce(m->>'recipient',recipient),subject=coalesce(m->>'subject',subject),
        body=coalesce(body,m->>'body') where id=existing;
    end if;
  end loop;
end $$;

create view public.crm_directory with (security_invoker=true) as
select b.id,b.email,b.name,b.company,b.phone,b.website,b.linkedin,b.location,b.job_title,
  b.contacted_at,b.replied_at,b.qualified,b.qualified_at,b.campaign_id,c.name as campaign,c.client_id,
  case when b.qualified then 'qualified' when b.replied_at is not null then 'replied'
       when b.contacted_at is not null then 'reached' else 'not-reached' end as status
from crm_buyers b join crm_campaigns c on c.id=b.campaign_id;
create view public.crm_correspondence with (security_invoker=true) as
select m.*,d.name,d.email,d.company,d.phone,d.campaign,d.campaign_id,d.client_id
from crm_mail m join crm_directory d on d.id=m.buyer_id;
revoke all on public.crm_directory,public.crm_correspondence from public,anon,authenticated;
grant select on public.crm_directory,public.crm_correspondence to service_role;

create function public.crm_overview_counts(p_client uuid) returns jsonb
language sql stable set search_path=public,pg_temp as $$
select jsonb_build_object('sent',count(*) filter(where d.contacted_at is not null),
  'replies',count(*) filter(where d.replied_at is not null),'qualified',count(*) filter(where d.qualified),
  'unreached',count(*) filter(where d.status='not-reached'),'reached',count(*) filter(where d.status='reached'),
  'replied',count(*) filter(where d.status='replied'),'total',count(*),
  'first30',count(*) filter(where d.qualified and d.qualified_at >= c.launched::timestamp at time zone 'UTC'
    and d.qualified_at < (c.launched+30)::timestamp at time zone 'UTC'))
from crm_directory d join crm_clients c on c.id=d.client_id where d.client_id=p_client
$$;

create function public.crm_prospect_page(p_client uuid,p_filter text,p_search text,p_campaign bigint,
  p_start date,p_end date,p_page integer) returns jsonb language sql stable set search_path=public,pg_temp as $$
with filtered as materialized (
 select d.* from crm_directory d where d.client_id=p_client and (p_campaign is null or d.campaign_id=p_campaign)
   and (p_search='' or strpos(lower(concat_ws(' ',d.name,d.email,d.company,d.phone,d.job_title,d.campaign)),lower(p_search))>0)
   and case p_filter when 'all' then true when 'sent' then d.contacted_at is not null
      when 'replies' then d.replied_at is not null else d.status=p_filter end
   and (p_start is null or case when p_filter='qualified' then d.qualified_at>=p_start::timestamp at time zone 'UTC'
       and d.qualified_at<p_end::timestamp at time zone 'UTC' else exists (
       select from crm_mail m where m.buyer_id=d.id and m.direction=case when p_filter='replies' then 'reply' else 'sent' end
       and m.occurred_at>=p_start::timestamp at time zone 'UTC' and m.occurred_at<p_end::timestamp at time zone 'UTC') end)
), page as (
 select * from filtered order by lower(coalesce(name,email)),id limit 50 offset (p_page::bigint * 50)
)
select jsonb_build_object('total',(select count(*) from filtered),'rows',coalesce((
  select jsonb_agg((to_jsonb(p)-'client_id')||jsonb_build_object('message_id',(
    select m.id from crm_mail m where m.buyer_id=p.id
      and (p_filter not in ('sent','replies') or m.direction=case p_filter when 'sent' then 'sent' else 'reply' end)
      and (p_start is null or p_filter='qualified' or (m.occurred_at>=p_start::timestamp at time zone 'UTC' and m.occurred_at<p_end::timestamp at time zone 'UTC'))
      order by m.occurred_at desc,m.id desc limit 1)) order by lower(coalesce(p.name,p.email)),p.id)
  from page p),'[]'::jsonb))
$$;

create function public.crm_activity_series(p_client uuid,p_unit text) returns jsonb
language sql stable set search_path=public,pg_temp as $$
with bounds as (
 select date_trunc(p_unit,now() at time zone 'UTC') as last,
  case p_unit when 'day' then interval '1 day' when 'month' then interval '1 month' else interval '1 year' end as stride,
  case p_unit when 'day' then 13 when 'month' then 11 else 4 end as prior
), buckets as (select t,t+stride as until from bounds,generate_series(last-prior*stride,last,stride) t),
events as (
 select occurred_at at time zone 'UTC' as stamp,direction as kind from crm_correspondence where client_id=p_client
 union all select qualified_at at time zone 'UTC','qualified' from crm_directory where client_id=p_client and qualified and qualified_at is not null
), points as (select t::date as start,until::date as finish,count(*) filter(where kind='sent') as sent,
  count(*) filter(where kind='reply') as replies,count(*) filter(where kind='qualified') as qualified
  from buckets left join events on stamp>=t and stamp<until group by t,until)
select coalesce(jsonb_agg(to_jsonb(points) order by start),'[]'::jsonb) from points
$$;
revoke all on function public.crm_save_contacts(bigint,jsonb),public.crm_save_mail(bigint,jsonb),
  public.crm_overview_counts(uuid),public.crm_prospect_page(uuid,text,text,bigint,date,date,integer),
  public.crm_activity_series(uuid,text) from public,anon,authenticated;
grant execute on function public.crm_save_contacts(bigint,jsonb),public.crm_save_mail(bigint,jsonb),
  public.crm_overview_counts(uuid),public.crm_prospect_page(uuid,text,text,bigint,date,date,integer),
  public.crm_activity_series(uuid,text) to service_role;
commit;
