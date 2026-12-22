import {env} from '../../config/env.js';
import {pool} from '../../db/index.js';
import {publicOrder} from '../orders/order.service.js';
import {distanceKm,planStops} from '../riders/route.algorithm.js';
import {terminal,type OrderRow,type Location,type TrackingPayload,type Point} from '../../types.js';
export function etaSeconds(o:OrderRow,location:Location|null,others:OrderRow[]=[]){
 if(terminal(o.status))return 0;
 const pickup={lat:o.pickup_lat,lng:o.pickup_lng};
 let point:Point=location??pickup;
 const age=(date:Date)=>Math.max(0,(Date.now()-date.getTime())/1000);
 let seconds=['PLACED','ACCEPTED'].includes(o.status)?Math.max(0,env.PREP_MINUTES*60-age(o.created_at)):0;
 const {stops}=planStops([o,...others],point);
 for(const stop of stops){
  const km=distanceKm(point,stop);
  seconds+=km*1.25/22*3600;
  if(stop.type==='PICKUP'){
   const row=stop.order_id===o.id?o:others.find(r=>r.id===stop.order_id);
   seconds+=km<.1&&row?.assigned_at?Math.max(30,120-age(row.assigned_at)):120;
  }else if(stop.order_id===o.id)break;
  point=stop;
 }
 return Math.max(1,Math.round(seconds));
}
export async function routePayload(o:OrderRow,position:Location|null){
 const others=o.assigned_rider_id&&!terminal(o.status)?(await pool.query<OrderRow>(
  "SELECT * FROM orders WHERE assigned_rider_id=$1 AND id<>$2 AND status IN ('READY','PICKED_UP') ORDER BY assigned_at",
  [o.assigned_rider_id,o.id])).rows:[];
 return trackingPayload(o,position,others);
}
export function trackingPayload(o:OrderRow,position:Location|null,others:OrderRow[]=[]):TrackingPayload{
 const location=terminal(o.status)?null:position;
 const {items:_,...summary}=publicOrder(o);
 return {...summary,version:o.version??1,rider_location:location?{lat:location.lat,lng:location.lng,timestamp:location.timestamp}:null,
  rider_online:!!location&&Date.now()-location.timestamp<env.RIDER_OFFLINE_SECONDS*1000,
  eta_seconds:etaSeconds(o,location,others),eta_method:'distance_estimate',timestamp:Date.now()};
}
