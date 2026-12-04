import {eq,fail,rest,rpc,smart} from './crm-services.mjs';

function count(value){
  if(value==null || value==='' || !/^\d+$/.test(String(value)))return null;
  const n=Number(value);return Number.isSafeInteger(n)&&n<=2147483647?n:null;
}
const validDate=s=>typeof s==='string' && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
export function warmupSnapshot(box,account,stats){
  if(Number(account?.id)!==Number(box.id)||Number(stats?.id)!==Number(box.id)||
     account.from_email?.toLowerCase()!==box.email.toLowerCase()||!Array.isArray(stats.stats_by_date))throw Error('Unexpected warmup source.');
  const dates=new Set();
  const days=stats.stats_by_date.map(row=>{
    const day=String(row.date).slice(0,10);
    if(!validDate(day)||dates.has(day))throw Error('Invalid daily warmup statistics.');
    dates.add(day);
    return {day,sent:count(row.sent_count),replies:count(row.reply_count),rescued:count(row.save_from_spam_count)};
  }).sort((a,b)=>a.day.localeCompare(b.day));
  const warmup=account.warmup_details||{};
  return {p_days:days,p_snapshot:{provider:account.type||null,status:warmup.status||null,reputation:warmup.warmup_reputation??null,
    searchTag:warmup.warmup_key_id||null,target:count(warmup.max_email_per_day),replyRate:count(warmup.reply_rate),
    start:days[0]?.day||null,end:days.at(-1)?.day||null,sent:count(stats.sent_count),
    received:count(stats.warmup_email_received_count),inbox:count(stats.inbox_count),spam:count(stats.spam_count)}};
}
export async function syncWarmup(){
  // Only configured IDs enter these workspaces, even if Smartlead also serves external clients.
  const boxes=await rest('crm_warmup_inboxes?select=id,email&order=synced_at.asc.nullsfirst,id.asc&limit=30');
  let failed=0;
  for(let i=0;i<boxes.length;i+=3){
    if(i>0)await new Promise(resolve=>setTimeout(resolve,2000));
    const results=await Promise.allSettled(boxes.slice(i,i+3).map(async box=>{
      const observed=new Date().toISOString(),path='email-accounts/'+box.id;
      const [account,stats]=await Promise.all([smart(path),smart(path+'/warmup-stats')]);
      await rpc('crm_warmup_save',{p_inbox:box.id,p_email:box.email,p_observed:observed,...warmupSnapshot(box,account,stats)});
    }));
    failed+=results.filter(r=>r.status==='rejected').length;
  }
  if(failed)fail(503,'Some warmup inboxes could not refresh. Their previous figures are retained.');
  return {checked:boxes.length};
}
export async function warmupDetail(client,p,action){
  const row=(await rest('crm_clients?select=workspace_type&id='+eq(client)))[0];
  if(row?.workspace_type!=='warmup')fail(404,'Warmup workspace unavailable.');
  if(action==='warmup-series'){
    const unit=p.get('unit')||'day';
    if(!['day','month','year'].includes(unit))fail(400,'Invalid time period.');
    return rpc('crm_warmup_series',{p_client:client,p_unit:unit});
  }
  const inbox=p.get('inbox'),metric=p.get('metric')||'all',start=p.get('start'),end=p.get('end'),page=Number(p.get('page')||0);
  if((inbox&&!/^[1-9]\d{0,14}$/.test(inbox))||!['all','sent','replies','rescued'].includes(metric)||
     (start&&!validDate(start))||(end&&!validDate(end))||(start&&end&&start>=end)||!Number.isSafeInteger(page)||page<0||page>100000)fail(400,'Invalid warmup activity filter.');
  return rpc('crm_warmup_activity',{p_client:client,p_inbox:inbox?Number(inbox):null,p_metric:metric,p_from:start,p_until:end,p_page:page});
}
