import {el,element,fmt,when,link,card,head,empty,table,label,select,button,field,icon} from './views.js';

const metrics=[['sent','Warmup sends'],['replies','Warmup replies'],['rescued','Saved from spam']];
const number=n=>n==null?'—':fmt(n);
const date=s=>s?new Date(s+'T00:00:00Z').toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}):'—';
const period=(a,b)=>a&&b?date(a)+' – '+date(b):'Awaiting report';
const provider=code=>({GMAIL:'Google Workspace',OUTLOOK:'Microsoft 365'}[code]||code||'—');
function total(boxes,key){return boxes.length&&boxes.every(b=>b[key]!=null)?boxes.reduce((v,b)=>v+Number(b[key]),0):null;}
function dates(boxes){
  const sorted=key=>boxes.map(b=>b[key]).filter(Boolean).sort();
  return [sorted('first_day')[0],sorted('last_day').at(-1)];
}
function sameWindow(boxes){
  const first=boxes[0];
  return first?.window_start&&first?.window_end&&boxes.every(b=>b.window_start===first.window_start&&b.window_end===first.window_end)?first:null;
}
const linkToInbox=(ctx,b)=>link(b.email,ctx.url('leads',{mode:'inboxes',inbox:b.id}));
function status(box){
  const text=box.status?.toLowerCase()||'unreported';
  return el('span',text.charAt(0).toUpperCase()+text.slice(1),'chip '+(text==='active'?'replied':'not-reached'));
}
function boxTable(boxes,ctx){
  return table(['Inbox','Provider','Warmup','Sent','Replies','Received¹','Reputation'],boxes.map(b=>[
    linkToInbox(ctx,b),provider(b.provider),status(b),number(b.sent),number(b.replies),number(b.window_received),b.reputation||'—']));
}
function windowNote(boxes){
  const current=sameWindow(boxes);
  return el('p','¹ Received counts warmup emails from other inboxes. '+(current?'Smartlead reporting period: '+period(current.window_start,current.window_end)+'.':'Each inbox shows its latest reported window.'),'subtle');
}
export function warmupOverview(d,ctx){
  const boxes=d.warmup,current=sameWindow(boxes),tiles=el('div',null,'tiles'),range=dates(boxes);
  for(const [title,value,params,glyph] of [
    ['Warmup sends',total(boxes,'sent'),{metric:'sent'},'sent'],
    ['Warmup replies',total(boxes,'replies'),{metric:'replies'},'replies'],
    ['Emails received¹',current?total(boxes,'window_received'):null,{mode:'inboxes'},'mail']
  ]){
    const a=link('',ctx.url('leads',params),'tile');a.append(el('span',title),icon(glyph),el('strong',number(value)));tiles.append(a);
  }
  const recorded=range[0]?'Recorded sends and replies · '+period(...range):'Waiting for the first warmup sync.';
  const active=boxes.filter(b=>b.status==='ACTIVE').length;
  return [el('p',recorded,'meta-flag'),tiles,windowNote(boxes),card(head('Inbox performance',link('View activity',ctx.url('leads'),'button-link')),
    el('p',active+' active · '+boxes.length+' assigned inboxes','meta-flag'),
    boxes.length?boxTable(boxes,ctx):empty('No warmup inboxes assigned'))];
}
function tabs(ctx,mode){
  const nav=el('nav',null,'warmup-tabs');nav.setAttribute('aria-label','Warmup activity views');
  for(const [key,title] of [['daily','Daily activity'],['inboxes','Inboxes']]){
    const a=link(title,ctx.url('leads',key==='inboxes'?{mode:'inboxes'}:{}),'button-link');
    if(key===mode)a.setAttribute('aria-current','page');nav.append(a);
  }
  return nav;
}
function actualMessages(box){
  const area=card(head('Original warmup emails'));
  area.append(el('p','Open '+box.email+' and search its Smartlead warmup identifier to find matching messages.','meta-flag'));
  if(box.search_tag){
    const code=el('code',box.search_tag),copy=button('Copy search phrase',async()=>{
      try{await navigator.clipboard.writeText(box.search_tag);copy.textContent='Copied';}catch{copy.textContent='Select the phrase to copy';}
    });
    area.append(element('div',[code,copy],'warmup-actions'));
  }
  const url=box.provider==='GMAIL'?'https://mail.google.com/mail/?authuser='+encodeURIComponent(box.email):box.provider==='OUTLOOK'?'https://outlook.office.com/mail/':null;
  if(url){const a=link(box.provider==='GMAIL'?'Open Gmail':'Open Outlook',url,'button-link');a.target='_blank';a.rel='noopener noreferrer';area.append(a);}
  return area;
}
export function warmupLeads(result,ctx,p){
  const boxes=ctx.dashboard.warmup,mode=p.get('mode')==='inboxes'?'inboxes':'daily';
  const id=p.get('inbox')||'',box=boxes.find(b=>String(b.id)===id);
  const chooser=select([['','All inboxes'],...boxes.map(b=>[String(b.id),b.email])],id);
  if(mode==='inboxes'){
    chooser.onchange=()=>ctx.go('leads',{mode:'inboxes',inbox:chooser.value});
    const views=[tabs(ctx,mode),card(head(box?box.email:'Warmup inboxes'),label('Choose inbox',chooser))];
    if(!box){views.push(card(head('Inbox breakdown'),boxTable(boxes,ctx),windowNote(boxes)));return views;}
    views.push(card(head('Inbox details',link('Daily activity',ctx.url('leads',{inbox:box.id}),'button-link')),
      element('div',[field('Provider',provider(box.provider)),field('Status',box.status),field('Reputation',box.reputation),
        field('Recorded sends',number(box.sent)),field('Recorded replies',number(box.replies)),field('Saved from spam',number(box.rescued)),
        field('Daily sending limit',number(box.target_per_day)),field('Configured reply rate',box.configured_reply_rate==null?'—':box.configured_reply_rate+'%'),
        field('Last updated',when(box.synced_at))],'detail-grid')),
      card(head('Latest Smartlead report'),el('p',period(box.window_start,box.window_end),'subtle'),
        element('div',[field('Sent',number(box.window_sent)),field('Received',number(box.window_received)),
        field('Landed in inbox',number(box.window_inbox)),field('Spam',number(box.window_spam))],'detail-grid')),actualMessages(box));
    return views;
  }
  const metric=p.get('metric')||'all',which=select([['all','All daily records'],...metrics],metric);
  const from=el('input'),through=el('input');from.type='date';through.type='date';from.value=p.get('start')||'';
  const shift=(s,n)=>new Date(Date.parse(s+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
  if(p.get('end'))through.value=shift(p.get('end'),-1);
  const change=()=>ctx.go('leads',{inbox:chooser.value,metric:which.value,start:from.value,end:through.value?shift(through.value,1):null});
  const form=el('form',null,'filters');const apply=el('button','Apply','quiet');apply.type='submit';
  form.append(label('Inbox',chooser),label('Activity',which),label('From',from),label('Through',through),apply);
  form.onsubmit=e=>{e.preventDefault();if(from.value&&through.value&&from.value>through.value){through.setCustomValidity('Choose an end date on or after the start date.');through.reportValidity();return;}change();};
  through.oninput=from.oninput=()=>through.setCustomValidity('');
  chooser.onchange=which.onchange=change;
  const rows=result?.rows||[],totalRows=result?.total||0,page=Number(p.get('page')||0);
  const section=card(head('Warmup activity'),el('p','Each row is one inbox on one day. Select an inbox for its details and mailbox search.','meta-flag'),form,
    rows.length?table(['Date','Inbox','Warmup sends','Replies','Saved from spam'],rows.map(r=>[date(r.day),linkToInbox(ctx,r),number(r.sent),number(r.replies),number(r.rescued)])):empty('No warmup activity matches these filters'));
  const paging=el('div',null,'pager');paging.append(el('span',totalRows?fmt(page*50+1)+'–'+fmt(Math.min(totalRows,(page+1)*50))+' of '+fmt(totalRows)+' inbox-days':'0 records'));
  const prev=button('Previous',()=>ctx.go('leads',{...Object.fromEntries(p),page:page-1})),next=button('Next',()=>ctx.go('leads',{...Object.fromEntries(p),page:page+1}));prev.disabled=page===0;next.disabled=(page+1)*50>=totalRows;paging.append(element('div',[prev,next]));section.append(paging);
  return [tabs(ctx,mode),section];
}
export function warmupAnalytics(series,ctx,p){
  const unit=p.get('unit')||'day',controls=el('div',null,'seg');
  for(const [key,title] of [['day','Daily'],['month','Monthly'],['year','Yearly']]){
    const b=button(title,()=>ctx.go('analytics',{unit:key}));b.setAttribute('aria-pressed',String(key===unit));controls.append(b);
  }
  const chart=card(head('Warmup volume',controls),el('p','Select a count to see the inbox activity behind it.','meta-flag'));
  if(!series?.length){chart.append(empty('No warmup history yet'));return [chart];}
  const max=Math.max(1,...series.flatMap(r=>[r.sent||0,r.replies||0,r.rescued||0]));
  function bar(row,key){
    const a=link('',ctx.url('leads',{metric:key,start:row.start,end:row.finish}),'warmup-bar');
    const track=el('progress');track.max=max;track.value=row[key]||0;
    const title=metrics.find(([id])=>id===key)[1];a.setAttribute('aria-label',row.start+' '+title+' '+number(row[key]));
    track.setAttribute('aria-hidden','true');a.append(track,el('strong',number(row[key])));return a;
  }
  chart.append(table(['Period','Sends','Replies','Saved from spam'],[...series].reverse().map(r=>[
    unit==='year'?r.start.slice(0,4):unit==='month'?r.start.slice(0,7):date(r.start),...metrics.map(([key])=>bar(r,key))
  ])));
  return [chart];
}
