-- Reuse the CRM's existing Vault token and pg_cron/pg_net extensions.
select cron.schedule('acquix-warmup-refresh','3,18,33,48 * * * *', $job$
  select net.http_post(url:='https://acquix.co/api/crm?action=warmup-sync',
    headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name='crm_sync_token')),
    body:='{}'::jsonb,timeout_milliseconds:=55000);
$job$);
