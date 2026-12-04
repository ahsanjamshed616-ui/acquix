import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {handle} from '../lib/crm-handler.mjs';
import {normalizeEvent,verifyWebhook,historyItem} from '../lib/crm-sync.mjs';
const origin='https://acquix.co',uid='11111111-1111-4111-8111-111111111111',cid='22222222-2222-4222-8222-222222222222',other='33333333-3333-4333-8333-333333333333';
const jwt='header.'+Buffer.from(JSON.stringify({iat:Math.floor(Date.now()/1000)})).toString('base64url')+'.fixture';
const request=(action,method='GET',body,extra={})=>new Request(origin+'/api/crm?action='+action,{method,headers:{origin,'content-type':'application/json',...extra},body:body===undefined?undefined:JSON.stringify(body)});
test('unsigned access, cross-site login, and method constraints',async()=>{
 assert.equal((await handle(request('dashboard'))).status,401);
 assert.equal((await handle(request('login','POST',{}, {origin:'https://other.invalid'}))).status,403);
 assert.equal((await handle(request('provision'))).status,405);
 const res=await handle(request('session'));assert.equal((await res.json()).signedIn,false);assert.match(res.headers.get('cache-control'),/no-store/);
});
test('signed Smartlead category events and historical qualifications',()=>{
 const at='2026-11-12T12:00:00Z',raw=Buffer.from(JSON.stringify({event_type:'LEAD_CATEGORY_UPDATED',event_timestamp:at,lead_email:'buyer@example.invalid',category:'Qualified RFQ'}));
 const bytes=Buffer.alloc(32,9),secret='whsec_'+bytes.toString('base64'),stamp=String(Math.floor(Date.parse(at)/1000)),id='synthetic-event';
 const sig=createHmac('sha256',bytes).update(id+'.'+stamp+'.').update(raw).digest('base64');
 const headers=new Headers({'webhook-id':id,'webhook-timestamp':stamp,'webhook-signature':'v1,'+sig});
 assert.equal(verifyWebhook(raw,headers,secret,Date.parse(at)),id);
 assert.throws(()=>verifyWebhook(raw,headers,secret,Date.parse(at)+310000),/signature/);
 assert.throws(()=>verifyWebhook(Buffer.from('{}'),headers,secret,Date.parse(at)),/signature/);
 const e=normalizeEvent(JSON.parse(raw),id);assert.equal(e.qualified,true);assert.equal(e.key,'hook:'+id);
 assert.equal(normalizeEvent({...JSON.parse(raw),is_test:true},id),null);
 assert.equal(historyItem({lead_email:'buyer@example.invalid',sent_time:at,lead_category:'Qualified RFQ'},at).qualifiedAt,null);
});
test('login, cookie session, scoped reads and writes, first-login restriction',async t=>{
 Object.assign(process.env,{SUPABASE_URL:'https://db.example.invalid',SUPABASE_ANON_KEY:'anon-fixture',SUPABASE_SERVICE_ROLE_KEY:'service-fixture'});
 let mustChange=false;const seen=[];
 t.mock.method(globalThis,'fetch',async (url,opts)=>{
  const u=new URL(url);seen.push(u);
  const acct={id:uid,client_id:cid,handle:'northline',active:true,is_admin:false,must_change:mustChange,valid_after:0};
  const path=u.pathname;
  if(path.endsWith('/crm_login_allowed')) return Response.json(true);
  if(path.endsWith('/crm_accounts')) return Response.json([acct]);
  if(path.endsWith('/admin/users/'+uid)) return Response.json({id:uid,email:'client@example.invalid'});
  if(path.endsWith('/token'))return Response.json({access_token:jwt,user:{id:uid},expires_in:3600});
  if(path.endsWith('/user'))return Response.json({id:uid});
  if(path.endsWith('/crm_overview_counts'))return Response.json({buyers:2});
  if(path.endsWith('/crm_clients'))return Response.json([{id:cid,name:'Northline',target:10}]);
  if(path.endsWith('/crm_buyers')||path.endsWith('/crm_correspondence')||path.endsWith('/crm_campaigns'))return Response.json([]);
  throw Error('Unexpected upstream');
 });
 const login=await handle(request('login','POST',{handle:'northline',password:'fixture only'}));
 assert.equal(login.status,200);const sc=login.headers.get('set-cookie');
 assert.match(sc,/HttpOnly/);assert.match(sc,/SameSite=Strict/);assert.match(sc,/Secure/);
 const cookie=sc.split(';')[0];
 const read=async(action)=>handle(request(action,'GET',undefined,{cookie}));
 assert.equal((await (await read('session')).json()).account.clientId,cid);
 assert.equal((await read('dashboard&client='+other)).status,403);
 assert.equal((await read('clients')).status,403);
 assert.equal((await handle(request('provision','POST',{}, {cookie}))).status,403);
 const own=await read('dashboard');assert.equal(own.status,200);assert.equal((await own.json()).client.id,cid);
 for(const q of seen.filter(u=>u.pathname.endsWith('/crm_correspondence')))assert.equal(q.searchParams.get('client_id'),'eq.'+cid);
 for(const action of ['leads','email','lead','analytics'])assert.equal((await read(action+'&client='+other)).status,403);
 mustChange=true;assert.equal((await read('dashboard')).status,403);
});
test('reconciliation imports analytics and history and preserves cached totals if Smartlead fails',async t=>{
 Object.assign(process.env,{SUPABASE_URL:'https://db.example.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture-service',SMARTLEAD_API_KEY:'fixture-provider'});
 const {syncCampaigns}=await import('../lib/crm-sync.mjs');
 const writes=[],ingest=[];let failSource=false;
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const u=new URL(url);
  if(u.host==='server.smartlead.ai'){
   if(failSource)return new Response('',{status:503});
   if(u.pathname.endsWith('/analytics'))return Response.json({id:9,name:'Manufacturing',status:'ACTIVE',sent_count:'5',reply_count:'1',unique_sent_count:'3',open_count:'4'});
   if(u.pathname.endsWith('/leads'))return Response.json({total_leads:'0',data:[]});
   return Response.json({total_stats:1,data:[{lead_email:'buyer@example.invalid',sent_time:'2026-11-15T12:00:00Z',lead_category:'Qualified RFQ'}]});
  }
  if(u.pathname.endsWith('/crm_ingest')){ingest.push(JSON.parse(options.body));return new Response(null,{status:204});}
  if(options.method==='PATCH'){writes.push(JSON.parse(options.body));return Response.json([{id:9}]);}
  return Response.json([{id:9,name:'Manufacturing',history_offset:0,history_complete:false,attempted_at:null}]);
 });
 assert.deepEqual(await syncCampaigns(),{checked:1});
 assert.equal(ingest[0].p_items[0].qualified,true);assert.equal(writes.at(-1).sent,5);assert.equal(writes.at(-1).metrics.unique_sent_count,3);assert.equal(writes.at(-1).history_complete,true);
 failSource=true;await assert.rejects(syncCampaigns(),/could not sync/);assert.equal(writes.filter(w=>'synced_at' in w).length,1);
});
