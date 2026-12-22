import type {Point,OrderRow} from '../../types.js';
const rad=(x:number)=>x*Math.PI/180;
export function distanceKm(a:Point,b:Point){
 const h=Math.sin(rad(b.lat-a.lat)/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(rad(b.lng-a.lng)/2)**2;
 return 6371*2*Math.asin(Math.sqrt(Math.min(1,h)));
}
export type RouteOrder=Pick<OrderRow,'id'|'status'|'pickup_lat'|'pickup_lng'|'drop_lat'|'drop_lng'>;
interface Stop extends Point{order_id:string;type:'PICKUP'|'DROPOFF'}
export function planStops(orders:RouteOrder[],origin:Point){
 const available:Stop[]=orders.flatMap(o=>{
  const pickup:Stop={order_id:o.id,type:'PICKUP',lat:o.pickup_lat,lng:o.pickup_lng};
  const drop:Stop={order_id:o.id,type:'DROPOFF',lat:o.drop_lat,lng:o.drop_lng};
  return o.status==='PICKED_UP'?[drop]:[pickup,drop];
 });
 const done=new Set(orders.filter(o=>o.status==='PICKED_UP').map(o=>o.id));
 let best:{distance:number;stops:Stop[]}={distance:Infinity,stops:[]};
 const feasible=(s:Stop,picked:Set<string>)=>s.type==='PICKUP'||picked.has(s.order_id);
 function search(position:Point,left:Stop[],picked:Set<string>,path:Stop[],dist:number){
  if(dist>=best.distance)return;
  if(!left.length){best={distance:dist,stops:path};return;}
  const options=left.filter(s=>feasible(s,picked)).sort((a,b)=>distanceKm(position,a)-distanceKm(position,b));
  for(const s of orders.length>2?options.slice(0,1):options){
   const next=new Set(picked);if(s.type==='PICKUP')next.add(s.order_id);
   search(s,left.filter(x=>x!==s),next,[...path,s],dist+distanceKm(position,s));
  }
 }
 search(origin,available,done,[],0);
 return {stops:best.stops,total_distance_km:Math.round(best.distance*1000)/1000,method:orders.length<=2?'optimal_straight_line':'greedy_straight_line'};
}

// Evaluate both customer paths. Each additional pickup consumes two minutes.
export function batchFits(origin:Point,first:RouteOrder,second:RouteOrder,maxExtraSeconds=600){
 const combined=planStops([first,second],origin);
 function arrival(stops:typeof combined.stops,id:string){
  let point=origin,seconds=0;
  for(const stop of stops){
   seconds+=distanceKm(point,stop)*1.25*3600/22;
   if(stop.type==='PICKUP')seconds+=120;
   else if(stop.order_id===id)return seconds;
   point=stop;
  }
  return Infinity;
 }
 return [first,second].every(o=>arrival(combined.stops,o.id)<=arrival(planStops([o],origin).stops,o.id)+maxExtraSeconds);
}
