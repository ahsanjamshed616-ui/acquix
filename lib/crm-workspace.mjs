import {eq,fail,rest,rpc,smart} from './crm-services.mjs';
import {uuid} from './crm-accounts.mjs';

export function scope(account, requested) {
  if(!account.is_admin && requested && requested!==account.client_id) fail(403,'Access denied.');
  const id=account.is_admin ? requested : account.client_id;
  if(!uuid(id)) fail(400,'Select a client workspace.');
  return id;
}
const stages=['ready','quoted','won','lost'];
const joined='crm_campaigns!inner(client_id,name)';
export async function dashboard(clientId,params) {
  const where='&crm_campaigns.client_id='+eq(clientId);
  const stage=params.get('stage')||'all';
  const page=Number(params.get('page')||0);
  if(!Number.isSafeInteger(page)||page<0||page>100000||!['all',...stages].includes(stage)) fail(400,'Invalid pipeline view.');
  const [clients,campaigns,summary,buyers,events]=await Promise.all([
    rest('crm_clients?select=id,name,launched,target&id='+eq(clientId)),
    rest('crm_campaigns?select=id,name,status,sent,replies,metrics,synced_at,attempted_at,history_complete&order=name&client_id='+eq(clientId)),
    rpc('crm_summary',{p_client:clientId}),
    rest('crm_buyers?select=id,email,name,last_reply,qualified_at,outcome,po_value,currency,'+joined+where+'&qualified=is.true'+(stage==='all'?'':'&outcome='+eq(stage))+'&order=changed_at.desc,id.asc&offset='+(page*20)+'&limit=21'),
    rest('crm_events?select=kind,email,happened_at,detail,'+joined+where+'&order=happened_at.desc&limit=12')
  ]);
  if(!clients.length) fail(404,'Workspace not found.');
  return {client:clients[0],campaigns,summary,buyers:buyers.slice(0,20),more:buyers.length>20,events};
}
export async function outcome(clientId,d) {
  if(!uuid(d.buyer)||!stages.includes(d.stage)||!stages.includes(d.previous)) fail(400,'Choose a valid buyer and stage.');
  const record=(await rest('crm_buyers?select=id,campaign_id,'+joined+'&id='+eq(d.buyer)+'&qualified=is.true&crm_campaigns.client_id='+eq(clientId)))[0];
  if(!record) fail(404,'Buyer not found in this workspace.');
  const body={outcome:d.stage,changed_at:new Date().toISOString()};
  if(d.value!=null && d.value!==''){
    if(d.stage!=='won'||!/^\d{1,14}(\.\d{1,2})?$/.test(String(d.value))||!/^[A-Z]{3}$/.test(d.currency||'')) fail(400,'Enter a valid purchase order value and currency.');
    Object.assign(body,{po_value:d.value,currency:d.currency});
  } else {Object.assign(body,{po_value:null,currency:null});}
  const changed=await rest('crm_buyers?id='+eq(d.buyer)+'&campaign_id='+eq(record.campaign_id)+'&qualified=is.true&outcome='+eq(d.previous),{method:'PATCH',body,prefer:'return=representation'});
  if(!changed.length) fail(409,'This RFQ changed. Refresh the dashboard and try again.');
  return {saved:true};
}
export async function assign(clientId,id) {
  if(!Number.isSafeInteger(id)||id<1) fail(400,'Enter a valid Smartlead campaign ID.');
  const client=(await rest('crm_clients?select=id&id='+eq(clientId)))[0];
  if(!client) fail(404,'Workspace not found.');
  const campaign=await smart('campaigns/'+id);
  if(Number(campaign.id)!==id||!campaign.name) fail(404,'Smartlead could not confirm this campaign ID.');
  await rest('crm_campaigns',{method:'POST',body:{id,client_id:clientId,name:campaign.name,status:campaign.status||null}});
  return {assigned:true,name:campaign.name};
}
