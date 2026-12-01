import {createHmac,randomBytes} from 'node:crypto';
import {env,eq,fail,rest,rpc,supa} from './crm-services.mjs';

export const cookieName='__Host-acquix_session';
export const cookie=(value,age) => cookieName+'='+value+'; Path=/; Max-Age='+age+'; HttpOnly; Secure; SameSite=Strict';
export const configured=() => ['SUPABASE_URL','SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY'].every(k=>Boolean(process.env[k]));
const handlePattern=/^[a-z0-9][a-z0-9._-]{2,63}$/;
export const uuid=v=>typeof v==='string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const tempPassword=()=>randomBytes(18).toString('base64url')+'aA7!';
const publicAccount=a=>({handle:a.handle,admin:a.is_admin,mustChange:a.must_change,clientId:a.client_id});
function extract(req) {
  return (req.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);
}
const accountBy=async(key,id)=>(await rest('crm_accounts?select=*&'+key+'='+eq(id)+'&limit=1'))[0];
function current(token,account) {
  let issued;
  try {issued=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString()).iat;} catch {}
  return account?.active && Number.isFinite(issued) && issued>=account.valid_after;
}
export async function identity(req) {
  const token=extract(req);
  if(!token) fail(401,'Sign in to open your workspace.');
  const user=await supa('/auth/v1/user',{publicKey:true,token});
  const account=await accountBy('id',user.id);
  if(!current(token,account)) fail(401,'Please sign in again.');
  return {account,token,view:publicAccount(account)};
}
export async function login(req,data) {
  const handle=String(data.handle||'').trim().toLowerCase();
  const password=data.password;
  if(!handlePattern.test(handle)||typeof password!=='string'||!password||password.length>256) fail(401,'Check your client ID and password.');
  const ip=(req.headers.get('x-vercel-forwarded-for')||'local').split(',')[0].trim();
  const bucket=(v)=>createHmac('sha256',env('SUPABASE_SERVICE_ROLE_KEY')).update(v).digest('hex');
  const allowed=await Promise.all([rpc('crm_login_allowed',{p_bucket:bucket(ip),p_limit:100}),rpc('crm_login_allowed',{p_bucket:bucket(ip+'|'+handle),p_limit:12})]);
  if(allowed.includes(false)) fail(429,'Too many sign-in attempts. Try again in five minutes.');
  const account=await accountBy('handle',handle);
  if(!account?.active) fail(401,'Check your client ID and password.');
  const user=await supa('/auth/v1/admin/users/'+account.id);
  const result=await supa('/auth/v1/token?grant_type=password',{method:'POST',publicKey:true,body:{email:user.email,password}});
  if(result.user?.id!==account.id || !current(result.access_token,account)) fail(401,'Please sign in again.');
  return {view:publicAccount(account),cookie:cookie(result.access_token,Math.min(result.expires_in||3600,3600))};
}
export async function changePassword({account,token},password) {
  if(typeof password!=='string'||password.length<12||password.length>72) fail(400,'Use a password of 12 to 72 characters.');
  await supa('/auth/v1/user',{method:'PUT',publicKey:true,token,body:{password}});
  await rest('crm_accounts?id='+eq(account.id),{method:'PATCH',body:{must_change:false,valid_after:Math.floor(Date.now()/1000)+1}});
}
export async function provision(data) {
  const name=String(data.name||'').trim(),handle=String(data.handle||'').trim().toLowerCase(),email=String(data.email||'').trim();
  const launch=String(data.launched||''),target=Number(data.target);
  if(!name||name.length>160||!handlePattern.test(handle)||!/^\S+@\S+\.\S+$/.test(email)||email.length>254||!/^\d{4}-\d{2}-\d{2}$/.test(launch)||!Number.isFinite(Date.parse(launch))||new Date(launch).toISOString().slice(0,10)!==launch||!Number.isInteger(target)||target<1||target>10000) fail(400,'Check the company, ID, email, launch date and RFQ target.');
  if(await accountBy('handle',handle)) fail(409,'That client ID is in use.');
  const password=tempPassword();
  const user=await supa('/auth/v1/admin/users',{method:'POST',body:{email,password,email_confirm:true}});
  let clientId;
  try {clientId=await rpc('crm_provision',{p_user:user.id,p_handle:handle,p_name:name,p_launch:launch,p_target:target});}
  catch(e) {
    // A lost response may follow a committed transaction. Check before removing the new identity.
    const saved=await accountBy('id',user.id);
    if(saved?.handle===handle) clientId=saved.client_id;
    else {await supa('/auth/v1/admin/users/'+user.id,{method:'DELETE'});throw e;}
  }
  return {clientId,handle,password};
}
export async function logout(req) {
  const token=extract(req);
  if(token) {try {await supa('/auth/v1/logout?scope=local',{method:'POST',publicKey:true,token});} catch {}}
}
