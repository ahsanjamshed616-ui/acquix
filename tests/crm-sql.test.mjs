import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

test('PostgreSQL migration, account isolation, replay, ordering, and RFQ window',async()=>{
 const db=new PGlite();
 try {
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);');
  await db.exec(await readFile(new URL('../supabase/crm.sql',import.meta.url),'utf8'));
  const user='10000000-0000-4000-8000-000000000001',other='20000000-0000-4000-8000-000000000001';
  await db.query('insert into auth.users values ($1),($2)',[user,other]);
  const make=async(id,name)=>(await db.query('select crm_provision($1,$2,$3,$4,$5) id',[id,name,name,'2026-11-01',10])).rows[0].id;
  const c=await make(user,'alpha'),c2=await make(other,'bravo');
  await db.query('insert into crm_campaigns(id,client_id,name) values (1,$1,$2),(2,$3,$4)',[c,'A',c2,'B']);
  await db.exec('set role authenticated;');
  await assert.rejects(db.query('select * from crm_accounts'),/permission denied/);
  await assert.rejects(db.query('select crm_summary($1)',[c]),/permission denied/);
  await db.exec('reset role; set role service_role;');
  const summary=async(id)=>(await db.query('select crm_summary($1) s',[id])).rows[0].s;
  const put=(id,items)=>db.query('select crm_ingest($1,$2)',[id,JSON.stringify(items)]);
  const at='2026-11-20T12:00:00Z',email='buyer@example.invalid';
  const q={key:'signed:1',kind:'LEAD_CATEGORY_UPDATED',at,email,qualified:true,qualifiedAt:at,categoryAt:at,category:'Qualified RFQ'};
  await put(1,[q,q]);await put(1,[{...q,key:'another-label-update'}]);
  await put(1,[{email,at:'2026-11-21T12:00:00Z',qualified:true,qualifiedAt:null,categoryAt:'2026-11-21T12:00:00Z',category:'Qualified RFQ'}]);
  await put(1,[{email,at,reply:at,message:'Please quote 4,000 parts.',sent:at}]);
  await put(1,[{...q,key:'late-event',at:'2026-11-15T12:00:00Z',categoryAt:'2026-11-15T12:00:00Z',qualified:false,qualifiedAt:null,category:'Interested'}]);
  await put(99,[q]);
  assert.deepEqual(await summary(c),{buyers:1,responses:1,ready:1,rfqs:1,first30:1,won:0});
  assert.equal((await summary(c2)).rfqs,0);
  assert.equal((await db.query('select count(*)::int n from crm_events')).rows[0].n,3);
  const later='2026-12-06T10:00:00Z';
  await put(1,[{...q,key:'after-window',email:'other@example.invalid',at:later,qualifiedAt:later,categoryAt:later}]);
  await put(1,[{email:'historical@example.invalid',at,category:'Qualified RFQ',categoryAt:at,qualified:true}]);
  assert.equal((await summary(c)).first30,1);assert.equal((await summary(c)).ready,3);
  await db.query("update crm_buyers set outcome='won' where email=$1",[email]);
  assert.equal((await summary(c)).won,1);assert.equal((await summary(c)).first30,1);
  const limit=async()=>(await db.query("select crm_login_allowed('example',1) allowed")).rows[0].allowed;
  assert.equal(await limit(),true);assert.equal(await limit(),false);
 } finally {await db.close();}
});
