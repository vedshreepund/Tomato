import type pg from 'pg';
import { pool,tx,enqueue,recordEvent } from '../../db/index.js';
import { env } from '../../config/env.js';
import {batchFits} from '../riders/route.algorithm.js';
import { batchOrigins,nearestOnline,isOnline,type Candidate } from '../riders/location.service.js';
import { fail } from '../../middleware/http.js';
import { publicOrder } from '../orders/order.service.js';
import { retryDelay } from './retry.js';
import { log } from '../../observability/log.js';
import type { JobRow,OrderRow,RiderRow,OfferRow } from '../../types.js';
export function pressurePolicy(surge:boolean){
 return {radius:env.DISPATCH_RADIUS_KM*(surge?1.5:1),detour:surge?900:600};
}
export async function prepareCandidates(job:JobRow):Promise<Candidate[]>{
 if(job.kind!=='DISPATCH')return [];
 const {rows:[o]}=await pool.query<OrderRow>('SELECT id,drop_lat,drop_lng,pickup_lat,pickup_lng,status,assigned_rider_id FROM orders WHERE id=$1',[job.order_id]);
 if(!o||o.status!=='READY'||o.assigned_rider_id)return [];
 const pressure=await pool.query(`SELECT 1 FROM zone_pressure WHERE x=floor($1::float8*50) AND y=floor($2::float8*50)
  AND waiting >= $3 AND oldest<=now()-$4::int*interval '1 second'`,[o.pickup_lat,o.pickup_lng,env.SURGE_MIN_WAITING,env.SURGE_AGE_SECONDS]);
 const surge=!!pressure.rowCount,{radius,detour}=pressurePolicy(surge);
 const candidates=(await nearestOnline(o.pickup_lat,o.pickup_lng,radius,job.payload.search_limit??500)).map(c=>({...c,surge}));
 if(env.ROUTE_BATCHING==='false'||!candidates.length)return candidates;
 // Include pending pickups in the same route budget as accepted orders.
 const existing=await pool.query<OrderRow>(`SELECT id,status,assigned_rider_id,pickup_lat,pickup_lng,drop_lat,drop_lng FROM orders
 WHERE assigned_rider_id=ANY($1::uuid[]) AND status IN ('READY','PICKED_UP')
 UNION ALL
 SELECT o.id,o.status,f.rider_id,o.pickup_lat,o.pickup_lng,o.drop_lat,o.drop_lng
 FROM offers f JOIN orders o ON o.id=f.order_id
 WHERE f.rider_id=ANY($1::uuid[]) AND f.status='PENDING' AND o.status='READY'`,[candidates.map(c=>c.id)]);
 const busy=new Map<string,OrderRow|null>();
 for(const row of existing.rows){
  const id=row.assigned_rider_id!;
  busy.set(id,busy.has(id)?null:row);
 }
 const ids=[...busy.keys()].filter(id=>busy.get(id));
 const origins=await batchOrigins(ids);
 const compatible=new Map<string,OrderRow>();
 ids.forEach((id,i)=>{
  const origin=origins[i],first=busy.get(id)!;
  if(origin&&batchFits(origin,first,o,detour))compatible.set(id,first);
 });
 return candidates.filter(c=>!busy.has(c.id)||compatible.has(c.id)).map(c=>({
  ...c,batchOrder:compatible.get(c.id)?.id,batchStatus:compatible.get(c.id)?.status
 }));
}
async function dispatch(c:pg.PoolClient,o:OrderRow,candidates:Candidate[],job:JobRow){
 if(o.status!=='READY'||o.assigned_rider_id)return;
 if((await c.query("SELECT 1 FROM offers WHERE order_id=$1 AND status='PENDING'",[o.id])).rowCount)return;
 const {rows:recent}=await c.query<{rider_id:string}>("SELECT DISTINCT rider_id FROM offers WHERE order_id=$1 AND created_at>clock_timestamp()-interval '90 seconds'",[o.id]);
 const skip=new Set(recent.map(x=>x.rider_id));
 const eligible=candidates.filter(x=>!skip.has(x.id));
 const ids=eligible.map(x=>x.id);
 const {rows:[r]}=ids.length?await c.query<RiderRow>(`SELECT r.* FROM unnest($1::uuid[]) WITH ORDINALITY AS candidate(id,position)
  JOIN riders r ON r.id=candidate.id WHERE r.active_load+r.reserved_load<r.capacity
  AND (NOT $2::boolean OR
   (r.active_load+r.reserved_load=0 AND ($3::uuid[])[candidate.position::int] IS NULL)
   OR (r.active_load+r.reserved_load=1 AND EXISTS(
    SELECT 1 FROM orders existing WHERE existing.id=($3::uuid[])[candidate.position::int]
    AND existing.status=($4::text[])[candidate.position::int]
    AND ((r.active_load=1 AND existing.assigned_rider_id=r.id)
      OR (r.reserved_load=1 AND EXISTS(SELECT 1 FROM offers pending
        WHERE pending.order_id=existing.id AND pending.rider_id=r.id AND pending.status='PENDING'
        AND pending.expires_at>clock_timestamp()))))))
  ORDER BY candidate.position LIMIT 1 FOR UPDATE OF r SKIP LOCKED`,[ids,env.ROUTE_BATCHING==='true',
   eligible.map(x=>x.batchOrder??null),eligible.map(x=>x.batchStatus??null)]):{rows:[]};
 if(r){
  await c.query('UPDATE riders SET reserved_load=reserved_load+1 WHERE id=$1',[r.id]);
  const {rows:[offer]}=await c.query<OfferRow>(`INSERT INTO offers(order_id,rider_id,expires_at)
    VALUES($1,$2,clock_timestamp()+($3::integer*interval '1 second')) RETURNING *`,[o.id,r.id,env.OFFER_TIMEOUT_SECONDS]);
  await enqueue(c,'EXPIRE',o.id,{offer_id:offer!.id},env.OFFER_TIMEOUT_SECONDS);
  await recordEvent(c,o.id,'OFFER_CREATED',{surge:!!candidates[0]?.surge});
  return;
 }
 const count=(job.payload.retry_count??0)+1;
 const reason=candidates.length?'NO_ELIGIBLE_CAPACITY':'NO_ONLINE_RIDERS';
 const delay=retryDelay(count)*(.6+.4*Math.random());
 await c.query(`UPDATE jobs SET payload=$2,lease_until=NULL,lease_token=NULL,run_at=clock_timestamp()+$3::float8*interval '1 second' WHERE id=$1`,[job.id,{retry_count:count,search_limit:Math.min(5000,(job.payload.search_limit??500)*2)},delay]);

 if(count>=env.DISPATCH_ALERT_THRESHOLD){
  await c.query(`INSERT INTO dispatch_alerts(order_id,failure_count,reason) VALUES($1,$2,$3)
  ON CONFLICT(order_id) DO UPDATE SET failure_count=EXCLUDED.failure_count,reason=EXCLUDED.reason,last_seen_at=clock_timestamp(),resolved_at=NULL`,[o.id,count,reason]);
  if(count===env.DISPATCH_ALERT_THRESHOLD)log('warn','dispatch_alert',{order_id:o.id,retry_count:count,reason,next_retry_seconds:delay});
 }
}
async function expire(c:pg.PoolClient,o:OrderRow,offerId:string){
 const {rows:[f]}=await c.query<OfferRow>("SELECT *,expires_at<=clock_timestamp() AS expired FROM offers WHERE id=$1 AND order_id=$2 FOR UPDATE",[offerId,o.id]);
 if(!f||f.status!=='PENDING')return;
 if(!f.expired){await enqueue(c,'EXPIRE',o.id,{offer_id:f.id},1);return;}
 await c.query("UPDATE offers SET status='EXPIRED',resolved_at=clock_timestamp() WHERE id=$1",[f.id]);
 await c.query('UPDATE riders SET reserved_load=reserved_load-1 WHERE id=$1',[f.rider_id]);
 if(o.status==='READY'&&!o.assigned_rider_id)await enqueue(c,'DISPATCH',o.id);
 await recordEvent(c,o.id,'OFFER_EXPIRED');
}
export async function processDispatchJob(job:JobRow,candidates:Candidate[]){
 return tx(async c=>{
  const {rows:[locked]}=await c.query<JobRow>('SELECT * FROM jobs WHERE id=$1 AND lease_token=$2 AND completed_at IS NULL AND lease_until>clock_timestamp() FOR UPDATE',[job.id,job.lease_token]);
  if(!locked)return false;
  const {rows:[o]}=await c.query<OrderRow>('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[job.order_id]);
  if(o){
   if(job.kind==='DISPATCH')await dispatch(c,o,candidates,job);
   if(job.kind==='EXPIRE'&&job.payload.offer_id)await expire(c,o,job.payload.offer_id);
  }
  await c.query('UPDATE jobs SET completed_at=clock_timestamp(),lease_until=NULL WHERE id=$1 AND lease_token=$2',[job.id,job.lease_token]);
  return true;
 });
}
export async function acceptOffer(riderId:string,offerId:string){
 // Accepted retries return the same assignment even if current rider location has aged.
 const {rows:[previous]}=await pool.query<{order_id:string;status:string}>('SELECT order_id,status FROM offers WHERE id=$1 AND rider_id=$2',[offerId,riderId]);
 if(!previous)fail(404,'OFFER_NOT_FOUND','Offer not found');
 if(previous.status!=='ACCEPTED'&&!await isOnline(riderId))fail(409,'RIDER_OFFLINE','Send a fresh rider location first');
 return tx(async c=>{
  const {rows:[o]}=await c.query<OrderRow>('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[previous.order_id]);
  const {rows:[f]}=await c.query<OfferRow>('SELECT *,expires_at<=clock_timestamp() AS expired FROM offers WHERE id=$1 FOR UPDATE',[offerId]);
  if(!o||!f)fail(404,'OFFER_NOT_FOUND','Offer not found');
  if(f.status==='ACCEPTED'&&o.assigned_rider_id===riderId)return publicOrder(o);
  if(f.status!=='PENDING'||f.expired)fail(409,'OFFER_EXPIRED','Offer no longer available');
  if(o.status!=='READY'||o.assigned_rider_id)fail(409,'ORDER_UNAVAILABLE','Order already assigned or no longer ready');
  const {rows:[r]}=await c.query<RiderRow>(`UPDATE riders SET reserved_load=reserved_load-1,active_load=active_load+1
    WHERE id=$1 AND reserved_load>0 AND active_load<capacity RETURNING id`,[riderId]);
  if(!r)fail(409,'CAPACITY_EXCEEDED','Rider capacity unavailable');
  const {rowCount}=await c.query("UPDATE offers SET status='ACCEPTED',resolved_at=clock_timestamp() WHERE id=$1 AND status='PENDING' AND expires_at>clock_timestamp()",[offerId]);
  if(!rowCount)fail(409,'OFFER_EXPIRED','Offer deadline passed');
  const {rows:[updated]}=await c.query<OrderRow>('UPDATE orders SET assigned_rider_id=$2,assigned_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1 RETURNING *',[o.id,riderId]);
  await c.query('UPDATE dispatch_alerts SET resolved_at=clock_timestamp() WHERE order_id=$1 AND resolved_at IS NULL',[o.id]);
  await recordEvent(c,o.id,'RIDER_ASSIGNED',{rider_id:riderId});
  return publicOrder(updated!);
 });
}

export async function rejectOffer(riderId:string,offerId:string){
 return tx(async c=>{
  const {rows:[order]}=await c.query(`SELECT o.id,o.status,o.assigned_rider_id FROM orders o JOIN offers f ON f.order_id=o.id
   WHERE f.id=$1 AND f.rider_id=$2 FOR UPDATE OF o`,[offerId,riderId]);
  if(!order)fail(404,'OFFER_NOT_FOUND','Offer not found');
  const result=await c.query("UPDATE offers SET status='CANCELLED',resolved_at=clock_timestamp() WHERE id=$1 AND rider_id=$2 AND status='PENDING' AND expires_at>clock_timestamp()",[offerId,riderId]);
  if(!result.rowCount)fail(409,'OFFER_EXPIRED','Offer no longer available');
  await c.query('UPDATE riders SET reserved_load=reserved_load-1 WHERE id=$1',[riderId]);
  await recordEvent(c,order.id,'OFFER_REJECTED',{rider_id:riderId});
  if(order.status==='READY'&&!order.assigned_rider_id)await enqueue(c,'DISPATCH',order.id);
  return {offer_id:offerId,order_id:order.id,rejected:true};
 });
}
