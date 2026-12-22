import {picker,liveMap} from './maps.js';
let evaluation=false,toast:number;
import type {Actor,Point,PublicOrder,TrackingPayload} from '../backend/src/types.js';
type Session=Actor & {token:string;name?:string};
const session:Session|null=JSON.parse(sessionStorage.getItem('tomato')||'null');
const board=document.querySelector<HTMLElement>('#board')!, nav=document.querySelector('nav')!;
function notice(s:string,error=false){
 const out=document.querySelector<HTMLElement>('#notice')!;out.className=error?'error':'success';out.textContent=s;
 clearTimeout(toast);toast=window.setTimeout(()=>out.textContent='',6500);
}
function add<K extends keyof HTMLElementTagNameMap>(parent:HTMLElement,tag:K,text='',style=''){
 const node=document.createElement(tag);
 node.textContent=text;node.className=style;parent.append(node);return node;
}
function panel(title:string){
 const p=add(board,'section','','panel');
 add(p,'h2',title);return p;
}
function handle(e:unknown){notice(e instanceof Error?e.message:String(e),true)}
type Action=()=>Promise<unknown>|void;
function button(parent:HTMLElement,title:string,action:Action,style=''){
 const b=add(parent,'button',title,style);b.type='button';
 b.onclick=async()=>{b.disabled=true;notice('');try{await action()}catch(e){handle(e)}finally{b.disabled=false}};
 return b;
}
function submit(f:HTMLFormElement,title:string,action:Action){
 const b=add(f,'button',title);
 f.onsubmit=async e=>{e.preventDefault();if(b.disabled)return;b.disabled=true;notice('');
 try{await action()}catch(e){handle(e)}finally{b.disabled=false}};
 return b;
}
function field(p:HTMLElement,title:string,type='text',value=''){
 const i=add(add(p,'label',title),'input');i.type=type;i.required=true;i.value=value;return i;
}
function coordinates(p:HTMLElement,delivery=false){
 const lat=field(p,'Latitude','number'),lng=field(p,'Longitude','number');
 lat.step=lng.step='any';
 button(p,'Use my location',()=>navigator.geolocation.getCurrentPosition(
 ({coords})=>{lat.value=String(coords.latitude);lng.value=String(coords.longitude);lng.dispatchEvent(new Event('change'))},e=>notice(e.message)),'secondary');
 if(delivery){
  picker(p,lat,lng);
  const saved=add(p,'div','','actions');
  async function addresses(){
   const {addresses}=await api<{addresses:(Point&{label:string;address:string})[]}>('addresses');
   saved.replaceChildren();
   for(const a of addresses)button(saved,a.label+' · '+a.address,()=>{
    lat.value=String(a.lat);lng.value=String(a.lng);lng.dispatchEvent(new Event('change'));
   },'secondary');
  }
  addresses().catch(handle);
  const address=field(p,'Address or landmark (optional)');address.required=false;
  button(p,'Save address',async()=>{
   if(!address.value.trim()||!lat.value||!lng.value)throw Error('Enter an address and select coordinates first.');
   await api('addresses',{label:'Saved',address:address.value,lat:+lat.value,lng:+lng.value});
   await addresses();notice('Address saved.');
  },'secondary');
 }
 return ()=>({lat:+lat.value,lng:+lng.value});
}
async function request(path:string,body?:unknown,key?:string,signal?:AbortSignal){
 const headers:Record<string,string>={};
 if(session)headers.Authorization='Bearer '+session.token;
 if(key)headers['Idempotency-Key']=key;
 if(body)headers['Content-Type']='application/json';
 const r=await fetch(path,{headers,method:body?'POST':'GET',body:JSON.stringify(body),signal,cache:'no-store'});
 if(r.status===401&&session)logout();
 if(!r.ok)throw Error((await r.json().catch(()=>null))?.error?.message||'Request failed '+r.status);
 return r;
}
async function api<T>(path:string,body?:unknown,key?:string):Promise<T>{
 return (await request('/api/'+path,body,key)).json();
}
function logout(){sessionStorage.removeItem('tomato');location.reload()}
function credentials(f:HTMLElement){
 const email=field(f,'Email','email'),password=field(f,'Password','password');password.minLength=8;
 return ()=>({email:email.value,password:password.value});
}
function login(){
 add(nav,'a','Demo console').href='/demo.html';
 document.querySelector('#intro')!.textContent='Sign in to open your customer, restaurant, rider or admin dashboard.';
 for(const mode of ['login','register']){
  const p=panel(mode==='login'?'Sign in':'New customer');
  const f=add(p,'form'),values=credentials(f);
  submit(f,mode==='login'?'Sign in':'Create account',async()=>{
   const user=await api<Session>('auth/'+mode,values());
   sessionStorage.setItem('tomato',JSON.stringify({...user,name:values().email.split('@')[0]}));location.reload();
  });
 }
}
const inr=new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'});
const money=(v:number)=>inr.format(v);
const point=(p:Point)=>p.lat+', '+p.lng;
const label=(v:string)=>v.replaceAll('_',' ').toLowerCase();
const short=(id:string)=>'#'+id.slice(0,8);
let stream:AbortController|undefined;
async function track(id:string,out:HTMLElement){
 stream?.abort();const controller=stream=new AbortController();
 const host=add(out.parentElement!,'div');const draw=liveMap(host);
 controller.signal.addEventListener('abort',()=>{host.remove();out.textContent=''});
 let delay=1000;
 while(!controller.signal.aborted){
 try{
  out.textContent='Connecting…';
  const response=await request('/api/orders/'+id+'/track',undefined,undefined,controller.signal);
  const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer='';
  while(true){
   const {value,done}=await reader.read();if(done)break;
   const lines=(buffer+value).split('\n');buffer=lines.pop()!;
   for(const line of lines)if(line.startsWith('data:')){
    const t:TrackingPayload=JSON.parse(line.slice(5));
    delay=1000;if(controller.signal.aborted)return;draw(t);
    out.textContent=[label(t.status),label(t.payment_status),t.eta_seconds==null?'ETA unavailable':'Estimated '+Math.ceil(t.eta_seconds/60)+' min',
     t.rider_location?(t.rider_online?'Rider at ':'Last seen at ')+point(t.rider_location):''].filter(Boolean).join(' · ');
    if(['CANCELLED','DELIVERED'].includes(t.status))return;
   }
  }
 }catch(e){
  if(controller.signal.aborted||e instanceof DOMException&&e.name==='AbortError')return;
 }
 if(controller.signal.aborted)return;
 out.textContent='Tracking interrupted. Reconnecting…';
 await new Promise(resolve=>setTimeout(resolve,delay));delay=Math.min(30000,delay*2);
 }
}
function orders({role}:Session){
 const p=panel(role==='rider'?'My deliveries':role==='restaurant'?'Kitchen queue':'Orders');
 const tabs=add(p,'div','','actions');
 let group='active';
 const switches=['Active','Past'].map(name=>button(tabs,name,()=>{
  group=name.toLowerCase();offset=0;stream?.abort();return refresh();
 }));
 const list=add(p,'div'),pager=add(p,'div','','actions');
 const kitchen=role==='restaurant';
 if(kitchen)p.classList.add('wide');
 const cols=['New','Preparing','Ready'].map(name=>{const col=add(list,'section');add(col,'h3',name);return col});
 add(list,'p','Loading orders…');
 let offset=0,version=0;
 async function refresh(){
  const current=++version;
  const data=await api<{orders:PublicOrder[],more:boolean}>('orders?group='+group+'&offset='+offset);
  if(current!==version)return;
  switches.forEach(b=>{const selected=b.textContent!.toLowerCase()===group;b.setAttribute('aria-pressed',String(selected));b.className=selected?'':'secondary'});
  const lanes=kitchen&&group==='active';
  list.className=lanes?'lanes':'';
  cols.forEach(col=>col.hidden=!lanes);
  const old=new Map(Array.from(list.querySelectorAll('article'),node=>[node.dataset.id,node]));
  list.querySelector(':scope > p')?.remove();pager.replaceChildren();
  if(!lanes&&!data.orders.length)add(list,'p','No orders here yet.');
  for(const o of data.orders){
   const previous=old.get(o.id);old.delete(o.id);
   const state=JSON.stringify(o);
   if(previous?.dataset.state===state)continue;
   const card=add(list,'article'),path='orders/'+o.id;
   card.dataset.id=o.id;card.dataset.state=state;
   if(previous)previous.replaceWith(card);
   add(card,'strong',short(o.id)+' · '+label(o.status));
   add(card,'p',o.items.map(i=>i.quantity+' × '+i.name).join(', '));
   add(card,'p',money(o.total)+' · Payment '+label(o.payment_status)+(o.refund_status==='NONE'?'':' · Refund '+label(o.refund_status)));
   const info=add(card,'details');add(info,'summary','Order details');
   info.ontoggle=()=>{if(info.open)api<PublicOrder>(path).then(d=>{
    timeline.replaceChildren();
    api<{events:{type:string;created_at:string;surge:boolean}[]}>(path+'/events').then(({events})=>{
     for(const event of events)add(timeline,'li',label(event.type)+(event.surge?' · Surge':'')+' · '+new Date(event.created_at).toLocaleTimeString());
    }).catch(handle);
    details.textContent=[d.id,new Date(d.created_at).toLocaleString(),'Restaurant '+d.restaurant_id,'Pickup '+point(d.pickup),'Delivery '+point(d.delivery),'Rider '+(d.rider_id||'unassigned')].join(' · ');
   }).catch(handle)};
   const details=add(info,'p'),timeline=add(info,'ol','','timeline');
   const actions=add(card,'div','','actions'),output=previous?.querySelector<HTMLElement>(':scope > div:not(.actions)')??add(card,'div');card.append(output);
   if(evaluation&&role==='customer'&&o.status==='PLACED'&&o.payment_status==='PENDING'){
    button(actions,'Pay now',async()=>{await api('eval/orders/'+o.id+'/pay',{});notice('Test payment received.');await refresh()});
   }
   const change=(title:string,status:string)=>button(actions,title,async()=>{
    if(status==='CANCELLED'&&!confirm('Cancel '+short(o.id)+'?'))return;
    await api(path+'/status',{status});notice('Order '+label(status));await refresh();
   },status==='CANCELLED'?'danger':'');
   if(role==='restaurant'||role==='admin'){
    if(o.status==='PLACED'&&o.payment_status==='PAID')change('Accept','ACCEPTED');
    if(o.status==='ACCEPTED')change('Ready for pickup','READY');
    button(actions,'Check delay',async()=>{
     const d=await api<{delay_reason:string}>('support/delays/'+o.id);answer.textContent=label(d.delay_reason);
    },'secondary');
   }
   if(role==='rider'||role==='admin'){
    if(o.status==='READY'&&o.rider_id)change('Pick up','PICKED_UP');
    if(o.status==='PICKED_UP')change('Delivered','DELIVERED');
   }
   if(role!=='rider'&&['PLACED','ACCEPTED','READY'].includes(o.status))change('Cancel','CANCELLED');
   const live=output.children[0] as HTMLElement||add(output,'p'),answer=output.children[1] as HTMLElement||add(output,'p');
   if(!['DELIVERED','CANCELLED'].includes(o.status)){
    button(actions,'Track live',()=>track(o.id,live),'secondary');
   }
   if(role==='customer'||role==='admin'){
    const help=add(card,'details');add(help,'summary','Ask order support');
    const f=add(help,'form'),q=field(f,'Tracking or delay question');q.maxLength=1000;
    submit(f,'Ask',async()=>{
     const result=await api<{answer:string}>('support/ask',{order_id:o.id,question:q.value});
     answer.textContent=result.answer;
    });
   }
   if(previous){
    const prior=previous.querySelectorAll('details');
    info.open=prior[0].open;
    if(prior[1])card.querySelectorAll('details')[1].replaceWith(prior[1]);

   }
  }
   for(const node of old.values())node.remove();
   const counts=[0,0,0];
   data.orders.forEach((order,i)=>{
    const row=list.querySelector('article[data-id="'+order.id+'"]')!;
    const lane=order.status==='PLACED'?0:order.status==='ACCEPTED'?1:2;
    const parent=lanes?cols[lane]:list;
    const index=lanes?1+counts[lane]++:i+cols.length;
    if(parent.children[index]!==row)parent.insertBefore(row,parent.children[index]??null);
   });
   cols.forEach((col,i)=>{col.querySelector(':scope > p')?.remove();if(!counts[i])add(col,'p','No orders')});
  if(offset)button(pager,'Previous',()=>{offset-=50;return refresh()});
  if(data.more)button(pager,'Next',()=>{offset+=50;return refresh()});
 }
 setInterval(()=>{if(!document.hidden)refresh().catch(handle)},5000);
 button(nav,'Refresh orders',refresh,'secondary');refresh().catch(handle);
 return ()=>{offset=0;return refresh()};
}

type Dish={description?:string;category?:string;id:string;sku:string;name:string;price_minor:number;active?:boolean};
async function menu(user:Session,refresh:()=>Promise<void>){
 const shopping=user.role==='customer',p=panel(shopping?'Place an order':'Manage menu');
 if(shopping)board.prepend(p);
 let id=user.id;
 const content=add(p,'div');
 if(user.role!=='restaurant'){
  const {restaurants}=await api<{restaurants:(Point&{id:string;name?:string;address?:string;accepting_orders:boolean})[]}>('restaurants');
  const select=add(add(p,'label','Restaurant'),'select');p.append(content);
  const cards=add(p,'div','','shops');p.append(content);
  select.add(new Option('Choose a restaurant',''));
  for(const r of restaurants){
   const title=r.name||short(r.id);
   const card=button(cards,title,()=>{select.value=r.id;select.dispatchEvent(new Event('change'))},'shop');
   add(card,'span',r.address||point(r));card.disabled=shopping&&!r.accepting_orders;
   const option=new Option(title+' · '+point(r)+(r.accepting_orders?'':' · Closed'),r.id);
   option.disabled=shopping&&!r.accepting_orders;select.add(option);
  }
  select.onchange=()=>{id=select.value;load().catch(handle)};
  if(!restaurants.length)add(content,'p','No restaurants available.');
 }else await load();
 async function load(){
  content.replaceChildren();if(!id)return;
  const path='restaurants/'+id+'/menu';
  content.textContent='Loading menu…';
  const {menu}=await api<{menu:Dish[]}>(path+(shopping?'':'?manage=1'));
  if(path!=='restaurants/'+id+'/menu')return;
  content.replaceChildren();const f=add(content,'form');
  if(shopping){
   if(!menu.length){add(f,'p','No dishes available.');return}
   const items=menu.map(d=>{
    const row=add(f,'article','','dish');
    add(row,'strong',d.name+' · '+money(d.price_minor/100));
    if(d.category||d.description)add(row,'p',[d.category,d.description].filter(Boolean).join(' · '));
    const stepper=add(row,'div','','actions stat');
    const down=button(stepper,'−',()=>{qty.stepDown();qty.dispatchEvent(new Event('input',{bubbles:true}))},'secondary');
    down.setAttribute('aria-label','Remove '+d.name);
    const qty=add(stepper,'input');qty.type='number';qty.min='0';qty.max='20';qty.defaultValue='0';qty.setAttribute('aria-label',d.name+' quantity');
    button(stepper,'+',()=>{qty.stepUp();qty.dispatchEvent(new Event('input',{bubbles:true}))}).setAttribute('aria-label','Add '+d.name);
    return {d,qty};
   });
   const cart=add(f,'div','','cart stat'),total=add(cart,'strong');
   (f.oninput=()=>{total.textContent='Total '+money(items.reduce((sum,{qty,d})=>sum+Number(qty.value)*d.price_minor,0)/100)})();
   add(f,'p','Delivery coordinates');const delivery=coordinates(f,true);
   add(f,'p',evaluation?'Test mode · Pay from your order card.':'Payment is confirmed separately by the payment provider.');
   let last='',key='';
   const place=submit(f,'Place order',async()=>{
    const body={restaurant_id:id,delivery:delivery(),items:items.filter(x=>+x.qty.value>0).map(({d,qty})=>({menu_item_id:d.id,quantity:+qty.value}))};
    if(!body.items.length)throw Error('Choose at least one dish.');
    if(last!==JSON.stringify(body)){last=JSON.stringify(body);key=crypto.randomUUID()}
    const order=await api<PublicOrder>('orders',body,key);
    last='';notice('Order '+short(order.id)+' placed.');f.reset();total.textContent='Total '+money(0);await refresh();
   });cart.append(place);f.append(cart);
  }else{
   const sku=field(f,'SKU'),name=field(f,'Dish name'),price=field(f,'Price','number');
   const category=field(f,'Category'),description=field(f,'Description');category.required=description.required=false;
   price.step='0.01';price.min='0.01';sku.pattern='[a-zA-Z0-9_\\-]+';
   const active=add(add(f,'label','Available'),'input');active.type='checkbox';active.defaultChecked=true;
   submit(f,'Save dish',async()=>{
    await api(path,{description:description.value,category:category.value,sku:sku.value,name:name.value,price_minor:Math.round(+price.value*100),active:active.checked});
    await load();notice('Menu saved.');
   });
   for(const d of menu){
    const row=add(content,'article',d.name+' · '+money(d.price_minor/100)+(d.active?'':' · Hidden'),'stat');
    button(row,'Edit',()=>{sku.value=d.sku;name.value=d.name;price.value=(d.price_minor/100).toFixed(2);category.value=d.category??'';description.value=d.description??'';active.checked=!!d.active;name.focus()},'secondary');
   }
  }
 }
}
function rider(user:Session,refresh:()=>Promise<void>){
 const p=panel('Delivery offers'),path='riders/'+user.id;
 const f=add(p,'form'),coords=coordinates(f);
 add(f,'p','Update your position regularly to stay available for dispatch.');
 const online=add(add(p,'label','Online'),'input');online.type='checkbox';
 const stamp=add(p,'p','No position sent yet.');
 let watch:number|undefined,timer:number|undefined,position:GeolocationPosition|undefined,busy=false;
 async function send(point:Point){
  if(busy)return;
  busy=true;
  try{await api(path+'/location',point);stamp.textContent='Last sent '+new Date().toLocaleTimeString()}
  finally{busy=false}
 }
 function stop(){
  if(watch!==undefined)navigator.geolocation.clearWatch(watch);
  clearInterval(timer);position=undefined;online.checked=false;
 }
 online.onchange=()=>{
  if(!online.checked)return stop();
  if(!navigator.geolocation){stop();notice('Location unavailable');return}
  watch=navigator.geolocation.watchPosition(pos=>{
   if(!online.checked)return;
   const first=!position;position=pos;if(first)ping();
  },e=>{stop();notice(e.message)},{enableHighAccuracy:true});
  function ping(){if(position)send({lat:position.coords.latitude,lng:position.coords.longitude}).catch(handle)}
  timer=window.setInterval(ping,5000);
 };
 window.addEventListener('pagehide',stop);
 function countdown(){
  for(const el of offers.querySelectorAll<HTMLElement>('[data-expires]')){
   const seconds=Math.max(0,Math.ceil((Date.parse(el.dataset.expires!)-Date.now())/1000));
   el.textContent=seconds+' seconds remaining';
   if(!seconds)el.parentElement!.querySelectorAll('button').forEach(b=>b.disabled=true);
  }
 }
 setInterval(countdown,1000);
 let lastOffers='';
 const offers=add(p,'div'),route=add(p,'div');
 async function update(){
  const data=await api<{offers:{offer_id:string;order_id:string;expires_at:string}[]}>(path+'/offers');
  if(lastOffers!==JSON.stringify(data.offers)){
  lastOffers=JSON.stringify(data.offers);offers.replaceChildren();
  if(!data.offers.length)add(offers,'p','No pending offers.');
  for(const o of data.offers){
   const row=add(offers,'article');const time=add(row,'strong');time.dataset.expires=o.expires_at;
   const controls=add(row,'div','','actions');
   button(controls,'Reject',async()=>{await api(path+'/offers/'+o.offer_id+'/reject',{});await update()},'danger');
   button(controls,'Accept '+short(o.order_id),async()=>{
   await api(path+'/offers/'+o.offer_id+'/accept',{});await Promise.all([refresh(),update()]);
  });}countdown();
  }
  const plan=await api<{stops:(Point&{order_id:string;type:string})[];total_distance_km:number|null}>(path+'/route');
  route.replaceChildren();add(route,'h3','Route');
  add(route,'p',plan.total_distance_km===null?'Update location to plan your route.':plan.total_distance_km+' km');
  for(const s of plan.stops)add(route,'p',s.type+' '+short(s.order_id)+' · '+point(s));
 }
 submit(f,'Update location',async()=>{await send(coords());notice('Location updated.');await update()});
 button(f,'Refresh offers and route',update,'secondary');
 update().catch(handle);setInterval(()=>{if(!document.hidden)update().catch(handle)},5000);
}
function admin(){
 const p=panel('Operations'),body=add(p,'div');
 async function update(){
  const [summary,{alerts},{refunds},{delays}]=await Promise.all([

   api<{alerts:string;reviews:string;refunds:string;zones:{x:number;y:number;waiting:string;oldest:string;surge:boolean}[]}>('ops/summary'),
   api<{alerts:{order_id:string;first_seen_at:string}[]}>('ops/dispatch-alerts'),
   api<{refunds:{id:string;order_id:string;amount:number;reason:string}[]}>('ops/refunds'),api<{delays:{order_id:string;delay_reason:string}[]}>('ops/delays')
  ]);
  body.replaceChildren();
  const metrics=add(body,'div','','metrics');
  for(const stat of [summary.alerts+' alerts',summary.reviews+' payment reviews',summary.refunds+' refunds'])add(metrics,'strong',stat);
  add(body,'h3','Delayed orders');
  if(!delays.length)add(body,'p','No delays detected.');
  for(const d of delays)add(body,'p',short(d.order_id)+' · '+label(d.delay_reason));
  add(body,'h3','Dispatch zones');
  if(!summary.zones.length)add(body,'p','No orders waiting for dispatch.');
  for(const z of summary.zones)add(body,'p','Zone '+z.x+', '+z.y+' · '+z.waiting+' waiting since '+new Date(z.oldest).toLocaleString()+(z.surge?' · Surge':''));
  for(const a of alerts)add(body,'p','Dispatch alert · '+a.order_id+' · '+new Date(a.first_seen_at).toLocaleString());
  for(const r of refunds){
   const f=add(body,'form');add(f,'p',r.order_id+' · '+label(r.reason)+' · '+money(r.amount));
   const reference=field(f,'Completed refund reference');
   submit(f,'Confirm refund',async()=>{
    await api('ops/refunds/'+r.id+'/confirm',{reference:reference.value});await update();notice('Refund confirmed.');
   });
  }
 }
 button(p,'Refresh operations',update);update().catch(handle);
 const diagnostics=add(p,'details');add(diagnostics,'summary','Service health and metrics');
 const result=add(diagnostics,'pre');
 button(diagnostics,'Check services',async()=>{
  result.textContent=(await Promise.all(['/health','/ready','/metrics'].map(async path=>(await request(path)).text()))).join('\n');
 });
 const f=add(panel('Create account'),'form'),values=credentials(f),role=add(add(f,'label','Role'),'select');
 for(const r of ['restaurant','rider','customer'])role.add(new Option(r,r));
 const locationFields=add(f,'div'),coords=coordinates(locationFields),restaurantName=field(locationFields,'Restaurant name'),restaurantAddress=field(locationFields,'Restaurant address'),capacity=field(f,'Rider capacity','number','2');
 capacity.min='1';capacity.max='20';
 (role.onchange=()=>{
  locationFields.hidden=role.value!=='restaurant';
  locationFields.querySelectorAll('input').forEach(i=>i.disabled=!!locationFields.hidden);
  capacity.parentElement!.hidden=capacity.disabled=role.value!=='rider';
 })();
 submit(f,'Create account',async()=>{
  const actor=await api<Actor>('auth/provision',{...values(),role:role.value,...(role.value==='restaurant'?{...coords(),name:restaurantName.value,address:restaurantAddress.value}:role.value==='rider'?{capacity:+capacity.value}:{})});
  notice('Created '+actor.role+' '+actor.id+'. Reload to update the directory.');f.reset();role.dispatchEvent(new Event('change'));
 });
 add(nav,'a','API docs').href='/docs';
}
if(!session)login();
else{
 const {role}=session;
 document.querySelector<HTMLElement>('.hero')!.hidden=true;
 document.title='Tomato | '+role;
 add(document.querySelector('header')!,'strong',role.toUpperCase()+' DASHBOARD · '+(session.name??short(session.id)),'eyebrow');
 evaluation=(await api<{evaluation:boolean}>('config').catch(()=>({evaluation:false}))).evaluation;
 button(nav,'Sign out',logout);
 if(role==='admin')admin();
 const refresh=orders(session);
 if(role==='rider')rider(session,refresh);
 else menu(session,refresh).catch(handle);
}
