import type {Actors,ClientRider,ClientOrder,ClientOffer,TrackEvent,MenuItem,SupportResponse} from '../scripts/client.js';
type DemoOrder=ClientOrder&Partial<TrackEvent>;
let actors:Actors|undefined,order:DemoOrder|undefined,rider:ClientRider|undefined,stream:AbortController|undefined;
let location={lat:26.2183,lng:78.1828};
const el=(id:string)=>{const node=document.getElementById(id);if(!node)throw Error('Missing element '+id);return node;};
const log=(x:unknown)=>{el('log').textContent=new Date().toLocaleTimeString()+' '+(typeof x==='string'?x:JSON.stringify(x))+'\n'+el('log').textContent;};
async function api<T>(path:string,method='GET',body?:unknown,token?:string,headers:Record<string,string>={}):Promise<T>{
 const response=await fetch(path,{method,headers:{...(body!==undefined?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{}),...headers},body:body!==undefined?JSON.stringify(body):undefined});
 const data=await response.json() as T&{error?:{message:string}};if(!response.ok)throw new Error(data.error?.message??String(response.status));return data;
}
function run(id:string,fn:()=>Promise<unknown>){el(id).addEventListener('click',async()=>{try{await fn();}catch(e){log('Error: '+(e instanceof Error?e.message:String(e)));}});}
function requireActors(){if(!actors)throw new Error('Create demo actors first');return actors;}
function requireOrder(){const a=requireActors();if(!order)throw new Error('Place order first');return {a,o:order};}
function display(o:ClientOrder|TrackEvent){
 order={...order,...o} as DemoOrder;
 el('status').textContent=order.status;el('orderId').textContent=order.id;
 if('eta_seconds' in o)el('eta').textContent=o.eta_seconds===null?'ETA unavailable':Math.ceil(o.eta_seconds/60)+' min';
 if(order.status==='DELIVERED'||order.status==='CANCELLED'){
  el('position').textContent='Live tracking ended';el('pin').style.display='none';el('eta').textContent='Tracking ended';return;
 }
 if('rider_location' in o&&o.rider_location){el('pin').style.display='block';el('position').textContent=o.rider_location.lat.toFixed(5)+', '+o.rider_location.lng.toFixed(5);el('pin').style.left=(48+(o.rider_location.lng-78.1828)*2000)+'%';}
}
run('seed',async()=>{stream?.abort();actors=await api<Actors>('/api/eval/actors','POST',{riders:2,restaurants:1,customers:1,near:location,rider_capacity:2});order=undefined;rider=undefined;el('actors').textContent='2 riders · 1 restaurant · 1 customer';log('Actors created');});
run('place',async()=>{
 const a=requireActors(),customer=a.customers[0],restaurant=a.restaurants[0];
 const menu=await api<{menu:MenuItem[]}>('/api/restaurants/'+restaurant.id+'/menu','GET',undefined,customer.token);
 const meal=menu.menu.find(i=>i.sku==='meal');if(!meal)throw Error('Menu empty');
 display(await api<ClientOrder>('/api/orders','POST',{restaurant_id:restaurant.id,items:[{menu_item_id:meal.id,quantity:1}],delivery:{lat:26.225,lng:78.19}},customer.token,{'Idempotency-Key':crypto.randomUUID()}));
 log('Server priced order: INR '+order?.total+'. Sign payment using scripts/pay.ts compiled CLI.');
});
async function status(s:string,token:string){const {o}=requireOrder();display(await api<ClientOrder>('/api/orders/'+o.id+'/status','POST',{status:s},token));log(s);}
run('accept',()=>status('ACCEPTED',requireActors().restaurants[0].token));
run('ready',()=>status('READY',requireActors().restaurants[0].token));
run('offer',async()=>{const {a,o}=requireOrder();for(const r of a.riders){const data=await api<{offers:ClientOffer[]}>('/api/riders/'+r.id+'/offers','GET',undefined,r.token);const f=data.offers.find(x=>x.order_id===o.id);if(f){rider=r;display(await api<ClientOrder>('/api/riders/'+r.id+'/offers/'+f.offer_id+'/accept','POST',{},r.token));log('Rider assigned');return;}}log('No pending offer yet; try again shortly.');});
run('pickup',()=>{if(!rider)throw new Error('Assign a rider first');return status('PICKED_UP',rider.token);});
run('deliver',()=>{if(!rider)throw new Error('Assign a rider first');return status('DELIVERED',rider.token);});
run('ping',async()=>{const a=requireActors();location={lat:location.lat+0.0002,lng:location.lng+0.0002};for(const r of a.riders)await api('/api/riders/'+r.id+'/location','POST',location,r.token);log('Location published');});
run('track',async()=>{
 const {a,o}=requireOrder();stream?.abort();stream=new AbortController();
 const current=stream;
 while(!current.signal.aborted&&order?.id===o.id&&!['DELIVERED','CANCELLED'].includes(order.status)){
 try{
 const response=await fetch('/api/orders/'+o.id+'/track',{headers:{Authorization:'Bearer '+a.customers[0].token},signal:current.signal});
 if(response.status===401||response.status===403){log('Tracking authorization expired');return;}
 if(!response.ok||!response.body)throw new Error('Tracking failed');log('SSE connected');
 const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
 try{while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let i;while((i=buffer.indexOf('\n\n'))!==-1){const event=buffer.slice(0,i);buffer=buffer.slice(i+2);const data=event.split('\n').find(x=>x.startsWith('data: '));if(!current.signal.aborted&&order?.id===o.id&&data&&event.includes('event: tracking\n'))display(JSON.parse(data.slice(6)) as TrackEvent);}}}
 catch(e){if(!(e instanceof Error)||e.name!=='AbortError')throw e;}
 }catch{if(!current.signal.aborted)log('Tracking interrupted. Reconnecting…');}
 await new Promise(resolve=>setTimeout(resolve,1500+Math.random()*1000));
 }
});
run('ask',async()=>{const {a,o}=requireOrder();const data=await api<SupportResponse>('/api/support/ask','POST',{order_id:o.id,question:(el('question') as HTMLInputElement).value},a.customers[0].token);el('answer').textContent=data.answer;log(data.delay_reason);});
