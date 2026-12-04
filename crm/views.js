export const $=id=>document.getElementById(id);
export function el(tag,value,className){
  const node=document.createElement(tag);
  if(value!=null)node.textContent=value;
  if(className)node.className=className;
  return node;
}
function element(tag,children,className){const node=el(tag,null,className);node.append(...children);return node;}
export const fmt=n=>new Intl.NumberFormat().format(n??0);
export const when=date=>date?new Date(date).toLocaleString(undefined,{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}):'—';
const day=date=>new Date(date).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const statusNames={'not-reached':'Not reached',reached:'Reached',replied:'Replied',qualified:'Qualified',sent:'Sent',reply:'Reply'};
export function icon(key){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('class','icon');svg.setAttribute('aria-hidden','true');
  const use=document.createElementNS(svg.namespaceURI,'use');use.setAttribute('href','#i-'+key);svg.append(use);return svg;
}
export function link(label,href,cls='table-link'){const a=el('a',label,cls);a.href=href;return a;}
function button(label,fn,cls='quiet'){const b=el('button',label,cls);b.type='button';b.onclick=fn;return b;}
const card=(...children)=>element('section',children,'card');
const head=(title,action)=>element('div',[el('h2',title),...(action?[action]:[])],'card-head');
const empty=(title,detail='')=>element('div',[el('strong',title),detail],'empty-state');
const chip=status=>el('span',statusNames[status]||status,'chip '+status);
function table(headers,records){
  const t=el('table');const row=t.createTHead().insertRow();
  for(const title of headers){const h=el('th',title);h.scope='col';row.append(h);}
  const body=t.createTBody();
  for(const cells of records){
    const r=body.insertRow();
    cells.forEach((value,i)=>{const cell=r.insertCell();cell.dataset.label=headers[i];cell.append(value||'—');});
  }
  return element('div',[t],'scroll');
}
function field(label,value){return element('div',[el('small',label),value instanceof Node?value:el('span',value||'—')],'field');}
function external(value){
  if(!value)return '—';
  try{
    const url=new URL(/^[a-z][a-z\d+.-]*:/i.test(value)?value:'https://'+value);
    if(!['https:','http:'].includes(url.protocol))return '—';
    const a=link(value,url.href);a.target='_blank';a.rel='noopener noreferrer';return a;
  }catch{return '—';}
}
function mailLink(row,ctx,label='View email'){return link(label,ctx.url('email',{id:row.id}),label==='View email'?'mail-action':'table-link');}
function leadLink(row,ctx){return link(row.name||row.email,ctx.url('lead',{id:row.buyer_id||row.id}));}
function mailboxTable(rows,ctx){
  return table(['Activity','Subject','Prospect','Company','Email address','Phone','Date','Email'],rows.map(r=>[
    chip(r.direction),mailLink(r,ctx,r.subject||'(No subject)'),leadLink(r,ctx),r.company,r.email,r.phone,when(r.occurred_at),mailLink(r,ctx)]));
}
export function overview(d,ctx){
  const summary=d.summary,hasCampaign=d.campaigns.length>0;
  const tiles=el('div',null,'tiles');
  for(const [key,label] of [['sent','Sent'],['replies','Replies'],['qualified','Qualified']]){
    const tile=link('',ctx.url('leads',{filter:key}),'tile');tile.append(el('span',label),icon(key),el('strong',hasCampaign?fmt(summary[key]):'—'));tiles.append(tile);
  }
  const start=Date.parse(d.client.launched+'T00:00:00Z');
  const progress=el('progress');progress.max=d.client.target;progress.value=Math.min(summary.first30,progress.max);progress.setAttribute('aria-label','Qualified RFQs in the first 30 days');
  const goal=card(element('div',[el('h2','First 30 days'),el('p',day(start)+' – '+day(start+29*86400000)+' (UTC)','muted')]),el('strong',(hasCampaign?fmt(summary.first30):'—')+' / '+fmt(d.client.target)+' qualified RFQs'),progress);
  goal.classList.add('progress-card');
  const activity=card(head('Activity',link('View leads and opportunities',ctx.url('leads'),'button-link')),
    d.activity.length?mailboxTable(d.activity,ctx):empty('No email activity yet','The latest 10 sent emails and replies will appear here.'));
  return [tiles,goal,activity];
}
function select(options,value){
  const result=el('select');
  for(const [k,label] of options)result.append(new Option(label,k));
  result.value=value;return result;
}
function label(text,input){input.setAttribute('aria-label',text);return element('label',[text,input]);}
function pager(page,total,next,change){
  const prev=button('Previous',()=>change(page-1)),forward=button('Next',()=>change(page+1));prev.disabled=page===0;forward.disabled=!next;
  const count=total==null?'Page '+(page+1):total?fmt(page*50+1)+'–'+fmt(Math.min((page+1)*50,total))+' of '+fmt(total):'0 prospects';
  return element('div',[el('span',count),element('div',[prev,forward])],'pager');
}
export function leads(data,ctx,p){
  const q=el('input');q.type='search';q.placeholder='Name, company or email';q.maxLength=180;q.value=p.get('q')||'';
  const status=select([['all','All statuses'],['not-reached','Not reached'],['reached','Reached'],['replied','Replied'],['qualified','Qualified'],
    ['sent','Has received an email'],['replies','Has replied']],p.get('filter')||'all');
  const campaign=select([['','All campaigns'],...ctx.dashboard.campaigns.map(c=>[String(c.id),c.name])],p.get('campaign')||'');
  const form=el('form',null,'filters'),apply=el('button','Apply','quiet');apply.type='submit';
  const update=()=>ctx.go('leads',{filter:status.value,q:q.value.trim(),campaign:campaign.value,...(p.get('filter')===status.value?{start:p.get('start'),end:p.get('end')}:{})});
  form.append(label('Search',q),label('Status filter',status),label('Campaign',campaign),apply);
  form.onsubmit=e=>{e.preventDefault();update();};status.onchange=update;campaign.onchange=update;
  const section=card(head('Prospect directory',el('span',fmt(data.total)+' prospects','subtle')),form);
  if(ctx.dashboard.campaigns.some(c=>!c.roster_complete))section.append(el('p','Importing your campaign prospects. More records will appear as Smartlead syncs.','meta-flag'));
  if(p.get('start'))section.append(element('p',[day(p.get('start'))+' – '+day(Date.parse(p.get('end'))-86400000)+' (UTC) · ',link('Clear date range',ctx.url('leads',{filter:status.value,q:q.value,campaign:campaign.value}))],'meta-flag'));
  const rows=data.rows||[];
  section.append(rows.length?table(['Prospect','Company','Status','Email address','Phone','Website','LinkedIn','Campaign','Email'],rows.map(r=>[
    element('div',[leadLink(r,ctx),el('small',r.job_title||'','cell-sub')]),r.company,chip(r.status),r.email,r.phone,external(r.website),
    external(r.linkedin),r.campaign,r.message_id?mailLink({id:r.message_id},ctx):'—'])):empty('No matching prospects','Try a different search or status filter.'));
  const page=Number(p.get('page')||0);
  section.append(pager(page,data.total,(page+1)*50<data.total,n=>ctx.go('leads',{...Object.fromEntries(p),page:n})));
  return [section];
}
export function leadDetail(data,ctx,p){
  const r=data.lead;
  const info=card(head(r.name||r.email,chip(r.status)),element('div',[
    field('Email address',r.email),field('Company',r.company),field('Phone',r.phone),field('Job title',r.job_title),
    field('Website',external(r.website)),field('LinkedIn',external(r.linkedin)),field('Location',r.location),field('Campaign',r.campaign)],'detail-grid'));
  const mail=card(head('Email history'),data.messages.length?table(['Date','Direction','Subject','Email'],data.messages.map(m=>[
    when(m.occurred_at),chip(m.direction),mailLink(m,ctx,m.subject||'(No subject)'),mailLink(m,ctx)])):empty('No emails recorded for this prospect'));
  const page=Number(p.get('page')||0);
  if(page||data.more)mail.append(pager(page,null,data.more,n=>ctx.go('lead',{id:r.id,page:n})));
  return [link('All prospects',ctx.url('leads'),'crumb'),info,mail];
}
export function emailDetail(data,ctx){
  const r=data.email;
  return [element('div',[link('Activity',ctx.url('overview'),'crumb'),link('Prospect email history',ctx.url('lead',{id:r.buyer_id}),'crumb')],'back-actions'),
    card(head(r.subject||'(No subject)',chip(r.direction)),element('div',[field('From',r.sender),field('To',r.recipient),
      field('Date',when(r.occurred_at)),field('Campaign',r.campaign),field('Prospect',leadLink(r,ctx))],'detail-grid'),
    el('div',r.body||'Smartlead did not supply a body for this message.','body-copy'))];
}
const svgNS='http://www.w3.org/2000/svg';
function shape(tag,attrs,label){const s=document.createElementNS(svgNS,tag);for(const [k,v] of Object.entries(attrs))s.setAttribute(k,v);if(label)s.textContent=label;return s;}
export function analytics(points,ctx,p){
  const unit=p.get('unit')||'day';
  const seg=el('div',null,'seg');
  for(const [key,name] of [['day','Daily'],['month','Monthly'],['year','Yearly']]){
    const b=button(name,()=>ctx.go('analytics',{unit:key}));b.setAttribute('aria-pressed',String(unit===key));seg.append(b);
  }
  const chart=card(head('Outreach over time',seg)),legend=el('div',null,'legend-row');
  const metrics=[['sent','Sent'],['replies','Replies'],['qualified','Qualified']];
  for(const [key,name] of metrics)legend.append(element('span',[el('i',null,'series-'+key),name]));
  chart.append(legend);
  const W=760,H=210,L=42,R=12,T=12,B=35,plotH=H-T-B;
  const svg=shape('svg',{viewBox:'0 0 '+W+' '+H,class:'plot',role:'group','aria-label':'Outreach by '+unit+' in UTC'});
  const max=Math.max(1,...points.flatMap(r=>metrics.map(([k])=>Number(r[k])))),gap=(W-L-R)/Math.max(points.length,1);
  for(const tick of [...new Set([0,Math.round(max/2),max])]){
    const y=T+plotH-plotH*tick/max;svg.append(shape('line',{x1:L,x2:W-R,y1:y,y2:y}),shape('text',{x:L-8,y:y+4,'text-anchor':'end'},fmt(tick)));
  }
  for(const [i,row] of points.entries()){
    const x=L+i*gap,bar=Math.min(16,(gap-5)/3),start=x+(gap-3*bar)/2;
    const title=new Intl.DateTimeFormat(undefined,unit==='year'?{year:'numeric',timeZone:'UTC'}:unit==='month'?{month:'short',year:'2-digit',timeZone:'UTC'}:{month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(row.start));
    for(const [j,[key,name]] of metrics.entries()){
      const value=Number(row[key]);if(!value)continue;
      const height=plotH*value/max;const anchor=shape('a',{href:ctx.url('leads',{filter:key,start:row.start,end:row.finish}),'aria-label':title+', '+value+' '+name});
      anchor.append(shape('title',{},title+' · '+name+' '+fmt(value)),shape('rect',{x:start+j*bar,y:T+plotH-height,width:Math.max(2,bar-1),height,rx:2,class:'series-'+key}));svg.append(anchor);
    }
    if(i%Math.ceil(points.length/8)===0||i===points.length-1)svg.append(shape('text',{x:x+gap/2,y:H-12,'text-anchor':'middle'},title));
  }
  chart.append(element('div',[svg],'plot-wrap'));
  if(!points.some(r=>metrics.some(([k])=>r[k]>0)))chart.append(el('p','No recorded activity in this period.','subtle'));
  chart.append(el('p','UTC · Select a bar to view the prospects for that period.','subtle'));
  const dist=card(head('Prospects by status')),list=el('div',null,'stage-list'),s=ctx.dashboard.summary;
  for(const [key,num] of [['not-reached',s.unreached],['reached',s.reached],['replied',s.replied],['qualified',s.qualified]]){
    const a=link('',ctx.url('leads',{filter:key}));const bar=el('progress');bar.max=Math.max(1,s.total);bar.value=num;bar.setAttribute('aria-label',statusNames[key]);
    a.append(el('span',statusNames[key]),bar,el('strong',fmt(num)));list.append(a);
  }
  dist.append(list);return [chart,dist];
}
export function settings(ctx){
  const mode=select([['light','Light'],['dark','Dark']],ctx.theme());
  mode.onchange=()=>ctx.applyTheme(mode.value);
  const appearance=card(element('div',[el('h2','Appearance'),label('Workspace theme',mode)],'settings-row'));
  const info=card(head('Account'),element('div',[field('Client ID',ctx.account.handle),field('Workspace',ctx.dashboard?.client.name||'Acquix'),field('Access',ctx.account.admin?'Administrator':'Client')],'detail-grid'));
  const form=el('form',null,'settings-form'),password=el('input'),confirm=el('input'),notice=el('p','','notice'),save=el('button','Save new password','primary');
  notice.setAttribute('role','status');
  for(const input of [password,confirm]){input.type='password';input.autocomplete='new-password';input.minLength=12;input.maxLength=72;input.required=true;}
  form.append(label('New password',password),label('Confirm new password',confirm),save,notice);
  form.onsubmit=async e=>{e.preventDefault();if(password.value!==confirm.value){notice.textContent='The passwords do not match.';return;}save.disabled=true;
    try{await ctx.password(password.value);}catch(err){notice.textContent=err.message;}finally{save.disabled=false;}};
  return [info,appearance,card(head('Change password'),form),button('Sign out',ctx.logout)];
}

export {element,button,card,head,empty,table,label,select,pager,field};
