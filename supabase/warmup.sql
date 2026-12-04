-- Apply after workspace.sql. Assign Smartlead inboxes to the intended workspace explicitly.
begin;
alter table public.crm_clients add column workspace_type text not null default 'campaign'
  check(workspace_type in ('campaign','warmup'));
alter table public.crm_clients alter column target drop not null,
  add constraint crm_campaign_workspace_target check(workspace_type='warmup' or target is not null);
create table public.crm_warmup_inboxes (
  id bigint primary key,client_id uuid not null references public.crm_clients(id), email text not null,
  provider text, status text, reputation text, search_tag text, target_per_day integer, configured_reply_rate integer,
  window_start date,window_end date,window_sent integer,window_received integer,window_inbox integer,window_spam integer,
  synced_at timestamptz
);
create index crm_warmup_inboxes_client on public.crm_warmup_inboxes(client_id);
create table public.crm_warmup_daily (
  inbox_id bigint not null references public.crm_warmup_inboxes(id),day date not null,
  sent integer check(sent>=0),replies integer check(replies>=0),rescued integer check(rescued>=0),
  primary key(inbox_id,day)
);
alter table public.crm_warmup_inboxes enable row level security;
alter table public.crm_warmup_daily enable row level security;
revoke all on public.crm_warmup_inboxes,public.crm_warmup_daily from public,anon,authenticated;
grant select,insert,update,delete on public.crm_warmup_inboxes,public.crm_warmup_daily to service_role;

create function public.crm_warmup_save(p_inbox bigint,p_email text,p_observed timestamptz,p_snapshot jsonb,p_days jsonb)
returns boolean language plpgsql set search_path=public,pg_temp as $$
begin
  update crm_warmup_inboxes set provider=p_snapshot->>'provider',status=p_snapshot->>'status',
    reputation=p_snapshot->>'reputation',search_tag=p_snapshot->>'searchTag',
    target_per_day=(p_snapshot->>'target')::int,configured_reply_rate=(p_snapshot->>'replyRate')::int,
    window_start=(p_snapshot->>'start')::date,window_end=(p_snapshot->>'end')::date,
    window_sent=(p_snapshot->>'sent')::int,window_received=(p_snapshot->>'received')::int,
    window_inbox=(p_snapshot->>'inbox')::int,window_spam=(p_snapshot->>'spam')::int,synced_at=p_observed
  where id=p_inbox and lower(email)=lower(p_email) and (synced_at is null or synced_at<=p_observed);
  if not found then return false; end if;
  insert into crm_warmup_daily as d (inbox_id,day,sent,replies,rescued)
    select p_inbox,r.day,r.sent,r.replies,r.rescued from jsonb_to_recordset(p_days) as r(day date,sent int,replies int,rescued int)
    on conflict(inbox_id,day) do update set sent=coalesce(excluded.sent,d.sent),
      replies=coalesce(excluded.replies,d.replies),rescued=coalesce(excluded.rescued,d.rescued);
  return true;
end $$;

create function public.crm_warmup_report(p_client uuid) returns jsonb language sql stable set search_path=public,pg_temp as $$
with boxes as (
  select i.*,a.first_day,a.last_day,a.sent,a.replies,a.rescued from crm_warmup_inboxes i left join lateral (
    select min(day) as first_day,max(day) as last_day,
      case when count(sent)=count(*) then sum(sent) end as sent,
      case when count(replies)=count(*) then sum(replies) end as replies,
      case when count(rescued)=count(*) then sum(rescued) end as rescued
    from crm_warmup_daily where inbox_id=i.id
  ) a on true where i.client_id=p_client
)
select coalesce(jsonb_agg(to_jsonb(boxes)-'client_id' order by email),'[]'::jsonb) from boxes
$$;
create function public.crm_warmup_activity(p_client uuid,p_inbox bigint,p_metric text,p_from date,p_until date,p_page int)
returns jsonb language sql stable set search_path=public,pg_temp as $$
with filtered as materialized (
  select d.day,d.sent,d.replies,d.rescued,i.id,i.email from crm_warmup_daily d join crm_warmup_inboxes i on i.id=d.inbox_id
  where i.client_id=p_client and (p_inbox is null or i.id=p_inbox) and (p_from is null or d.day>=p_from)
  and (p_until is null or d.day<p_until) and case p_metric when 'all' then true when 'sent' then d.sent>0
    when 'replies' then d.replies>0 when 'rescued' then d.rescued>0 else false end
), items as (select * from filtered order by day desc,email limit 50 offset (p_page::bigint*50))
select jsonb_build_object('total',(select count(*) from filtered),'rows',coalesce((select jsonb_agg(to_jsonb(items) order by day desc,email) from items),'[]'::jsonb))
$$;
create function public.crm_warmup_series(p_client uuid,p_unit text) returns jsonb language sql stable set search_path=public,pg_temp as $$
with bucket as (
 select date_trunc(p_unit,day::timestamp)::date as start,
   case when count(d.sent)=count(*) then sum(d.sent) end as sent,
   case when count(d.replies)=count(*) then sum(d.replies) end as replies,
   case when count(d.rescued)=count(*) then sum(d.rescued) end as rescued
 from crm_warmup_daily d join crm_warmup_inboxes i on i.id=d.inbox_id where i.client_id=p_client
 group by 1 order by 1 desc limit (case p_unit when 'day' then 30 when 'month' then 12 else 10 end)
)
select coalesce(jsonb_agg(to_jsonb(bucket)||jsonb_build_object('finish',(start + case p_unit when 'day' then interval '1 day' when 'month' then interval '1 month' else interval '1 year' end)::date) order by start),'[]'::jsonb) from bucket
$$;
revoke all on function public.crm_warmup_save(bigint,text,timestamptz,jsonb,jsonb),public.crm_warmup_report(uuid),
 public.crm_warmup_activity(uuid,bigint,text,date,date,int),public.crm_warmup_series(uuid,text) from public,anon,authenticated;
grant execute on function public.crm_warmup_save(bigint,text,timestamptz,jsonb,jsonb),public.crm_warmup_report(uuid),
 public.crm_warmup_activity(uuid,bigint,text,date,date,int),public.crm_warmup_series(uuid,text) to service_role;
commit;
