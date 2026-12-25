import {distanceKm} from '../riders/route.algorithm.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type pg from 'pg';
import { pool,tx,enqueue,recordEvent } from '../../db/index.js';
import { fail,uuid } from '../../middleware/http.js';
import type {Actor,MenuRow,OrderItem,OrderRow,OrderStatus,PublicOrder,OfferRow} from '../../types.js';
const lat=z.number().min(-85.05112878).max(85.05112878),lng=z.number().min(-180).max(180);
export const coords=z.object({lat,lng});
export const sha=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
export function publicOrder(o:OrderRow):PublicOrder{
 return {id:o.id,customer_id:o.customer_id,restaurant_id:o.restaurant_id,status:o.status,total:Number(o.total),payment_status:o.payment_status,refund_status:o.refund_status,rider_id:o.assigned_rider_id,assigned_rider_id:o.assigned_rider_id,items:o.items,pickup:{lat:o.pickup_lat,lng:o.pickup_lng},delivery:{lat:o.drop_lat,lng:o.drop_lng},created_at:o.created_at,updated_at:o.updated_at,assigned_at:o.assigned_at,ready_at:o.ready_at,picked_up_at:o.picked_up_at,delivered_at:o.delivered_at};
}
export async function findOrder(id:string,c:pg.Pool|pg.PoolClient=pool):Promise<OrderRow>{
 const {rows:[o]}=await c.query<OrderRow>('SELECT * FROM orders WHERE id=$1',[id]);
 if(!o)fail(404,'ORDER_NOT_FOUND','Order not found');return o;
}
export function checkAccess(o:OrderRow,a:Actor){
 if(a.role==='admin'||a.role==='customer'&&a.id===o.customer_id||a.role==='restaurant'&&a.id===o.restaurant_id||a.role==='rider'&&a.id===o.assigned_rider_id)return;
 fail(403,'FORBIDDEN','Order does not belong to this actor');
}
const itemRef=z.object({menu_item_id:z.string().max(120).optional(),item_id:z.string().max(120).optional(),id:z.string().max(120).optional(),sku:z.string().max(80).optional(),name:z.string().max(120).optional(),quantity:z.number().int().min(1).max(20).default(1)});
type ItemReference={ref:string;quantity:number};
const bodySchema=z.object({restaurant_id:z.string().optional(),restaurantId:z.string().optional(),items:z.array(itemRef).min(1).max(20)}).passthrough();
export function normalizeOrderInput(input:unknown){
 const body=bodySchema.parse(input);
 const restaurantId=uuid.parse(body.restaurant_id??body.restaurantId);
 const requested=body.items.map(i=>{
  const ref=(i.menu_item_id??i.item_id??i.id??i.sku??i.name)?.trim();
  if(!ref)fail(400,'MENU_ITEM_REQUIRED','Every item must reference a menu item');
  return {ref:ref.toLowerCase(),quantity:i.quantity};
 });
 const aggregate=new Map<string,number>();
 for(const i of requested)aggregate.set(i.ref,(aggregate.get(i.ref)??0)+i.quantity);
 const items:ItemReference[]=[...aggregate].sort(([a],[b])=>a.localeCompare(b)).map(([ref,quantity])=>({ref,quantity}));
 if(items.some(i=>i.quantity>20)||items.reduce((n,i)=>n+i.quantity,0)>100)fail(400,'ITEM_LIMIT','Order exceeds item quantity limit');
 const candidate=body.delivery??body.delivery_location??body.dropoff??body.dropoff_location??body.delivery_address??body.destination??body.drop_off??body.deliver_to;
 const d=candidate&&typeof candidate==='object'?candidate:{lat:body.delivery_lat??body.dropoff_lat??body.lat,lng:body.delivery_lng??body.dropoff_lng??body.lng};
 const delivery=coords.parse(d);
 // Client total/price fields are intentionally ignored, including for idempotency.
 const requestHash=sha(JSON.stringify({restaurantId,items,delivery}));
 return {restaurantId,items,delivery,requestHash};
}
export function priceItems(requested:ItemReference[],menu:MenuRow[]):{items:OrderItem[];totalMinor:number}{
 const selected=new Map<string,OrderItem>();
 for(const ref of requested){
  const matches=menu.filter(m=>m.active&&(m.id.toLowerCase()===ref.ref||m.sku.toLowerCase()===ref.ref||m.name.toLowerCase()===ref.ref));
  if(matches.length!==1)fail(400,'INVALID_MENU_ITEM','Item not available or reference ambiguous: '+ref.ref);
  const m=matches[0]!;
  const quantity=(selected.get(m.id)?.quantity??0)+ref.quantity;
  if(quantity>20)fail(400,'ITEM_LIMIT','Maximum 20 units per menu item');
  selected.set(m.id,{menu_item_id:m.id,sku:m.sku,name:m.name,quantity,unit_price_minor:Number(m.price_minor)});
 }
 const items=[...selected.values()].sort((a,b)=>a.menu_item_id.localeCompare(b.menu_item_id));
 const totalMinor=items.reduce((n,i)=>n+i.quantity*i.unit_price_minor,0);
 if(!Number.isSafeInteger(totalMinor)||totalMinor<=0)fail(400,'INVALID_TOTAL','Cannot price order');
 return {items,totalMinor};
}
export async function createOrder(actor:Actor,key:string,body:unknown){
 const {restaurantId,items,delivery,requestHash}=normalizeOrderInput(body);
 return tx(async c=>{
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor.id+':'+key]);
  const existing=await c.query<OrderRow>('SELECT * FROM orders WHERE customer_id=$1 AND idempotency_key=$2',[actor.id,key]);
  if(existing.rows[0]){
   if(existing.rows[0].request_hash!==requestHash)fail(409,'IDEMPOTENCY_CONFLICT','Key reused with different request');
   return {order:publicOrder(existing.rows[0]),created:false};
  }
  const {rows:[r]}=await c.query<{lat:number;lng:number;accepting_orders:boolean;delivery_radius_km:number|null}>('SELECT * FROM restaurants WHERE id=$1 FOR SHARE',[restaurantId]);
  if(!r)fail(404,'RESTAURANT_NOT_FOUND','Restaurant not found');
  if(!r.accepting_orders||r.delivery_radius_km!==null&&distanceKm(r,delivery)>r.delivery_radius_km)fail(409,'UNSERVICEABLE','Restaurant closed or delivery outside radius');
  const refs=items.map(x=>x.ref);
  const {rows:menu}=await c.query<MenuRow>("SELECT * FROM menu_items WHERE restaurant_id=$1 AND active AND (id::text=ANY($2::text[]) OR lower(sku)=ANY($2::text[]) OR lower(name)=ANY($2::text[])) FOR SHARE",[restaurantId,refs]);
  const price=priceItems(items,menu);
  const {rows:[created]}=await c.query<OrderRow>(`INSERT INTO orders(customer_id,restaurant_id,total,items,pickup_lat,pickup_lng,drop_lat,drop_lng,idempotency_key,request_hash)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(customer_id,idempotency_key) DO NOTHING RETURNING *`,
   [actor.id,restaurantId,(price.totalMinor/100).toFixed(2),JSON.stringify(price.items),r.lat,r.lng,delivery.lat,delivery.lng,key,requestHash]);
  if(created){await recordEvent(c,created.id,'PLACED');return {order:publicOrder(created),created:true};}
  const {rows:[old]}=await c.query<OrderRow>('SELECT * FROM orders WHERE customer_id=$1 AND idempotency_key=$2',[actor.id,key]);
  if(!old||old.request_hash!==requestHash)fail(409,'IDEMPOTENCY_CONFLICT','Key reused with different request');
  return {order:publicOrder(old),created:false};
 });
}
export async function releasePending(c:pg.PoolClient,orderId:string){
 const {rows:[offer]}=await c.query<OfferRow>("SELECT * FROM offers WHERE order_id=$1 AND status='PENDING' FOR UPDATE",[orderId]);
 if(!offer)return;
 await c.query("UPDATE offers SET status='CANCELLED',resolved_at=clock_timestamp() WHERE id=$1",[offer.id]);
 await c.query('UPDATE riders SET reserved_load=reserved_load-1 WHERE id=$1',[offer.rider_id]);
}
export async function flagRefunds(c:pg.PoolClient,orderId:string,reason:string){
 await c.query("UPDATE payment_events SET disposition='REFUND_REQUIRED' WHERE order_id=$1",[orderId]);
 await c.query("INSERT INTO refund_requests(order_id,event_id,amount,reason) SELECT order_id,id,amount,$2 FROM payment_events WHERE order_id=$1 ON CONFLICT(event_id) DO NOTHING",[orderId,reason]);
 await c.query("UPDATE orders SET refund_status='REQUIRED' WHERE id=$1",[orderId]);
}
const nextBy:Partial<Record<OrderStatus,OrderStatus>>={PLACED:'ACCEPTED',ACCEPTED:'READY',READY:'PICKED_UP',PICKED_UP:'DELIVERED'};
export async function changeStatus(id:string,actor:Actor,target:OrderStatus){
 return tx(async c=>{
  const {rows:[o]}=await c.query<OrderRow>('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[id]);
  if(!o)fail(404,'ORDER_NOT_FOUND','Order not found');
  checkAccess(o,actor);
  if(['ACCEPTED','READY'].includes(target)&&!['restaurant','admin'].includes(actor.role))fail(403,'FORBIDDEN','Restaurant must update this status');
  if(['PICKED_UP','DELIVERED'].includes(target)&&(!o.assigned_rider_id||!['rider','admin'].includes(actor.role)))fail(403,'FORBIDDEN','Assigned rider must update this status');
  if(target==='CANCELLED'&&!['customer','restaurant','admin'].includes(actor.role))fail(403,'FORBIDDEN','Cannot cancel this order');
  if(o.status===target)return publicOrder(o);
  if(target==='CANCELLED'){
   if(!['PLACED','ACCEPTED','READY'].includes(o.status))fail(409,'ILLEGAL_TRANSITION','Cannot cancel this order');
   await releasePending(c,id);
   if(o.assigned_rider_id)await c.query('UPDATE riders SET active_load=active_load-1 WHERE id=$1',[o.assigned_rider_id]);
   if(o.payment_status==='PAID')await flagRefunds(c,id,'CANCELLED_ORDER');
   await c.query('UPDATE dispatch_alerts SET resolved_at=clock_timestamp() WHERE order_id=$1 AND resolved_at IS NULL',[id]);
  }else{
   if(nextBy[o.status]!==target)fail(409,'ILLEGAL_TRANSITION',`Cannot move from ${o.status} to ${target}`);
   if(target==='ACCEPTED'&&o.payment_status!=='PAID')fail(409,'PAYMENT_REQUIRED','Payment has not succeeded');
   if(target==='DELIVERED')await c.query('UPDATE riders SET active_load=active_load-1 WHERE id=$1',[o.assigned_rider_id]);
  }
  const {rows:[updated]}=await c.query<OrderRow>(`UPDATE orders SET status=$2,updated_at=clock_timestamp(),
  ready_at=CASE WHEN $2='READY' THEN clock_timestamp() ELSE ready_at END,
  picked_up_at=CASE WHEN $2='PICKED_UP' THEN clock_timestamp() ELSE picked_up_at END,
  delivered_at=CASE WHEN $2='DELIVERED' THEN clock_timestamp() ELSE delivered_at END WHERE id=$1 RETURNING *`,[id,target]);
  if(target==='READY')await enqueue(c,'DISPATCH',id);
  await recordEvent(c,id,target);
  return publicOrder(updated!);
 });
}
