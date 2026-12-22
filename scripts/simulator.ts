import { randomUUID } from 'node:crypto';
import { seed,place,status,ping,offers,accept,pay,sleep,type ClientRider,type ClientOrder } from './client.js';
const riderCount=Number(process.env.SIM_RIDERS??100),orderCount=Number(process.env.SIM_ORDERS??200),runSeconds=Number(process.env.SIM_SECONDS??120);
const realistic=process.env.SIM_REALISTIC==='1';
const near={lat:26.2183,lng:78.1828};
const started=Date.now(),a=await seed(riderCount,5,20,2,near);
const errors:string[]=[],assigned=new Map<string,string>(),active=new Map<string,number>(),maxLoad=new Map<string,number>(),readyAt=new Map<string,number>(),latencies:number[]=[],seenOffer=new Set<string>(),created:string[]=[];
let stop=false,delivered=0,pingFailures=0;
const message=(e:unknown)=>e instanceof Error?e.message:String(e);
async function parallel<T>(items:T[],limit:number,fn:(item:T)=>Promise<void>){
 let i=0;await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(i<items.length){const item=items[i++]!;try{await fn(item);}catch(e){errors.push(message(e));}}}));
}
const locations=a.riders.map(()=>({lat:near.lat+(Math.random()-.5)*.025,lng:near.lng+(Math.random()-.5)*.025}));
async function pings(){
 while(!stop){
  await parallel(a.riders,30,async r=>{const i=a.riders.indexOf(r),p=locations[i]!;p.lat+=(Math.random()-.5)*.001;p.lng+=(Math.random()-.5)*.001;try{await ping(r,p);}catch{pingFailures++;}});
  await sleep(5000);
 }
}
const deliveries=new Set<Promise<void>>();
function finish(order:ClientOrder,r:ClientRider){
 const task=(async()=>{await sleep(realistic?5000+Math.random()*15000:700+Math.random()*500);await status(order,r,'PICKED_UP');await sleep(realistic?10000+Math.random()*30000:700+Math.random()*800);await status(order,r,'DELIVERED');delivered++;})()
  .catch(e=>{errors.push(message(e));}).finally(()=>{active.set(r.id,(active.get(r.id)??1)-1);deliveries.delete(task);});
 deliveries.add(task);
}
async function riders(){
 while(!stop){
  await parallel(a.riders,30,async r=>{
   const data=await offers(r);
   await Promise.all(data.offers.map(async f=>{
    if(seenOffer.has(f.offer_id))return;seenOffer.add(f.offer_id);
    const o=await accept(r,f);
    if(assigned.has(o.id)&&assigned.get(o.id)!==r.id)errors.push('DOUBLE ASSIGNED: '+o.id);
    assigned.set(o.id,r.id);
    const load=(active.get(r.id)??0)+1;active.set(r.id,load);maxLoad.set(r.id,Math.max(maxLoad.get(r.id)??0,load));
    // Database audit is authoritative; local observation can overlap HTTP completions.
    latencies.push(Date.now()-(readyAt.get(o.id)??Date.now()));
    finish(o,r);
   }));
  });
  await sleep(350);
 }
}
const pingTask=pings(),riderTask=riders(),orders=Array.from({length:orderCount},(_,i)=>i),interval=runSeconds*1000/orderCount;
await parallel(orders,20,async i=>{
 const wait=started+i*interval-Date.now();if(wait>0)await sleep(wait);
 const c=a.customers[i%a.customers.length]!,r=a.restaurants[i%a.restaurants.length]!;
 const o=await place(c,r,randomUUID(),realistic?{lat:near.lat+.035*(Math.random()-.5),lng:near.lng+.035*(Math.random()-.5)}:near);created.push(o.id);
 await pay(o);await status(o,r,'ACCEPTED');readyAt.set(o.id,Date.now());await status(o,r,'READY');
});
const deadline=Date.now()+(realistic?240000:90000);
while(delivered<created.length&&Date.now()<deadline)await sleep(500);
stop=true;await Promise.all([pingTask,riderTask,...deliveries]);
latencies.sort((a,b)=>a-b);
const pct=(p:number)=>latencies[Math.min(latencies.length-1,Math.floor(latencies.length*p))]??null;
console.log(JSON.stringify({orders_requested:orderCount,orders_created:created.length,assigned:assigned.size,delivered,riders:riderCount,max_observed_rider_load:Math.max(0,...maxLoad.values()),assignment_ms:{p50:pct(.5),p95:pct(.95),p99:pct(.99)},ping_failures:pingFailures,errors:errors.length,error_examples:errors.slice(0,10),duration_seconds:Math.round((Date.now()-started)/1000)},null,2));
if(errors.length||pingFailures||delivered!==orderCount)process.exitCode=1;
