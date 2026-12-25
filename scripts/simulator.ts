import {randomUUID} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import {base,seed,place,status,ping,offers,accept,pay,sleep,type ClientRider,type ClientOrder,type ClientActor} from './client.js';
import {assignmentMs,claimOffer,percentiles} from './simulation-metrics.js';

function setting(key:string,fallback:number,max:number){
 const value=Number(process.env[key]??fallback);
 if(!Number.isInteger(value)||value<1||value>max)throw Error('Invalid '+key);
 return value;
}
const riders=setting('SIM_RIDERS',100,500),orders=setting('SIM_ORDERS',200,10000),seconds=setting('SIM_SECONDS',120,3600);
const realistic=process.env.SIM_REALISTIC==='1';
const near={lat:Number(process.env.SIM_LAT??26.2183),lng:Number(process.env.SIM_LNG??78.1828)};
const owned=new Set<string>(),seen=new Set<string>(),assigned=new Set<string>();
const latencies:number[]=[],gps:number[]=[],errors:string[]=[];
const load=new Map<string,number>(),deliveries=new Set<Promise<void>>(),streams:Promise<void>[]=[];
const background=new AbortController(),tracking=new AbortController();
let paid=0,ready=0,picked=0,delivered=0,attempted=0,pingFailures=0,tracked=0,lastDelivery=0;
const snapshot=()=>({attempted,created:owned.size,paid,ready,assigned:assigned.size,picked,delivered});
const stopped=()=>background.signal.aborted;
const wait=(ms:number)=>pause(Math.max(0,ms),undefined,{signal:background.signal}).catch(()=>{});
function fail(label:string){
 errors.push(label);
 if(errors.length>=5)background.abort();
}
async function parallel<T>(items:T[],limit:number,fn:(item:T)=>Promise<void>){
 let i=0;
 await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
  while(i<items.length&&!stopped()){
   const item=items[i++]!;
   try{await fn(item);}catch{fail('Request failed in '+fn.name);}
  }
 }));
}
async function healthy(){
 try{
  const response=await fetch(base+'/ready?workers=1',{signal:AbortSignal.timeout(4000)});
  await response.body?.cancel();
  return response.ok;
 }catch{return false;}
}
async function monitor(){
 let misses=0;
 while(!stopped()){
  misses=await healthy()?0:misses+1;
  if(misses>=2){fail('Readiness failed twice');background.abort();return;}
  await wait(3000);
 }
}
async function track(customer:ClientActor,id:string){
 const response=await fetch(base+'/api/orders/'+id+'/track',{
  headers:{Authorization:'Bearer '+customer.token},
  signal:AbortSignal.any([tracking.signal,AbortSignal.timeout(realistic?240000:90000)])
 });
 if(!response.ok||!response.body||!response.headers.get('content-type')?.includes('text/event-stream'))throw Error();
 const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
 let buffer='',location=false;
 try{
  while(true){
   const {done,value}=await reader.read();
   if(done)throw Error();
   const lines=(buffer+value).split('\n');buffer=lines.pop()!;
   for(const line of lines)if(line.startsWith('data:')){
    const event=JSON.parse(line.slice(5));
    if(event.id!==id)throw Error();
    if(event.rider_location)location=true;
    if(event.status==='DELIVERED'){
     if(!location||event.rider_location!==null)throw Error();
     tracked++;return;
    }
   }
  }
 }finally{await reader.cancel().catch(()=>{});}
}
if(!await healthy())throw Error('Target is not ready');
const actors=await seed(riders,5,Math.min(100,orders),2,near);
const started=Date.now(),end=started+seconds*1000;
const positions=actors.riders.map(()=>({lat:near.lat+(Math.random()-.5)*.025,lng:near.lng+(Math.random()-.5)*.025}));
async function move(r:ClientRider){
 const i=actors.riders.indexOf(r);
 const {lat,lng}=positions[i];
 const before=Date.now();
 try{await ping(r,{lat:lat+.0005*Math.sin(i+before/5000),lng});gps.push(Date.now()-before);}
 catch{pingFailures++;fail('GPS failure');}
}
async function pings(){
 let next=started;
 while(!stopped()){
  await parallel(actors.riders,20,move);
  next+=5000;
  if(next<Date.now()){fail('GPS schedule overrun');next=Date.now()+5000;}
  await wait(next-Date.now());
 }
}
function finish(order:ClientOrder,r:ClientRider){
 const task=(async()=>{
  await sleep(realistic?5000+Math.random()*15000:700+Math.random()*500);
  await status(order,r,'PICKED_UP');picked++;
  await sleep(realistic?10000+Math.random()*30000:700+Math.random()*800);
  await status(order,r,'DELIVERED');delivered++;lastDelivery=Date.now();
 })().catch(()=>fail('Delivery failed')).finally(()=>{load.set(r.id,(load.get(r.id)??1)-1);deliveries.delete(task);});
 deliveries.add(task);
}
const peak=new Map<string,number>();
async function poll(r:ClientRider){
 for(const f of (await offers(r)).offers){
  if(!claimOffer(owned,seen,f))continue;
  const o=await accept(r,f);
  if(o.id!==f.order_id||o.rider_id!==r.id||assigned.has(o.id)){fail('Invalid or duplicate assignment');continue;}
  assigned.add(o.id);
  const n=(load.get(r.id)??0)+1;load.set(r.id,n);
  peak.set(r.id,Math.max(n,peak.get(r.id)??0));
  finish(o,r);
  latencies.push(assignmentMs(o));
 }
}
async function polling(){
 while(!stopped()){await parallel(actors.riders,20,poll);await wait(350);}
}
async function submit(i:number){
 await wait(started+i*seconds*1000/orders-Date.now());
 if(stopped())return;
 const customer=actors.customers[i%actors.customers.length],restaurant=actors.restaurants[i%actors.restaurants.length];
 attempted++;
 const o=await place(customer,restaurant,randomUUID(),realistic?{lat:near.lat+.035*(Math.random()-.5),lng:near.lng+.035*(Math.random()-.5)}:near);
 if(owned.has(o.id)){fail('Duplicate order');return;}
 owned.add(o.id);
 await pay(o);paid++;
 await status(o,restaurant,'ACCEPTED');
 if(i%Math.ceil(orders/10)===0)streams.push(track(customer,o.id).catch(()=>fail('SSE failed')));
 await status(o,restaurant,'READY');ready++;
}
const jobs=[monitor(),pings(),polling()];
const windowResult=wait(end-Date.now()).then(()=>stopped()?null:snapshot());
await parallel(Array.from({length:orders},(_,i)=>i),20,submit);
const window=await windowResult;
const deadline=end+(realistic?240000:90000);
while(!stopped()&&delivered<owned.size&&Date.now()<deadline)await wait(100);
const aborted=stopped();
background.abort();
await Promise.all(jobs);
await Promise.all(deliveries);
const cleanup=setTimeout(()=>tracking.abort(),5000);
await Promise.all(streams);clearTimeout(cleanup);
const duration=Date.now()-started;
console.log(JSON.stringify({started_at:new Date(started),window_seconds:seconds,window,aborted,
 orders_requested:orders,orders_created:owned.size,assigned:assigned.size,delivered,riders,final:snapshot(),
 drain_ms:lastDelivery?Math.max(0,lastDelivery-end):null,remaining:owned.size-delivered,
 max_observed_rider_load:Math.max(0,...peak.values()),assignment_ms:percentiles(latencies),gps_ms:percentiles(gps),
 gps_updates:gps.length,streams:streams.length,tracked,ping_failures:pingFailures,errors:errors.length,
 error_examples:errors.slice(0,10),duration_seconds:duration/1000},null,2));
if(errors.length||aborted||delivered!==orders||latencies.length!==orders||window?.attempted!==orders)process.exitCode=1;
