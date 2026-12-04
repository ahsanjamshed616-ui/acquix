import {eq,fail,rest,rpc,smart} from './crm-services.mjs';
import {uuid} from './crm-accounts.mjs';

export function scope(account, requested) {
  if(!account.is_admin && requested && requested!==account.client_id) fail(403,'Access denied.');
  const id=account.is_admin ? requested : account.client_id;
  if(!uuid(id)) fail(400,'Select a client workspace.');
  return id;
}
const mailFields='id,buyer_id,direction,occurred_at,name,email,company,phone,subject,campaign';
const filters=['all','not-reached','reached','replied','qualified','sent','replies'];
function pageNumber(params) {
  const page=Number(params.get('page')||0);
  if(!Number.isSafeInteger(page)||page<0||page>100000)fail(400,'Choose a valid page.');
  return page;
}
function validDate(value) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))return false;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(+date)&&date.toISOString().slice(0,10)===value;
}
export async function dashboard(clientId) {
  const where='&client_id='+eq(clientId);
  const clients=await rest('crm_clients?select=id,name,launched,target,workspace_type&id='+eq(clientId));
  if(!clients.length)fail(404,'Workspace not found.');
  if(clients[0].workspace_type==='warmup'){
    return {client:clients[0],warmup:await rpc('crm_warmup_report',{p_client:clientId}),activity:[],campaigns:[]};
  }
  const [campaigns,summary,activity]=await Promise.all([
    rest('crm_campaigns?select=id,name,synced_at,roster_complete&order=name'+where),
    rpc('crm_overview_counts',{p_client:clientId}),
    rest('crm_correspondence?select='+mailFields+where+'&order=occurred_at.desc,id.desc&limit=10')
  ]);
  return {client:clients[0],campaigns,summary,activity};
}
export async function prospects(clientId,p) {
  const filter=p.get('filter')||'all', search=(p.get('q')||'').trim();
  const campaign=p.get('campaign'),start=p.get('start'),end=p.get('end');
  if(!filters.includes(filter)||search.length>180 || (campaign && !/^[1-9]\d{0,14}$/.test(campaign)) ||
    ((start||end)&&(!validDate(start)||!validDate(end)||start>=end||!['sent','replies','qualified'].includes(filter))))fail(400,'Invalid prospect filter.');
  return rpc('crm_prospect_page',{p_client:clientId,p_filter:filter,p_search:search,p_campaign:campaign?Number(campaign):null,
    p_start:start,p_end:end,p_page:pageNumber(p)});
}
export async function correspondence(clientId,p,action) {
  const id=p.get('id');
  if(!uuid(id))fail(400,'Invalid record.');
  const scope='&client_id='+eq(clientId);
  if(action==='email'){
    const rows=await rest('crm_correspondence?select='+mailFields+',sender,recipient,body&id='+eq(id)+scope);
    if(!rows.length)fail(404,'Email unavailable in this workspace.');
    return {email:rows[0]};
  }
  const [rows,messages]=await Promise.all([
    rest('crm_directory?select=id,name,email,phone,company,website,linkedin,location,job_title,campaign,status&id='+eq(id)+scope),
    rest('crm_correspondence?select='+mailFields+'&buyer_id='+eq(id)+scope+'&order=occurred_at.desc,id.desc&limit=51&offset='+pageNumber(p)*50)
  ]);
  if(!rows.length)fail(404,'Prospect unavailable in this workspace.');
  return {lead:rows[0],messages:messages.slice(0,50),more:messages.length>50};
}
export function analytics(clientId,p) {
  const unit=p.get('unit')||'day';
  if(!['day','month','year'].includes(unit))fail(400,'Invalid reporting period.');
  return rpc('crm_activity_series',{p_client:clientId,p_unit:unit});
}
export async function assign(clientId,id) {
  if(!Number.isSafeInteger(id)||id<1) fail(400,'Enter a valid Smartlead campaign ID.');
  const client=(await rest('crm_clients?select=id,workspace_type&id='+eq(clientId)))[0];
  if(!client) fail(404,'Workspace not found.');
  if(client.workspace_type==='warmup')fail(400,'Warmup uses assigned inboxes.');
  const campaign=await smart('campaigns/'+id);
  if(Number(campaign.id)!==id||!campaign.name) fail(404,'Smartlead could not confirm this campaign ID.');
  await rest('crm_campaigns',{method:'POST',body:{id,client_id:clientId,name:campaign.name,status:campaign.status||null}});
  return {assigned:true,name:campaign.name};
}
