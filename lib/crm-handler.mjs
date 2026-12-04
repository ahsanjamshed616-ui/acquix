import {createHash,timingSafeEqual} from 'node:crypto';
import {cookie,configured,identity,login,logout,changePassword,provision} from './crm-accounts.mjs';
import {assign,dashboard,prospects,correspondence,analytics,scope} from './crm-workspace.mjs';
import {env,fail,Problem,rest} from './crm-services.mjs';
import {receive,syncCampaigns} from './crm-sync.mjs';

import {syncWarmup,warmupDetail} from './crm-warmup.mjs';

function json(data,status=200,sessionCookie) {
  const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'};
  if(sessionCookie) headers['Set-Cookie']=sessionCookie;
  return new Response(JSON.stringify(data),{status,headers});
}
const hash=s=>createHash('sha256').update(s).digest();
const reads=new Set(['session','dashboard','clients','leads','lead','email','analytics','warmup-activity','warmup-series']);
const writes=new Set(['login','logout','password','provision','assign','sync','warmup-sync','webhook']);
export async function handle(req) {
  try {
    const url=new URL(req.url),p=url.searchParams,a=p.get('action')||'session';
    if(!reads.has(a)&&!writes.has(a)) fail(404,'Unknown action.');
    if(req.method!==(reads.has(a)?'GET':'POST')) fail(405,'Method not allowed.');
    if(a==='webhook') return json(await receive(req));
    if(a==='sync'||a==='warmup-sync'){
      const secret=env('CRM_SYNC_TOKEN');
      if(secret.length<32||!timingSafeEqual(hash(req.headers.get('authorization')||''),hash('Bearer '+secret))) fail(401,'Invalid credentials.');
      return json(await (a==='warmup-sync'?syncWarmup():syncCampaigns()));
    }
    let d={};
    if(writes.has(a)){
      if(req.headers.get('origin')!==url.origin) fail(403,'Open the portal to perform this action.');
      if(!(req.headers.get('content-type')||'').startsWith('application/json')) fail(415,'Use JSON.');
      const raw=await req.text();
      if(raw.length>8192) fail(413,'Request too large.');
      try {d=JSON.parse(raw);} catch {fail(400,'Invalid request.');}
      if(!d||typeof d!=='object'||Array.isArray(d)) fail(400,'Invalid request.');
    }
    if(a==='session'&&!req.headers.get('cookie')?.includes('__Host-acquix_session=')) return json({signedIn:false,configured:configured()});
    if(a==='logout'){await logout(req);return json({signedIn:false},200,cookie('',0));}
    if(a==='login'){const signed=await login(req,d);return json({signedIn:true,account:signed.view},200,signed.cookie);}
    const who=await identity(req);
    if(a==='session') return json({signedIn:true,configured:true,account:who.view});
    if(a==='password'){await changePassword(who,d.password);return json({signedIn:false},200,cookie('',0));}
    if(who.account.must_change) fail(403,'Set your own password first.');
    if(['clients','provision','assign'].includes(a)&&!who.account.is_admin) fail(403,'Administrator access required.');
    if(a==='clients') return json({clients:await rest('crm_clients?select=id,name,workspace_type,launched,target,crm_accounts(handle,active)&order=name')});
    if(a==='provision') return json(await provision(d),201);
    const clientId=scope(who.account,p.get('client')||d.client);
    if(a==='warmup-activity'||a==='warmup-series')return json(await warmupDetail(clientId,p,a));
    if(a==='dashboard') return json(await dashboard(clientId,p));
    if(a==='assign') return json(await assign(clientId,Number(d.campaign)),201);
    if(a==='leads')return json(await prospects(clientId,p));
    if(a==='analytics')return json(await analytics(clientId,p));
    return json(await correspondence(clientId,p,a));
  } catch(error) {
    const status=error instanceof Problem?error.status:500;
    return json({error:error instanceof Problem?error.message:'The portal could not complete this request.'},status,status===401?cookie('',0):undefined);
  }
}
