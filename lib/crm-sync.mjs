import { createHmac, timingSafeEqual } from 'node:crypto';
import { env, eq, fail, rest, rpc, smart } from './crm-services.mjs';

import {webhookMail,syncRoster} from './crm-mail.mjs';

const kinds = new Set(['FIRST_EMAIL_SENT','EMAIL_SENT','MANUAL_REPLY_SENT','EMAIL_REPLY','LEAD_CATEGORY_UPDATED','EMAIL_BOUNCE','LEAD_UNSUBSCRIBED','CAMPAIGN_STATUS_CHANGED']);
const clipped = (v,n=500) => typeof v==='string' && v.trim() ? v.trim().slice(0,n) : null;
function instant(v) {
  const n = v ? Date.parse(v) : NaN;
  return Number.isFinite(n) ? new Date(n).toISOString() : null;
}
function categoryName(v) { return clipped(typeof v==='object' && v ? (v.name || v.label) : v,120); }
function matches(category,id) {
  return category?.toLowerCase() === (process.env.SMARTLEAD_RFQ_LABEL || 'Qualified RFQ').toLowerCase()
    || Boolean(process.env.SMARTLEAD_RFQ_CATEGORY_ID && String(id)===process.env.SMARTLEAD_RFQ_CATEGORY_ID);
}
export function verifyWebhook(raw, headers, secret, now=Date.now()) {
  const id=headers.get('webhook-id'), stamp=headers.get('webhook-timestamp');
  if (!id || id.length>200 || !/^\d{10,11}$/.test(stamp||'') || Math.abs(now/1000-Number(stamp))>300) fail(401,'Invalid signature.');
  if (!secret.startsWith('whsec_')) fail(503,'Signing is awaiting configuration.');
  const key=Buffer.from(secret.slice(6),'base64');
  if(key.length<24 || key.length>64) fail(503,'Signing is awaiting configuration.');
  const expected=createHmac('sha256',key).update(id+'.'+stamp+'.').update(raw).digest();
  const valid=(headers.get('webhook-signature')||'').split(/\s+/).some(entry=>{
    if(!entry.startsWith('v1,')) return false;
    const candidate=Buffer.from(entry.slice(3),'base64');
    return candidate.length===expected.length && timingSafeEqual(expected,candidate);
  });
  if(!valid) fail(401,'Invalid signature.');
  return id;
}
export function normalizeEvent(e,id) {
  if (!kinds.has(e.event_type) || e.is_test===true) return null;
  const kind=e.event_type, send=kind==='EMAIL_SENT'||kind==='FIRST_EMAIL_SENT'||kind==='MANUAL_REPLY_SENT', reply=kind==='EMAIL_REPLY';
  const at=instant(e.event_timestamp || e.reply_message?.time || e.sent_message?.time || e.time_replied || e.time_sent);
  if (!at) fail(422,'Missing event timestamp.');
  const email=clipped(e.sl_lead_email || e.lead_email || e.sl_email || e.to_email,254);
  const category=categoryName(e.lead_category || e.new_lead_category || e.reply_category || e.category_name || e.category);
  const cid=e.lead_category_id ?? e.new_lead_category_id ?? e.reply_category_id ?? e.category_id;
  const qualification=kind==='LEAD_CATEGORY_UPDATED' && (category || cid!=null);
  const positive=Boolean(qualification && matches(category,cid));
  const message=reply ? clipped(e.reply_message?.text,12000) : null;
  return {key:'hook:'+id, at, kind, email, name:clipped(e.lead_name || (send ? e.to_name : null)),
    category:qualification ? (category || String(cid)) : null, categoryAt:qualification ? at : null,
    qualified:positive, qualifiedAt:positive ? at:null, sent:send?at:null,reply:reply?at:null,
    message,detail:message || (qualification?category:null) || clipped(e.subject) || null};
}
export async function receive(request) {
  const raw=Buffer.from(await request.arrayBuffer());
  if(raw.length>1024*1024) fail(413,'Payload too large.');
  const key=verifyWebhook(raw,request.headers,env('SMARTLEAD_WEBHOOK_SECRET'));
  let event;
  try{event=JSON.parse(raw.toString('utf8'));}catch{fail(400,'Invalid JSON.');}
  const item=normalizeEvent(event,key);
  if (item && Number.isSafeInteger(Number(event.campaign_id)) && Number(event.campaign_id)>0) {
    await rpc('crm_ingest',{p_campaign:event.campaign_id,p_items:[item]});
    const mail=webhookMail(event);
    if(mail)await rpc('crm_save_mail',{p_campaign:event.campaign_id,p_items:[mail]});
  }
  return {received:true};
}
export function historyItem(row,observed) {
  const email=clipped(row.lead_email,254),sent=instant(row.sent_time),reply=instant(row.reply_time);
  if(!email || (!sent && !reply)) return null;
  const category=categoryName(row.lead_category);
  // A historical category has no qualification timestamp. Do not invent one for the guarantee.
  return {email,name:clipped(row.lead_name),at:reply||sent,sent,reply,category,categoryAt:category?observed:null,
    qualified:matches(category,row.lead_category_id),qualifiedAt:null};
}
async function reconcile(row) {
  const start=new Date().toISOString();
  // Compare-and-set keeps two workers from advancing the same history cursor.
  const claim=await rest('crm_campaigns?id='+eq(row.id)+'&attempted_at='+(row.attempted_at?eq(row.attempted_at):'is.null'),{
    method:'PATCH',body:{attempted_at:start},prefer:'return=representation'});
  if(!claim.length) return;
  const offset=row.history_offset;
  const [analytics,history]=await Promise.all([smart('campaigns/'+row.id+'/analytics'),smart('campaigns/'+row.id+'/statistics?limit=100&offset='+offset)]);
  if(Number(analytics.id)!==Number(row.id)||!Array.isArray(history.data)) fail(502,'Unexpected Smartlead history response.');
  const items=history.data.map(r=>historyItem(r,start)).filter(Boolean);
  if(items.length) await rpc('crm_ingest',{p_campaign:row.id,p_items:items});
  await syncRoster(row,start);
  const next=offset+history.data.length;
  const ended=history.data.length<100 || (history.total_stats!=null && next>=Number(history.total_stats));
  const count = v => v!=null && Number.isSafeInteger(Number(v)) && Number(v)>=0 ? Number(v):null;
  const metrics={};
  for(const key of ['unique_sent_count','open_count','click_count','bounce_count','unsubscribed_count','unique_open_count','unique_click_count']){
    metrics[key]=count(analytics[key]);
  }
  Object.assign(metrics,{leads:count(analytics.campaign_lead_stats?.total),interested:count(analytics.campaign_lead_stats?.interested)});
  await rest('crm_campaigns?id='+eq(row.id)+'&attempted_at='+eq(start),{method:'PATCH',body:{metrics,
    name:clipped(analytics.name)||row.name,status:clipped(analytics.status),sent:count(analytics.sent_count),replies:count(analytics.reply_count),
    synced_at:start,history_complete:row.history_complete||ended,history_offset:ended?0:next}});
}
export async function syncCampaigns(campaignId=null) {
  const filter=campaignId?'&id='+eq(campaignId):'';
  const rows=await rest('crm_campaigns?select=*&order=attempted_at.asc.nullsfirst,id.asc&limit=8&or=(attempted_at.is.null,attempted_at.lt.'+encodeURIComponent(new Date(Date.now()-120000).toISOString())+')'+filter);
  const failed=[];
  for(let i=0;i<rows.length;i+=2){
    const chunk=rows.slice(i,i+2);
    const results=await Promise.allSettled(chunk.map(reconcile));
    results.forEach((r,j)=>{if(r.status==='rejected')failed.push(chunk[j].id);});
  }
  if(failed.length) fail(503,'Some campaigns could not sync. Saved data was retained.');
  return {checked:rows.length};
}
