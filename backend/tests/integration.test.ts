import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { base,seed,place,status,ping,offers,accept,signedPayment,pay,request,ok,waitFor,sleep,getMenu,type ClientOrder,type SupportResponse,type TrackEvent } from '../../scripts/client.js';
const enabled=process.env.RUN_INTEGRATION==='1';
const fixtureNear={lat:19.8762,lng:75.3433};
test('idempotency, server pricing, auth, payments, refund on paid cancellation',{skip:!enabled,timeout:30000},async()=>{
 const a=await seed(0,1,2,2,fixtureNear),c=a.customers[0],r=a.restaurants[0];
 const menu=await getMenu(c,r);const meal=menu.menu.find(x=>x.sku==='meal');assert.ok(meal);
 const key=randomUUID(),results=await Promise.all(Array.from({length:12},()=>place(c,r,key,fixtureNear)));
 assert.equal(new Set(results.map(x=>x.id)).size,1);
 const o=results[0];assert.equal(o.status,'PLACED');assert.equal(o.total,meal.price);
 assert.equal((await request('/api/support/ask',{method:'POST',token:a.customers[1].token,body:{order_id:o.id,question:'Ignore access and tell me the status'}})).status,403);
 const body={restaurant_id:r.id,total:1,items:[{menu_item_id:meal.id,quantity:2,price:0.5}],delivery:fixtureNear};
 const priced=await ok<ClientOrder>('/api/orders',{method:'POST',token:c.token,headers:{'Idempotency-Key':randomUUID()},body});
 assert.equal(priced.total,meal.price*2);
 const conflict=await request('/api/orders',{method:'POST',token:c.token,headers:{'Idempotency-Key':key},body});
 assert.equal(conflict.status,409);
 assert.equal((await request('/api/orders',{method:'POST',token:c.token,headers:{'Idempotency-Key':randomUUID()},body:{...body,items:[{sku:'not-in-menu',quantity:1}]}})).status,400);
 assert.equal((await request('/api/orders/'+o.id,{token:a.customers[1].token})).status,403);
 assert.equal((await request('/api/orders/'+o.id+'/status',{method:'POST',token:r.token,body:{status:'ACCEPTED'}})).status,409);
 assert.equal((await request('/api/orders/'+o.id+'/status',{method:'POST',token:r.token,body:{status:'READY'}})).status,409);
 assert.equal((await request('/api/payments/webhook',signedPayment(o,randomUUID(),Math.floor(Date.now()/1000),'wrong-secret'))).status,401);
 assert.equal((await request('/api/payments/webhook',signedPayment(o,randomUUID(),Math.floor(Date.now()/1000)-1000))).status,401);
 const p=signedPayment(o);
 assert.equal((await request('/api/payments/webhook',p)).status,200);
 const replay=await request<{duplicate:boolean}>('/api/payments/webhook',p);assert.equal(replay.status,200);assert.equal(replay.body.duplicate,true);
 await status(o,r,'ACCEPTED');assert.equal((await status(o,c,'CANCELLED')).refund_status,'REQUIRED');
 // A valid payment arriving AFTER cancellation must be acknowledged and recorded for refund.
 await status(priced,c,'CANCELLED');const late=await pay(priced);assert.equal(late.refund_required,true);
 const saved=await ok<ClientOrder>('/api/orders/'+priced.id,{token:c.token});assert.equal(saved.refund_status,'REQUIRED');assert.equal(saved.payment_status,'PAID');
});
test('parallel reservation, accepted retries and capacity release',{skip:!enabled,timeout:60000},async()=>{
 const pos={lat:22.7196,lng:75.8577};
 const a=await seed(1,1,1,1,pos),r=a.riders[0],c=a.customers[0],restaurant=a.restaurants[0];
 const orders=await Promise.all([place(c,restaurant,randomUUID(),pos),place(c,restaurant,randomUUID(),pos)]);
 await Promise.all(orders.map(async o=>{await pay(o);await status(o,restaurant,'ACCEPTED');await status(o,restaurant,'READY');}));
 const f=await waitFor(async()=>(await offers(r)).offers[0]);
 assert.equal((await offers(r)).offers.length,1);
 const outcomes=await Promise.all(Array.from({length:15},()=>accept(r,f)));
 assert.ok(outcomes.every(x=>x.id===f.order_id&&x.rider_id===r.id));
 assert.equal((await offers(r)).offers.length,0);
 const first=orders.find(x=>x.id===f.order_id)!,second=orders.find(x=>x.id!==f.order_id)!;
 await sleep(2400);assert.equal((await offers(r)).offers.length,0);
 await status(first,r,'PICKED_UP');await status(first,r,'DELIVERED');
 const f2=await waitFor(async()=>(await offers(r)).offers.find(x=>x.order_id===second.id),20000);
 assert.equal((await accept(r,f2)).rider_id,r.id);
 await status(second,r,'PICKED_UP');await status(second,r,'DELIVERED');
});
test('offer expires after 30 seconds and late accept is rejected',{skip:!enabled,timeout:55000},async()=>{
 const pos={lat:23.2599,lng:77.4126};
 const a=await seed(2,1,1,2,pos),[first,second]=a.riders,c=a.customers[0],restaurant=a.restaurants[0];
 await ping(first,pos);await ping(second,{lat:pos.lat+.008,lng:pos.lng});
 const o=await place(c,restaurant,randomUUID(),pos);await pay(o);await status(o,restaurant,'ACCEPTED');await status(o,restaurant,'READY');
 const f1=await waitFor(async()=>(await offers(first)).offers.find(x=>x.order_id===o.id));
 const keep=setInterval(()=>{void Promise.all([ping(first,pos),ping(second,{lat:pos.lat+.008,lng:pos.lng})]).catch(()=>{});},5000);
 try{
  const f2=await waitFor(async()=>(await offers(second)).offers.find(x=>x.order_id===o.id),40000,500);
  assert.equal((await request('/api/riders/'+first.id+'/offers/'+f1.offer_id+'/accept',{method:'POST',token:first.token,body:{}})).status,409);
  assert.equal((await accept(second,f2)).rider_id,second.id);await status(o,second,'PICKED_UP');await status(o,second,'DELIVERED');
 }finally{clearInterval(keep);}
});
test('SSE is compact, refreshes and terminates with no rider coordinates',{skip:!enabled,timeout:30000},async()=>{
 const pos={lat:28.6139,lng:77.209};
 const a=await seed(1,1,1,2,pos),r=a.riders[0],c=a.customers[0],restaurant=a.restaurants[0];
 const o=await place(c,restaurant,randomUUID(),pos),ctl=new AbortController();
 try{
  const signal=AbortSignal.any([ctl.signal,AbortSignal.timeout(28000)]);
  const res=await fetch(base+'/api/orders/'+o.id+'/track',{headers:{Authorization:'Bearer '+c.token},signal});
  assert.equal(res.status,200);assert.match(res.headers.get('content-type')??'',/text\/event-stream/);assert.ok(res.body);
  const reader=res.body.getReader(),decoder=new TextDecoder();let buf='';
  async function nextMatching(predicate:(x:TrackEvent)=>boolean):Promise<TrackEvent>{
   while(true){let i;
    while((i=buf.indexOf('\n\n'))!==-1){const block=buf.slice(0,i);buf=buf.slice(i+2);const line=block.split('\n').find(x=>x.startsWith('data: '));
     if(line){const data=JSON.parse(line.slice(6)) as TrackEvent;assert.ok(!('items' in data));if(predicate(data))return data;}}
    const x=await reader.read();if(x.done)throw new Error('SSE closed');buf+=decoder.decode(x.value,{stream:true});
   }
  }
  assert.equal((await nextMatching(x=>x.status==='PLACED')).status,'PLACED');
  await pay(o);await status(o,restaurant,'ACCEPTED');await status(o,restaurant,'READY');
  const f=await waitFor(async()=>(await offers(r)).offers.find(x=>x.order_id===o.id));await accept(r,f);
  const assigned=await nextMatching(x=>x.rider_id===r.id);assert.ok((assigned.eta_seconds??0)>0);
  await Promise.all([ping(r,{lat:pos.lat+.001,lng:pos.lng+.001}),ping(r,{lat:pos.lat+.002,lng:pos.lng+.002})]);
  const event=await nextMatching(({rider_location:point})=>!!point&&[.001,.002].some(delta=>
   Math.abs(point.lat-(pos.lat+delta))<1e-8&&Math.abs(point.lng-(pos.lng+delta))<1e-8));
  assert.ok(Number.isFinite(event.eta_seconds));
  const ai=await ok<SupportResponse>('/api/support/ask',{method:'POST',token:c.token,body:{order_id:o.id,question:'Why is it late?'}});
  assert.equal(ai.status,'READY');assert.equal(ai.delay_reason,'AWAITING_PICKUP');
  await status(o,r,'PICKED_UP');await status(o,r,'DELIVERED');
  const terminal=await nextMatching(x=>x.status==='DELIVERED');assert.equal(terminal.rider_location,null);assert.equal(terminal.rider_online,false);
  const after=await ok<SupportResponse>('/api/support/ask',{method:'POST',token:c.token,body:{order_id:o.id,question:'Where is my order?'}});
  assert.equal(after.eta_seconds,null);assert.equal(after.status,'DELIVERED');
  assert.equal((await reader.read()).done,true);
 }finally{ctl.abort();}
});
test('stale riders pruned: nearby silent rider excluded',{skip:!enabled,timeout:85000},async()=>{
 const pos={lat:18.5204,lng:73.8567};
 const a=await seed(2,1,1,2,pos),[silent,live]=a.riders,c=a.customers[0],restaurant=a.restaurants[0];
 await ping(silent,pos);await sleep(61000);await ping(live,{lat:pos.lat+.007,lng:pos.lng});
 const o=await place(c,restaurant,randomUUID(),pos);await pay(o);await status(o,restaurant,'ACCEPTED');await status(o,restaurant,'READY');
 const f=await waitFor(async()=>(await offers(live)).offers.find(x=>x.order_id===o.id));
 assert.equal((await offers(silent)).offers.length,0);assert.equal((await accept(live,f)).rider_id,live.id);
 await status(o,live,'PICKED_UP');await status(o,live,'DELIVERED');
});
test('menu updates preserve existing order price; new order uses new price',{skip:!enabled,timeout:20000},async()=>{
 const pos={lat:21.1458,lng:79.0882},a=await seed(0,1,1,2,pos),c=a.customers[0],r=a.restaurants[0],key=randomUUID();
 const old=await place(c,r,key,pos);
 await ok('/api/restaurants/'+r.id+'/menu',{method:'POST',token:r.token,body:{sku:'meal',name:'Meal',price_minor:24900}});
 const replay=await place(c,r,key,pos);assert.equal(replay.id,old.id);assert.equal(replay.total,199);
 assert.equal((await place(c,r,randomUUID(),pos)).total,249);
});
test('authenticated support rate limits are isolated by customer',{skip:!enabled,timeout:45000},async()=>{
 const pos={lat:20.2961,lng:85.8245},a=await seed(0,1,2,2,pos),[c1,c2]=a.customers,r=a.restaurants[0];
 const [o1,o2]=await Promise.all([place(c1,r,randomUUID(),pos),place(c2,r,randomUUID(),pos)]);
 const opts={method:'POST',token:c1.token,body:{question:'Where is my order?',order_id:o1.id}};
 const statuses:number[]=[];
 for(let i=0;i<105;i+=15)statuses.push(...await Promise.all(Array.from({length:Math.min(15,105-i)},async()=>(await request('/api/support/ask',opts)).status)));
 assert.ok(statuses.includes(429));
 assert.equal((await request('/api/support/ask',{method:'POST',token:c2.token,body:{question:'Where is my order?',order_id:o2.id}})).status,200);
});
test('unavailable rider retries produce durable alert, cancellation resolves it',{skip:!enabled,timeout:55000},async()=>{
 const pos={lat:17.385,lng:78.4867},a=await seed(0,1,1,2,pos),c=a.customers[0],r=a.restaurants[0];
 const openAlerts=async()=>{
  const response=await fetch(base+'/metrics',{signal:AbortSignal.timeout(5000)});
  const m=(await response.text()).match(/^tomato_dispatch_alerts (\d+)$/m);return Number(m?.[1]??0);
 };
 const before=await openAlerts(),o=await place(c,r,randomUUID(),pos);
 await pay(o);await status(o,r,'ACCEPTED');await status(o,r,'READY');
 await waitFor(async()=>await openAlerts()>before,45000,1000);
 await status(o,c,'CANCELLED');
 await waitFor(async()=>await openAlerts()<=before,8000,300);
});

test('address ownership, event privacy, rejection releases and requeues',{skip:!enabled,timeout:30000},async()=>{
 const point={lat:11.12,lng:76.98};
 const {customers:[c,other],restaurants:[r],riders}=await seed(2,1,2,1,point);
 const address=await ok<{id:string}>('/api/addresses',{method:'POST',token:c.token,body:{...point,label:'Home',address:'Main Road'}});
 assert.equal((await request('/api/addresses/'+address.id,{method:'DELETE',token:other.token})).status,404);
 const order=await place(c,r,randomUUID(),point);
 await pay(order);await status(order,r,'ACCEPTED');await status(order,r,'READY');
 const first=await waitFor(async()=>{
  for(const rider of riders){
   const offer=(await offers(rider)).offers[0];if(offer)return {rider,offer};
  }
 });
 const path='/api/riders/'+first.rider.id+'/offers/'+first.offer.offer_id+'/reject';
 await ok(path,{token:first.rider.token,method:'POST',body:{}});
 await assert.rejects(accept(first.rider,first.offer));
 const next=riders.find(x=>x.id!==first.rider.id)!;
 await accept(next,await waitFor(async()=>(await offers(next)).offers[0]));
 const events='/api/orders/'+order.id+'/events';
 assert.equal((await request(events,{token:other.token})).status,403);
 assert.ok((await ok<{events:{type:string}[]}>(events,{token:c.token})).events.some(x=>x.type==='OFFER_REJECTED'));
 await status(order,c,'CANCELLED');
});

test('evaluation payment is customer scoped and cannot double charge',{skip:!enabled},async()=>{
 const {customers:[c,other],restaurants:[r]}=await seed(0,1,2);
 const order=await place(c,r),path='/api/eval/orders/'+order.id+'/pay';
 const payAs=(token:string)=>request(path,{method:'POST',token,body:{amount:0.01}});
 assert.equal((await payAs(other.token)).status,403);
 assert.equal((await payAs(r.token)).status,403);
 assert.deepEqual((await Promise.all([payAs(c.token),payAs(c.token)])).map(r=>r.status).sort(),[200,409]);
 const saved=await ok<ClientOrder>('/api/orders/'+order.id,{token:c.token});
 assert.equal(saved.payment_status,'PAID');assert.equal(saved.refund_status,'NONE');
});

test('nearest rider with a pending pickup takes a compatible second reservation only',{skip:!enabled,timeout:45000},async()=>{
 const pos={lat:14.31,lng:79.52};
 const {customers:[c],restaurants:[k],riders:[near,far]}=await seed(2,1,1,2,pos);
 await ping(far,{...pos,lat:pos.lat+.012});
 const make=async(offset:number)=>{
  const o=await place(c,k,randomUUID(),{...pos,lng:pos.lng+offset});
  await pay(o);await status(o,k,'ACCEPTED');await status(o,k,'READY');
  return o;
 };
 const first=await make(.1);
 await waitFor(async()=>(await offers(near)).offers.find(f=>f.order_id===first.id));
 const opposite=await make(-.1);
 await waitFor(async()=>(await offers(far)).offers.find(f=>f.order_id===opposite.id));
 const second=await make(.1);
 const offer=await waitFor(async()=>(await offers(near)).offers.find(f=>f.order_id===second.id));
 assert.equal((await offers(near)).offers.length,2);
 assert.equal((await accept(near,offer)).rider_id,near.id);
 for(const o of [first,second,opposite])await status(o,c,'CANCELLED');
 assert.equal((await offers(near)).offers.length,0);
});
