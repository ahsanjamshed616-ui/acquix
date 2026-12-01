-- Run after adding crm_sync_token to Supabase Vault (same value as CRM_SYNC_TOKEN in Vercel).
create extension if not exists pg_cron;
create extension if not exists pg_net;
do $$
begin
  if not exists (select 1 from vault.decrypted_secrets where name='crm_sync_token') then
    raise exception 'Add crm_sync_token in Supabase Vault before scheduling';
  end if;
end $$;
select cron.schedule('acquix-smartlead-reconcile','*/15 * * * *', $job$
  select net.http_post(url := 'https://acquix.co/api/crm?action=sync',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name='crm_sync_token')),
    body := '{}'::jsonb, timeout_milliseconds := 55000);
$job$);
