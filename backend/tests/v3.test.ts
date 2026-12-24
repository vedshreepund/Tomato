import test from 'node:test';
import assert from 'node:assert/strict';
import {batchFits,type RouteOrder} from '../src/modules/riders/route.algorithm.js';
import {classifyDelay} from '../../ai/support.js';
import {seed,request,pay,place,status,offers,accept,waitFor,ping,sleep} from '../../scripts/client.js';
const first:RouteOrder={id:'a',status:'READY',pickup_lat:0,pickup_lng:0,drop_lat:0,drop_lng:.02};
const origin={lat:0,lng:0};
test('shared route meets detour budget',()=>assert.ok(batchFits(origin,first,{...first,id:'b',drop_lng:.021})));
test('opposite directions break the detour budget',()=>assert.equal(batchFits(origin,{...first,drop_lng:.1},{...first,id:'b',drop_lng:-.1}),false));
test('dispatch delay requires an alert',()=>{
 const facts={status:'READY',payment_status:'PAID',rider_id:null} as const;
 assert.equal(classifyDelay(facts,{rider_online:false}),'RIDER_ASSIGNMENT_PENDING');
 assert.equal(classifyDelay({...facts,alert:true},{rider_online:false}),'DISPATCH_RETRYING');
});
test('pickup age is evidence only for an online assigned rider',()=>{
 const facts={status:'READY',payment_status:'PAID',rider_id:'a',assigned_at:new Date(0)} as const;
 assert.equal(classifyDelay(facts,{rider_online:true}),'PICKUP_OVERDUE');
 assert.equal(classifyDelay(facts,{rider_online:false}),'RIDER_LOCATION_STALE');
});
const skip=process.env.RUN_INTEGRATION!=='1';
test('old GPS cannot overwrite a newer sample',{skip},async()=>{
 const r=(await seed(1,1,1,1,{lat:11,lng:77})).riders[0];
 const {timestamp:serverTime}=await ping(r,{lat:11,lng:77}) as {timestamp:number};
 const timestamp=serverTime+6000;
 const send=(ts:number)=>request('/api/riders/'+r.id+'/location',{method:'POST',token:r.token,body:{lat:11,lng:77,timestamp:ts}});
 assert.equal((await send(timestamp)).status,200);
 assert.equal((await send(timestamp-1)).status,409);
 assert.equal((await send(timestamp)).status,409);
 assert.equal((await send(serverTime+60000)).status,409);
 assert.equal((await send(timestamp+1)).status,200);
});
test('parallel payment retries apply once',{skip},async()=>{
 const a=await seed(0),o=await place(a.customers[0],a.restaurants[0]);
 const {signedPayment}=await import('../../scripts/client.js');
 const signed=signedPayment(o);
 const results=await Promise.all(Array.from({length:12},()=>request<{duplicate:boolean}>('/api/payments/webhook',signed)));
 assert.ok(results.every(x=>x.status===200));assert.equal(results.filter(x=>!x.body.duplicate).length,1);
});
test('offline rider replaced before pickup and stale acceptance fenced',{skip,timeout:165000},async()=>{
 const p={lat:13.1,lng:80.2},a=await seed(2,1,1,1,p),restaurant=a.restaurants[0];
 const o=await place(a.customers[0],restaurant,undefined,p);
 await pay(o);await status(o,restaurant,'ACCEPTED');await status(o,restaurant,'READY');
 const old=await waitFor(async()=>{
  for(const r of a.riders){const f=(await offers(r)).offers[0];if(f)return {r,f};}return null;
 });
 await accept(old.r,old.f);
 const other=a.riders.find(r=>r.id!==old.r.id)!;
 const f=await waitFor(async()=>{await ping(other,p);return (await offers(other)).offers[0];},145000,4000);
 await accept(other,f);
 await assert.rejects(accept(old.r,old.f));
 await status(o,other,'PICKED_UP');await status(o,other,'DELIVERED');
});
