import { env } from '../../config/env.js';
import { publicOrder } from '../orders/order.service.js';
import { distanceKm } from '../riders/route.algorithm.js';
import { terminal,type OrderRow,type Location,type TrackingPayload } from '../../types.js';
export function etaSeconds(o:OrderRow,location:Location|null){
 if(terminal(o.status))return 0;
 if(!location||Date.now()-location.timestamp>=env.RIDER_OFFLINE_SECONDS*1000)return null;
 const drop={lat:o.drop_lat,lng:o.drop_lng},pickup={lat:o.pickup_lat,lng:o.pickup_lng};
 const km=o.status==='PICKED_UP'?distanceKm(location,drop):distanceKm(location,pickup)+distanceKm(pickup,drop);
 return Math.round(km*1.25/22*3600+(o.status==='PICKED_UP'?0:120));
}
export function trackingPayload(o:OrderRow,position:Location|null):TrackingPayload{
 const location=terminal(o.status)?null:position;
 const {items:_,...summary}=publicOrder(o);
 return {...summary,rider_location:location?{lat:location.lat,lng:location.lng,timestamp:location.timestamp}:null,
  rider_online:!!location&&Date.now()-location.timestamp<env.RIDER_OFFLINE_SECONDS*1000,
  eta_seconds:etaSeconds(o,location),eta_method:'distance_estimate',timestamp:Date.now()};
}
