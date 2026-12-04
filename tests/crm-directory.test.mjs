import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {historyMail,webhookMail} from '../lib/crm-mail.mjs';

test('exact sent email, follow-up and reply stay distinct across delivery paths and clients',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);');
  for(const file of ['crm','workspace'])await db.exec(await readFile(new URL('../supabase/'+file+'.sql',import.meta.url),'utf8'));
  const a='10000000-0000-4000-8000-000000000001',b='20000000-0000-4000-8000-000000000002';
  await db.query("insert into crm_clients values ($1,'A',current_date,10),($2,'B',current_date,10)",[a,b]);
  await db.query("insert into crm_campaigns(id,client_id,name) values(1,$1,'A campaign'),(2,$2,'B campaign')",[a,b]);
  await db.exec('set role authenticated');
  for(const target of ['crm_directory','crm_correspondence','crm_mail'])await assert.rejects(db.exec('select * from '+target),/permission denied/);
  await assert.rejects(db.query('select crm_overview_counts($1)',[a]),/permission denied/);
  await db.exec('reset role;set role service_role');
  const email='buyer@example.invalid',seller='sales@example.invalid',contact={email,name:'Buyer'};
  const time=new Date().toISOString(),later=new Date(Date.parse(time)+1000).toISOString();
  const orig={event_type:'EMAIL_SENT',to_email:email,from_email:seller,subject:'First email',sent_message:{message_id:'<one>',text:'One',time}};
  const inc={...orig,event_type:'EMAIL_REPLY',sl_lead_email:email,subject:'Re: First email',reply_message:{text:'A reply',time:later}};
  const history=(type,id,subject,body,at)=>historyMail({type,stats_id:'shared',message_id:id,subject,email_body:'<p>'+body+'</p>',time:at,from:type==='SENT'?seller:email,to:type==='SENT'?email:seller},contact);
  const save=(campaign,rows)=>db.query('select crm_save_mail($1,$2)',[campaign,JSON.stringify(rows)]);
  await save(1,[webhookMail(orig),webhookMail(inc)]);
  const initial=(await db.query("select id from crm_mail where direction='reply'")).rows[0].id;
  await save(1,[history('SENT','<one>','First email','One',time),history('REPLY','<two>','Re: First email','A reply',later),history('SENT','<three>','Follow up','Following up',later)]);
  await save(2,[history('SENT','<one>','Another client','Private',time)]);
  const mails=(await db.query('select * from crm_correspondence where client_id=$1 order by occurred_at',[a])).rows;
  assert.equal(mails.length,3);assert.equal(new Set(mails.map(r=>r.id)).size,3);
  assert.equal(mails.find(r=>r.subject==='Re: First email').id,initial);
  assert.equal(mails.find(r=>r.id===initial).sender,email);
  assert(!mails.some(r=>r.body==='Private'));
  const profiles=Array.from({length:2000},(_,i)=>({id:i+100,email:'directory'+i+'@example.invalid',company:'Works '+i}));
  await db.query('select crm_save_contacts(1,$1)',[JSON.stringify(profiles)]);
  const page=async(filter,n,search='',start=null,end=null)=>(await db.query('select crm_prospect_page($1,$2,$3,null,$4,$5,$6) as p',[a,filter,search,start,end,n])).rows[0].p;
  assert.equal((await page('all',40)).rows.length,1);assert.equal((await page('not-reached',0)).total,2000);
  assert.equal((await page('sent',0)).rows[0].message_id,mails.find(r=>r.subject==='Follow up').id);
  assert.equal((await page('replies',0)).rows[0].message_id,initial);assert.equal((await page('all',0,'Works 1999')).total,1);
  for(const unit of ['day','month','year']){
   const buckets=(await db.query('select crm_activity_series($1,$2) as p',[a,unit])).rows[0].p;
   const current=buckets.at(-1);assert.equal(current.sent,2);assert.equal(current.replies,1);
   assert.equal((await page('sent',0,'',current.start,current.finish)).total,1);
  }
 }finally{await db.close();}
});
