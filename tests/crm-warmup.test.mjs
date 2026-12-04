import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {warmupSnapshot} from '../lib/crm-warmup.mjs';

test('warmup uses actual replies, keeps unknowns and checks the assigned inbox',()=>{
  const box={id:1,email:'qa@example.invalid'};
  const account={id:1,from_email:box.email,type:'GMAIL',warmup_details:{reply_rate:60,total_sent_count:0}};
  const stats={id:1,sent_count:'11',warmup_email_received_count:'17',stats_by_date:[
    {date:'2026-12-03T00:00:00Z',sent_count:11,reply_count:4,save_from_spam_count:0}]};
  const snap=warmupSnapshot(box,account,stats);
  assert.equal(snap.p_snapshot.sent,11);assert.equal(snap.p_snapshot.received,17);
  assert.equal(snap.p_days[0].replies,4);assert.equal(snap.p_days[0].rescued,0);assert.equal(snap.p_snapshot.spam,null);
  assert.throws(()=>warmupSnapshot(box,{...account,from_email:'other@example.invalid'},stats));
});
test('daily totals are corrected in place, scoped by client, and safe to re-import',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);');
  for(const file of ['crm','workspace','warmup'])await db.exec(await readFile(new URL('../supabase/'+file+'.sql',import.meta.url),'utf8'));
  const a='10000000-0000-4000-8000-000000000001',b='20000000-0000-4000-8000-000000000002';
  await db.query("insert into crm_clients(id,name,launched,target,workspace_type) values($1,'warmup',current_date,10,'warmup'),($2,'other',current_date,10,'campaign')",[a,b]);
  await db.query("insert into crm_warmup_inboxes(id,client_id,email) values(1,$1,'qa@example.invalid'),(2,$1,'qa2@example.invalid')",[a]);
  await db.exec('set role authenticated');
  await assert.rejects(db.exec('select * from crm_warmup_daily'),/permission denied/);
  await assert.rejects(db.query('select crm_warmup_report($1)',[a]),/permission denied/);
  await db.exec('reset role;set role service_role');
  const day='2026-12-04',record=async(id,ob,sent,replies)=>db.query('select crm_warmup_save($1,$2,$3,$4,$5) ok',
    [id,id===1?'qa@example.invalid':'qa2@example.invalid',ob,JSON.stringify({received:12,start:day,end:day}),JSON.stringify([{day,sent,replies,rescued:0}])]);
  await record(1,day+'T00:00:00Z',8,3);await record(1,day+'T01:00:00Z',9,4);await record(1,day+'T01:00:00Z',9,4);
  assert.equal((await record(1,day+'T00:20:00Z',8,3)).rows[0].ok,false);
  await record(2,day+'T01:00:00Z',4,2);
  const report=async c=>(await db.query('select crm_warmup_report($1) r',[c])).rows[0].r;
  assert.equal((await report(a)).reduce((n,i)=>n+i.sent,0),13);assert.deepEqual(await report(b),[]);
  const activity=async(c,inbox)=>(await db.query("select crm_warmup_activity($1,$2,'replies',null,null,0) r",[c,inbox])).rows[0].r;
  assert.equal((await activity(a,null)).total,2);assert.equal((await activity(a,1)).rows[0].replies,4);assert.equal((await activity(b,1)).total,0);
  for(const unit of ['day','month','year']){
    const series=(await db.query('select crm_warmup_series($1,$2) r',[a,unit])).rows[0].r;
    assert.deepEqual([series[0].sent,series[0].replies],[13,6]);
  }
 }finally{await db.close();}
});
