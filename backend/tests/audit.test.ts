import test from 'node:test';
import assert from 'node:assert/strict';
import {assignmentMs,claimOffer,percentiles} from '../../scripts/simulation-metrics.js';
import {accept,base,offers,pay,ping,place,seed,status,waitFor,type TrackEvent} from '../../scripts/client.js';

test('simulator ignores unrelated offers and never invents missing latency',()=>{
 const owned=new Set(['mine']),seen=new Set<string>();
 const offer={order_id:'mine',offer_id:'offer'};
 assert.equal(claimOffer(owned,seen,{...offer,order_id:'other'}),false);
 assert.equal(claimOffer(owned,seen,offer),true);
 assert.equal(claimOffer(owned,seen,offer),false);
 assert.throws(()=>assignmentMs({}));
 assert.equal(assignmentMs({ready_at:'2026-12-21T10:00:00Z',assigned_at:'2026-12-21T10:00:02.523Z'}),2523);
 assert.deepEqual(percentiles([9,5,7,2]),{p50:5,p95:9,p99:9,max:9});
});

test('silent rider vanishes from SSE at freshness expiry without a new ping',{skip:process.env.RUN_INTEGRATION!=='1',timeout:85000},async()=>{
 const p={lat:9.15,lng:78.7};
 const {customers:[customer],riders:[rider],restaurants:[kitchen]}=await seed(1,1,1,1,p);
 const order=await place(customer,kitchen,undefined,p);
 await pay(order);
 await status(order,kitchen,'ACCEPTED');
 await status(order,kitchen,'READY');
 await accept(rider,await waitFor(async()=>(await offers(rider)).offers.find(x=>x.order_id===order.id)));
 await status(order,rider,'PICKED_UP');
 await ping(rider,p);
 const response=await fetch(base+'/api/orders/'+order.id+'/track',{
  headers:{Authorization:'Bearer '+customer.token},signal:AbortSignal.timeout(68000)
 });
 assert.equal(response.status,200);
 const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
 let last=0,buffer='';
 try{
  for(;;){
   const {done,value}=await reader.read();
   assert.equal(done,false);
   const lines=(buffer+value).split('\n');buffer=lines.pop()!;
   for(const line of lines)if(line.startsWith('data:')){
    const event=JSON.parse(line.slice(5)) as TrackEvent&{timestamp:number};
    if(event.rider_location){last=event.rider_location.timestamp;continue;}
    assert.ok(last);
    assert.equal(event.rider_online,false);
    assert.equal(event.rider_id,rider.id);
    const age=event.timestamp-last;
    assert.ok(age>=60000&&age<63000,'Unexpected stale snapshot age '+age);
    return;
   }
  }
 }finally{
  await reader.cancel();
  await ping(rider,p);
  await status(order,rider,'DELIVERED');
 }
});
