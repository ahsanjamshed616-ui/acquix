import {$,el,link,when,overview,leads,leadDetail,emailDetail,analytics,settings} from './views.js';

import {warmupOverview,warmupLeads,warmupAnalytics} from './warmup.js';

const pages={overview:'Dashboard',leads:'Leads and opportunities',lead:'Prospect details',email:'Email',analytics:'Analytics',settings:'Settings'};
const state={account:null,client:'',clients:[],dashboard:null,revision:0,snapshot:'',route:''};
const show=(id,on)=>{$(id).hidden=!on;};
function preference(key,value){
  try{const k='acquix:'+state.account.handle+':'+key;if(value===undefined)return localStorage.getItem(k);localStorage.setItem(k,value);}catch{}
}
const theme=()=>preference('theme')==='dark'?'dark':'light';
function applyTheme(value){document.documentElement.dataset.theme=value;preference('theme',value);}
function path(view,params={}){
  const query=new URLSearchParams();
  for(const [name,value] of Object.entries(params)){if(value!=='' && value!=null && name!=='workspace')query.set(name,value);}
  if(state.account?.admin&&state.client)query.set('workspace',state.client);
  return '#'+view+(query.size?'?'+query:'');
}
function route(){
  const [name='',params='']=location.hash.slice(1).split('?');
  return {name:Object.hasOwn(pages,name)?name:'overview',params:new URLSearchParams(params)};
}
function go(name,params){const url=path(name,params);if(location.hash===url)refresh(true);else location.hash=url;}
async function api(action,body,params={}){
  const query=new URLSearchParams({action,...params});
  const response=await fetch('/api/crm?'+query,{credentials:'same-origin',cache:'no-store',
    method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  let result;try{result=await response.json();}catch{throw Error('The portal is temporarily unavailable.');}
  if(!response.ok){if(response.status===401 && state.account)loginScreen('Your session expired. Sign in again.');throw Error(result.error||'Try again.');}
  return result;
}
function resetWorkspace(){
  state.revision++;state.dashboard=null;state.snapshot='';state.route='';
  $('pageContent').replaceChildren();$('notificationsList').replaceChildren();$('syncState').textContent='';$('workspaceNotice').textContent='';closePanels();
}
function loginScreen(message='',ready=true){
  resetWorkspace();state.account=null;state.client='';state.clients=[];delete document.documentElement.dataset.theme;
  for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();
  for(const id of ['loginForm','passwordForm','createForm','assignForm'])$(id).reset();
  for(const id of ['greeting','accountName','avatar','adminNotice'])$(id).textContent='';
  $('chooseClient').replaceChildren();show('workspace',false);show('loginHeader',true);show('access',true);show('back',true);show('signout',false);
  show('loginForm',true);show('passwordForm',false);show('legacy',!ready);$('loginBtn').disabled=!ready;
  $('accessTitle').textContent='Client login';$('accessText').textContent='Use the client ID and password provided by Acquix.';$('accessNotice').textContent=message;
}
async function signout(){
  try{await api('logout',{});history.replaceState(null,'',location.pathname);loginScreen('You have signed out.');}
  catch(e){$(state.account?.mustChange?'accessNotice':'workspaceNotice').textContent=e.message;}
}
async function password(value){await api('password',{password:value});loginScreen('Password saved. Sign in with your new password.');}
async function loadClients(preferred){
  const {clients}=await api('clients');state.clients=clients;
  const chosen=[preferred,route().params.get('workspace'),preference('workspace'),clients.find(c=>c.crm_accounts?.some(a=>a.active))?.id,clients[0]?.id].find(id=>clients.some(c=>c.id===id));
  state.client=chosen||'';$('chooseClient').replaceChildren(...clients.map(c=>new Option(c.name+(c.workspace_type==='warmup'||c.crm_accounts?.some(a=>a.active)?'':' · suspended'),c.id)));
  $('chooseClient').value=state.client;show('assignForm',Boolean(state.client));if(state.client)preference('workspace',state.client);else $('admin').open=true;
}
async function session(view){
  if(!view.signedIn){loginScreen(view.configured?'':'The portal is awaiting configuration.',view.configured);return;}
  state.account=view.account;
  if(view.account.mustChange){
    show('back',false);show('signout',true);show('loginForm',false);show('passwordForm',true);
    $('accessTitle').textContent='Choose a password';$('accessText').textContent='Set a password of at least 12 characters for your workspace.';$('accessNotice').textContent='';return;
  }
  applyTheme(theme());show('loginHeader',false);show('access',false);show('workspace',true);show('admin',state.account.admin);
  if(state.account.admin)await loadClients();else state.client=state.account.clientId;
  await refresh(true);
}
function closePanels(){show('notificationPanel',false);$('notifications').setAttribute('aria-expanded','false');$('workspace').classList.remove('nav-open');$('navToggle').setAttribute('aria-expanded','false');}
function chrome(view){
  const now=new Date(),hours=now.getHours(),period=hours<12?'morning':hours<18?'afternoon':'evening';
  const handle=state.account.handle,company=state.dashboard?.client.name;
  const display=state.account.admin?handle.charAt(0).toUpperCase()+handle.slice(1):company||handle;
  $('greeting').textContent='Good '+period+', '+display;$('today').textContent=now.toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short',year:'numeric'});
  $('avatar').textContent=display.trim().split(/\s+/).slice(0,2).map(part=>part[0]).join('').toUpperCase();
  $('accountName').textContent=handle;$('account').href=path('settings');$('account').setAttribute('aria-label','Account settings for '+handle);
  $('pageTitle').textContent=pages[view];document.title=pages[view]+' · Acquix';$('rail').querySelector('.brand').href=path('overview');
  const active=view==='lead'||view==='email'?'leads':view;
  for(const a of document.querySelectorAll('[data-nav]')){
    if(a.dataset.nav==='support')continue;a.href=path(a.dataset.nav);
    if(a.dataset.nav===active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
  }
  const g=state.dashboard?.campaigns||[];
  const stamp=g.every(c=>c.synced_at)&&g.length?Math.min(...g.map(c=>Date.parse(c.synced_at))):null;
  $('syncState').textContent=view==='settings'?'':!g.length?'Awaiting campaign assignment':!stamp?'Waiting for first sync':(Date.now()-stamp>45*60000?'Sync delayed · ':'Synced ')+when(stamp);
  const boxes=state.dashboard?.warmup;
  if(state.account.admin)show('assignForm',Boolean(state.client)&&!boxes);
  if(boxes){
    if(view==='overview'){$('pageTitle').textContent='Warmup dashboard';document.title='Warmup dashboard · Acquix';}
    const stamps=boxes.map(b=>b.synced_at&&Date.parse(b.synced_at));
    const oldest=stamps.length&&stamps.every(Boolean)?Math.min(...stamps):null;
    $('syncState').textContent=view==='settings'?'':oldest?((Date.now()-oldest>45*60000?'Sync delayed · ':'Synced ')+when(oldest)):'Waiting for inbox sync';
    const watch=boxes.filter(b=>b.status!=='ACTIVE'||!b.synced_at||Date.now()-Date.parse(b.synced_at)>45*60000);
    $('notificationsList').replaceChildren(...(watch.length?watch.map(b=>link(b.email+' · '+(b.status!=='ACTIVE'?(b.status||'Awaiting status'):'Sync delayed'),path('leads',{mode:'inboxes',inbox:b.id}))):[el('p','All assigned inboxes are active and up to date.','subtle')]));
    show('unreadDot',!!watch.length&&$('notificationPanel').hidden);return;
  }
  const rows=state.dashboard?.activity||[],seen=preference('seen:'+state.client)||'';
  $('notificationsList').replaceChildren(...(rows.length?rows.map(r=>{
    const a=link('',path('email',{id:r.id}));a.append(el('strong',r.direction==='reply'?'Reply from '+(r.name||r.email):'Email sent to '+(r.name||r.email)),el('small',(r.subject||'(No subject)')+' · '+when(r.occurred_at)));return a;
  }):[el('p','No email notifications yet.','subtle')]));
  show('unreadDot',!!rows[0] && rows[0].id!==seen && $('notificationPanel').hidden);
}
async function refresh(force=false){
  if(!state.account||state.account.mustChange)return;
  const {name,params}=route(),requested=params.get('workspace');
  if(state.account.admin&&requested&&requested!==state.client&&state.clients.some(c=>c.id===requested)){
    state.client=requested;$('chooseClient').value=requested;preference('workspace',requested);resetWorkspace();
  }
  const routeKey=state.client+'|'+location.hash;
  const changed=state.route!==routeKey;
  if(changed){state.route=routeKey;state.snapshot='';$('pageContent').replaceChildren();closePanels();$('workspaceNotice').textContent='';}
  const rev=++state.revision,ctx={url:path,go,theme,applyTheme,account:state.account,password,logout:signout};
  chrome(name);
  if(!state.client&&name!=='settings'){
    $('pageContent').replaceChildren(el('p','Create a client workspace to start tracking outreach.','card'));return;
  }
  if(name==='settings'&&!changed&&!force)return;
  const extra=Object.fromEntries(params);delete extra.workspace;delete extra.action;extra.client=state.client;
  $('refresh').setAttribute('aria-busy','true');
  try{
    const dashboard=state.client?await api('dashboard',undefined,{client:state.client}):null;
    if(rev!==state.revision)return;
    const warm=dashboard?.client.workspace_type==='warmup';
    if(warm && (name==='lead'||name==='email')){go('leads');return;}
    const action=warm?{leads:params.get('mode')==='inboxes'?null:'warmup-activity',analytics:'warmup-series'}[name]:
      {leads:'leads',lead:'lead',email:'email',analytics:'analytics'}[name];
    const detail=action?await api(action,undefined,extra):null;
    if(rev!==state.revision)return;
    state.dashboard=dashboard;ctx.dashboard=dashboard;chrome(name);$('workspaceNotice').textContent='';
    const snapshot=JSON.stringify([routeKey,dashboard,detail]);
    if(snapshot===state.snapshot && !changed)return;
    if(!force&&!changed&&name==='leads'&&$('pageContent').contains(document.activeElement)&&document.activeElement.matches('select,input'))return;
    state.snapshot=snapshot;
    const render={overview:()=>(warm?warmupOverview:overview)(dashboard,ctx),leads:()=>(warm?warmupLeads:leads)(detail,ctx,params),lead:()=>leadDetail(detail,ctx,params),
      email:()=>emailDetail(detail,ctx),analytics:()=>(warm?warmupAnalytics:analytics)(detail,ctx,params),settings:()=>settings(ctx)};
    $('pageContent').replaceChildren(...render[name]());
  }catch(e){if(rev===state.revision)$('workspaceNotice').textContent=e.message;}
  finally{if(rev===state.revision)$('refresh').removeAttribute('aria-busy');}
}
function form(id,notice,work){
  $(id).onsubmit=async event=>{event.preventDefault();const f=event.currentTarget,b=f.querySelector('button:not([type="button"])');if(b.disabled)return;b.disabled=true;$(notice).textContent='';
    try{await work(f);}catch(err){$(notice).textContent=err.message;}finally{b.disabled=false;}};
}
const data=form=>Object.fromEntries(new FormData(form));
form('loginForm','accessNotice',async f=>{const result=await api('login',data(f));f.reset();await session(result);});
form('passwordForm','accessNotice',async f=>{const d=data(f);if(d.password!==d.confirm)throw Error('The passwords do not match.');await password(d.password);});
$('signout').onclick=signout;$('railLogout').onclick=signout;$('refresh').onclick=()=>refresh(true);
$('navToggle').onclick=()=>{const on=$('workspace').classList.toggle('nav-open');$('navToggle').setAttribute('aria-expanded',String(on));};
$('notifications').onclick=()=>{const on=$('notificationPanel').hidden;show('notificationPanel',on);$('notifications').setAttribute('aria-expanded',String(on));
  if(on&&state.dashboard?.activity[0]){preference('seen:'+state.client,state.dashboard.activity[0].id);show('unreadDot',false);}};
document.addEventListener('click',e=>{if(!e.target.closest('.pop-wrap')){show('notificationPanel',false);$('notifications').setAttribute('aria-expanded','false');}
  if(!e.target.closest('#rail,#navToggle') || e.target.closest('#rail a')){$('workspace').classList.remove('nav-open');$('navToggle').setAttribute('aria-expanded','false');}});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closePanels();});
$('chooseClient').onchange=e=>{state.client=e.target.value;preference('workspace',state.client);resetWorkspace();show('assignForm',!!state.client);go('overview');};
$('newClient').onclick=()=>{show('createForm',true);show('credentials',false);$('createForm').reset();$('createForm').elements.launched.value=new Date().toISOString().slice(0,10);$('createNotice').textContent='';$('createDialog').showModal();};
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
$('createDialog').onclose=()=>{$('issuedId').value='';$('issuedPassword').value='';$('createForm').reset();};
form('createForm','createNotice',async f=>{const r=await api('provision',data(f));show('createForm',false);show('credentials',true);$('issuedId').value=r.handle;$('issuedPassword').value=r.password;
  resetWorkspace();await loadClients(r.clientId);go('overview');});
form('assignForm','adminNotice',async f=>{const r=await api('assign',{...data(f),client:state.client});f.reset();$('adminNotice').textContent=r.name+' assigned. The next sync will import its prospects.';await refresh(true);});
window.addEventListener('hashchange',()=>refresh(true));
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
setInterval(()=>{if(!document.hidden)refresh();},30000);
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
api('session').then(session).catch(e=>{if(state.account)$('workspaceNotice').textContent=e.message;else loginScreen(e.message);});
