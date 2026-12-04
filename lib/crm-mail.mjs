import {createHash} from 'node:crypto';
import {eq,fail,rest,rpc,smart} from './crm-services.mjs';

const clean = (value,max=500) => typeof value==='string' && value.trim() ? value.trim().slice(0,max) : null;
const asDate = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
function plain(html) {
  if(!html) return null;
  const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
  return String(html).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
    .replace(/<br\s*\/?>|<\/(div|p|tr|li)>/gi,'\n').replace(/<[^>]*>/g,'')
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(all,key)=>{
      if(key[0]!=='#') return entities[key.toLowerCase()];
      const number=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):Number(key.slice(1));
      return number>0 && number<=0x10ffff?String.fromCodePoint(number):all;
    }).replace(/\n{3,}/g,'\n\n').trim();
}
function message({email,name,direction,time,provider,sender,recipient,subject,text,html}) {
  const at=asDate(time);
  if(!at||!clean(email)||!direction) return null;
  const body=clean(text||plain(html),180000);
  const fingerprint=createHash('sha256').update([at,(body||subject||'').replace(/\s+/g,' ').trim()].join('|')).digest('hex');
  return {email:email.trim().toLowerCase(),name:clean(name),direction,at,provider:clean(provider,1024),
    fallback:fingerprint,sender:clean(sender,512),recipient:clean(recipient,512),subject:clean(subject,2000),body};
}
export function webhookMail(e) {
  const reply=e.event_type==='EMAIL_REPLY';
  if(!reply&&!['EMAIL_SENT','FIRST_EMAIL_SENT','MANUAL_REPLY_SENT'].includes(e.event_type))return null;
  const m=(reply?e.reply_message:e.sent_message)||{};
  const email=e.sl_lead_email||e.lead_email||e.sl_email||e.to_email;
  const mailbox=[e.from_email,e.to_email].find(v=>v && v.toLowerCase()!==email?.toLowerCase());
  return message({email,name:e.lead_name||(!reply?e.to_name:null),direction:reply?'reply':'sent',
    provider:m.message_id||(!reply?e.message_id:null),time:m.time||(reply?e.time_replied:e.time_sent)||e.event_timestamp,
    sender:m.from_email||(reply?email:mailbox),recipient:m.to_email||(reply?mailbox:email),
    subject:m.subject||e.subject||e.custom_subject,text:m.text,html:m.html||(reply?e.reply_body:e.custom_email_message)});
}
export function historyMail(row,contact) {
  const direction={SENT:'sent',REPLY:'reply'}[row.type];
  return message({email:contact.email,name:contact.name,direction,time:row.time,provider:row.message_id,
    sender:row.from,recipient:row.to,subject:row.subject,text:row.email_body_plain_text||row.email_body_text,html:row.email_body});
}
export function profile(row) {
  const lead=row.lead;
  if(!lead?.email || !Number.isSafeInteger(Number(lead.id)) || Number(lead.id)<1) return null;
  const custom=lead.custom_fields||{};
  return {id:Number(lead.id),email:lead.email,name:clean([lead.first_name,lead.last_name].filter(Boolean).join(' ')),
    company:clean(lead.company_name),phone:clean(lead.phone_number||custom.phone),website:clean(lead.website||lead.company_url),
    linkedin:clean(lead.linkedin_profile||custom.linkedin),location:clean(lead.location),jobTitle:clean(lead.job_title||custom.job_title||custom.title||custom['Job Title'])};
}
export async function syncRoster(row,start) {
  let offset=row.roster_offset||0;
  let complete=Boolean(row.roster_complete);
  const campaign='campaigns/'+row.id;
  // Commit a cursor after each bounded provider batch so interrupted runs resume.
  const batchSize=25;
  const deadline=Date.now()+14000;
  for(let page=0;page<12 && Date.now()<deadline;page++){
    const result=await smart(campaign+'/leads?offset='+offset+'&limit='+batchSize);
    if(!Array.isArray(result.data)) fail(502,'Smartlead returned an unreadable prospect list.');
    const contacts=result.data.map(profile).filter(Boolean);
    if(contacts.length){
      await rpc('crm_save_contacts',{p_campaign:row.id,p_contacts:contacts});
      const categoryRows=result.data.filter(r=>r.lead?.email && Object.hasOwn(r,'lead_category_id')).map(r=>({
        email:r.lead.email,at:start,category:r.lead_category_id==null?'Uncategorized':String(r.lead_category_id),categoryAt:start,
        qualified:Boolean(process.env.SMARTLEAD_RFQ_CATEGORY_ID && String(r.lead_category_id)===process.env.SMARTLEAD_RFQ_CATEGORY_ID)
      }));
      if(categoryRows.length)await rpc('crm_ingest',{p_campaign:row.id,p_items:categoryRows});
    }
    if(contacts.length){
      const batch=contacts;
      let histories;
      if(batch.length===1){
        const lead=batch[0];
        histories={[lead.id]:await smart(campaign+'/leads/'+lead.id+'/message-history?show_plain_text_response=true')};
      }else{
        histories=await smart(campaign+'/message-history-for-leads/bbfbdsFGHlBr76ruhjvh6fhHL',{lead_ids:batch.map(lead=>lead.id)});
      }
      if(!histories || typeof histories!=='object'||Array.isArray(histories))fail(502,'Smartlead returned unreadable email history.');
      const messages=[];
      for(const lead of batch){
        const history=histories[lead.id];
        if(history==null)continue;
        if(!Array.isArray(history.history))fail(502,'Smartlead returned unreadable email history.');
        messages.push(...history.history.map(m=>historyMail(m,lead)).filter(Boolean));
      }
      for(let j=0;j<messages.length;j+=20)await rpc('crm_save_mail',{p_campaign:row.id,p_items:messages.slice(j,j+20)});
    }
    const next=offset+result.data.length;
    const end=result.data.length<batchSize || (result.total_leads!=null && next>=Number(result.total_leads));
    offset=end?0:next; complete=complete||end;
    const saved=await rest('crm_campaigns?id='+eq(row.id)+'&attempted_at='+eq(start),{
      method:'PATCH',body:{roster_offset:offset,roster_complete:complete},prefer:'return=representation'});
    if(!saved?.length||end)break;
  }
}
