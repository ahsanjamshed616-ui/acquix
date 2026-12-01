const $=id=>document.getElementById(id);
const text=(id,value)=>{$(id).textContent=value;};
const show=(id,visible)=>{$(id).hidden=!visible;};
const data=form=>Object.fromEntries(new FormData(form));
const el=(tag,content,cls)=>{const node=document.createElement(tag);if(content!=null)node.textContent=content;if(cls)node.className=cls;return node;};
const stages={ready:'Ready to quote',quoted:'Quote sent',won:'PO won',lost:'Closed lost'};
const kinds={FIRST_EMAIL_SENT:'First email sent',EMAIL_SENT:'Email sent',EMAIL_REPLY:'Buyer replied',LEAD_CATEGORY_UPDATED:'Buyer category updated',EMAIL_BOUNCE:'Email bounced',LEAD_UNSUBSCRIBED:'Buyer unsubscribed',CAMPAIGN_STATUS_CHANGED:'Campaign status changed'};
const fmt=new Intl.NumberFormat();
const when=d=>d?new Date(d).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Pending';
const day=s=>new Date(s).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
let me=null,client='',page=0,version=0,sequence=0,loading=false,selected=null;
async function api(action,body,params={}) {
  const query=new URLSearchParams({action,...params});
  const res=await fetch('/api/crm?'+query,{credentials:'same-origin',cache:'no-store',headers:body?{'Content-Type':'application/json'}:{},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
  let out;
  try{out=await res.json();}catch{throw Error('The portal is temporarily unavailable. Please try again.');}
  if(!res.ok){
    if(res.status===401 && me) loginScreen('Your session expired. Sign in again.');
    throw Error(out.error||'Please try again.');
  }
  return out;
}
function clearReport(){
  version++;sequence++;loading=false;selected=null;page=0;
  for(const id of ['tiles','pipeline','campaigns','activity'])$(id).replaceChildren();
  show('report',false);text('company','');text('workspaceNotice','');$('stage').value='all';
}
function loginScreen(message='',ready=true){
  me=null;client='';clearReport();
  for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();
  $('loginForm').reset();$('passwordForm').reset();$('chooseClient').replaceChildren();$('buyerForm').reset();
  for(const id of ['buyerName','buyerEmail','buyerReply','targetLabel','window','syncState','adminNotice'])text(id,'');
  show('access',true);show('workspace',false);show('admin',false);show('signout',false);show('back',true);
  show('loginForm',true);show('passwordForm',false);show('legacy',!ready);
  $('loginBtn').disabled=!ready;text('accessTitle','Client login');text('accessText','Use the client ID and password provided by Acquix.');text('accessNotice',message);
}
async function session(view){
  if(!view.signedIn){loginScreen(view.configured?'':'The new portal is being connected. Existing clients can use their Smartlead login below.',view.configured);return;}
  me=view.account;show('back',false);show('signout',true);show('legacy',false);text('accessNotice','');
  if(me.mustChange){
    show('access',true);show('loginForm',false);show('passwordForm',true);text('accessTitle','Choose a password');text('accessText','Set a password of at least 12 characters for your workspace.');
    return;
  }
  show('access',false);show('workspace',true);show('admin',me.admin);client=me.clientId||'';
  if(me.admin) await loadClients();
  if(client) await refresh();
}
async function loadClients(choice=client){
  const result=await api('clients');
  $('chooseClient').replaceChildren(new Option('Choose a client',''),...result.clients.map(c=>new Option(c.name+' · '+(c.crm_accounts[0]?.handle||'No login'),c.id)));
  if(result.clients.some(c=>c.id===choice)){$('chooseClient').value=choice;client=choice;}
  else client='';
  show('assignForm',Boolean(client));
  text('adminNotice',result.clients.length?'':'Create a client to open their workspace and assign a campaign.');
}
function tile(title,value,sub){
  const n=el('div',null,'tile');n.append(el('span',title),el('strong',value),el('small',sub));return n;
}
function list(root,items,empty,render){
  $(root).replaceChildren(...(items.length?items.map(render):[el('p',empty,'empty')]));
}
function row(title,detail,sub){
  const n=el('div',null,'row');n.append(el('strong',title),el('p',detail));if(sub)n.append(el('small',sub));return n;
}
function openBuyer(b){
  selected=b;const f=$('buyerForm');f.reset();f.elements.stage.value=b.outcome;f.elements.value.value=b.po_value??'';f.elements.currency.value=b.currency||'';
  text('buyerName',b.name||b.email);text('buyerEmail',b.email);text('buyerReply',b.last_reply||'No reply text is available for this RFQ.');text('buyerNotice','');
  show('poFields',b.outcome==='won');$('buyerDialog').showModal();
}
function pipeline(buyers){
  if(!buyers.length){$('pipeline').replaceChildren(el('p','No qualified RFQs in this view. Buyers appear here when marked Qualified RFQ in Smartlead.','empty'));return;}
  const table=el('table'),head=table.createTHead().insertRow(),body=table.createTBody();
  for(const label of ['Buyer','Campaign','Stage'])head.append(el('th',label));
  for(const b of buyers){
    const r=body.insertRow(),td=r.insertCell(),btn=el('button',b.name||b.email);btn.type='button';btn.addEventListener('click',()=>openBuyer(b));td.append(btn);
    if(b.name)td.append(el('small',b.email));r.insertCell().textContent=b.crm_campaigns.name;r.insertCell().append(el('span',stages[b.outcome],'pill'));
  }
  $('pipeline').replaceChildren(table);
}
function render(d){
  const g=d.campaigns,s=d.summary,c=d.client, stamps=g.map(r=>r.synced_at&&Date.parse(r.synced_at)).filter(Boolean);
  const complete=g.length>0&&g.every(r=>r.history_complete),full=g.length>0&&stamps.length===g.length;
  let status='Awaiting campaign assignment';
  if(g.length){
    if(!full)status='Waiting for first sync';
    else if(Date.now()-Math.min(...stamps)>45*60000)status='Sync delayed · '+when(Math.min(...stamps));
    else status=(complete?'Last synced ':'Importing history · ')+when(Math.min(...stamps));
  }
  text('company',c.name);text('syncState',status);
  const num=(n)=>g.length?fmt.format(n):'—';
  $('tiles').replaceChildren(tile('Buyers contacted',num(s.buyers),'Unique email addresses'),tile('Buyers who replied',num(s.responses),'Unique email addresses'),tile('Ready to quote',num(s.ready),'Qualified RFQs awaiting a quote'),tile('Purchase orders won',num(s.won),'Recorded by your team'));
  const start=Date.parse(c.launched+'T00:00:00Z'),end=new Date(start+29*86400000);
  text('window',day(start)+' – '+day(end)+' (UTC)');text('targetLabel',num(s.first30)+' / '+fmt.format(c.target)+' qualified RFQs');$('targetBar').max=c.target;$('targetBar').value=Math.min(s.first30,c.target);
  pipeline(d.buyers);show('prev',page>0);show('next',d.more);
  list('campaigns',g,'Assigned Smartlead campaigns appear here.',r=>{
    const display=n=>n==null?'—':fmt.format(n);
    const box=row(r.name,(r.status||'Awaiting status')+' · '+display(r.sent)+' emails sent · '+display(r.replies)+' replies','Last sync '+when(r.synced_at));
    const m=r.metrics||{},details=el('details'),dl=el('dl');
    details.append(el('summary','Campaign metrics'));
    const followups=r.sent!=null&&m.unique_sent_count!=null?Math.max(0,r.sent-m.unique_sent_count):null;
    for(const [name,value] of Object.entries({'Leads in campaign':m.leads,'Unique buyers contacted':m.unique_sent_count,'Follow-up emails':followups,'Interested buyers':m.interested,'Tracked opens':m.open_count,'Tracked clicks':m.click_count,'Bounces':m.bounce_count,'Unsubscribes':m.unsubscribed_count})){
      dl.append(el('dt',name),el('dd',display(value)));
    }
    details.append(dl);box.append(details);return box;
  });
  list('activity',d.events,'New campaign activity will appear here.',e=>row(kinds[e.kind]||e.kind,(e.email||e.crm_campaigns.name)+' · '+when(e.happened_at),e.detail?.slice(0,180)));
  show('report',true);
}
async function refresh(force=false){
  if(!me||me.mustChange||!client||loading&&!force)return;
  const rev=version,serial=++sequence;loading=true;
  try{
    const d=await api('dashboard',null,{client,stage:$('stage').value,page});
    if(rev===version&&serial===sequence){render(d);text('workspaceNotice','');}
  }catch(e){if(rev===version&&serial===sequence)text('workspaceNotice',e.message);}
  finally{if(rev===version&&serial===sequence)loading=false;}
}
function form(id,notice,work){
  $(id).addEventListener('submit',async event=>{
    event.preventDefault();const f=event.currentTarget;const btn=f.querySelector('button:not([type="button"])');if(btn.disabled)return;
    btn.disabled=true;text(notice,'');
    try{await work(f);}catch(e){text(notice,e.message);}finally{btn.disabled=false;}
  });
}
form('loginForm','accessNotice',async f=>{const view=await api('login',data(f));f.reset();await session(view);});
form('passwordForm','accessNotice',async f=>{const d=data(f);if(d.password!==d.confirm)throw Error('The passwords do not match.');await api('password',{password:d.password});loginScreen('Password saved. Sign in with your new password.');});
$('signout').onclick=async()=>{try{await api('logout',{});loginScreen('You have signed out.');}catch(e){text(me?.mustChange?'accessNotice':'workspaceNotice',e.message);}};
$('chooseClient').onchange=async e=>{clearReport();client=e.target.value;show('assignForm',Boolean(client));text('adminNotice','');await refresh();};
$('stage').onchange=()=>{page=0;refresh(true);};
$('prev').onclick=()=>{page=Math.max(0,page-1);refresh(true);};$('next').onclick=()=>{page++;refresh(true);};
$('newClient').onclick=()=>{show('createForm',true);show('credentials',false);$('createForm').reset();$('createForm').elements.launched.value=new Date().toISOString().slice(0,10);text('createNotice','');$('createDialog').showModal();};
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>{
  const dialog=b.closest('dialog');
  if(dialog.id==='createDialog'){$('issuedId').value='';$('issuedPassword').value='';}
  dialog.close();
});
$('createDialog').addEventListener('close',()=>{$('issuedId').value='';$('issuedPassword').value='';$('createForm').reset();});
$('buyerDialog').addEventListener('close',()=>{selected=null;});
form('createForm','createNotice',async f=>{
  const r=await api('provision',data(f));show('createForm',false);show('credentials',true);$('issuedId').value=r.handle;$('issuedPassword').value=r.password;
  clearReport();await loadClients(r.clientId);await refresh();
});
form('assignForm','adminNotice',async f=>{const r=await api('assign',{...data(f),client});f.reset();text('adminNotice',r.name+' assigned. The scheduled sync will import campaign data.');await refresh(true);});
$('buyerForm').elements.stage.onchange=e=>show('poFields',e.target.value==='won');
form('buyerForm','buyerNotice',async f=>{if(!selected)return;const d=data(f);await api('outcome',{client,buyer:selected.id,previous:selected.outcome,stage:d.stage,value:d.stage==='won'?d.value:'',currency:d.currency.toUpperCase()});$('buyerDialog').close();await refresh(true);});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
setInterval(()=>{if(!document.hidden)refresh();},30000);
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
api('session').then(session).catch(e=>{if(me){text('workspaceNotice',e.message);}else{loginScreen(e.message,true);}});
