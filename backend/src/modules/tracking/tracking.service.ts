import type {Request,Response} from 'express';
import { pool,redis,bounded } from '../../db/index.js';
import { env } from '../../config/env.js';
import { findOrder,checkAccess } from '../orders/order.service.js';
import { getLocation } from '../riders/location.service.js';
import { routePayload } from './payload.js';
import { terminal,type OrderRow,type TrackingPayload } from '../../types.js';
import { log,errorMessage } from '../../observability/log.js';
import {fail} from '../../middleware/http.js';
type Client={actor:Request["actor"];res:Response;closed:boolean;group?:Group;cleanup:()=>void};
type Group={expiry?:NodeJS.Timeout;id:string;clients:Set<Client>;rider:string|null;dirty:boolean;refreshing:boolean;closed:boolean};
const groups=new Map<string,Group>();
const channelUsers=new Map<string,Set<Group>>();
const subscribed=new Set<string>();
const operations=new Map<string,Promise<void>>();
let subscriber:ReturnType<typeof redis.duplicate>|undefined;
let reconcileTimer:NodeJS.Timeout|undefined;
let heartbeatTimer:NodeJS.Timeout|undefined;
let stopping=false;
export const trackingClientCount=()=>[...groups.values()].reduce((n,g)=>n+g.clients.size,0);
export const trackingGroupCount=()=>groups.size;
export const trackingChannelCount=()=>subscribed.size;
function syncChannel(channel:string){
 // Serialize subscribe and unsubscribe operations for one channel to avoid startup/disconnect races.
 const prior=operations.get(channel)??Promise.resolve();
 const operation=prior.catch(()=>{}).then(async()=>{
  const desired=(channelUsers.get(channel)?.size??0)>0;
  if(!subscriber?.isReady||stopping)return;
  if(desired&&!subscribed.has(channel)){
   await bounded(subscriber.subscribe(channel,(_message,c)=>{for(const g of channelUsers.get(c)??[])requestRefresh(g);}),env.REDIS_TIMEOUT_MS,'SSE subscribe');
   subscribed.add(channel);
  }else if(!desired&&subscribed.has(channel)){
   await bounded(subscriber.unsubscribe(channel),env.REDIS_TIMEOUT_MS,'SSE unsubscribe');subscribed.delete(channel);
  }
 }).catch(e=>log('warn','tracking_subscription_error',{channel,message:errorMessage(e)}));
 operations.set(channel,operation);
 void operation.finally(()=>{if(operations.get(channel)===operation)operations.delete(channel);});
}
function addChannel(group:Group,channel:string){
 const users=channelUsers.get(channel)??new Set<Group>();
 users.add(group);channelUsers.set(channel,users);syncChannel(channel);
}
function removeChannel(group:Group,channel:string){
 const users=channelUsers.get(channel);users?.delete(group);if(!users?.size)channelUsers.delete(channel);syncChannel(channel);
}
function setRider(group:Group,rider:string|null){
 if(group.rider===rider)return;
 if(group.rider)removeChannel(group,'rider:'+group.rider);
 group.rider=rider;if(rider)addChannel(group,'rider:'+rider);
}
function scheduleExpiry(g:Group,payload:TrackingPayload){
 clearTimeout(g.expiry);
 if(!payload.rider_location||g.closed)return;
 const deadline=payload.rider_location.timestamp+env.RIDER_OFFLINE_SECONDS*1000;
 g.expiry=setTimeout(()=>requestRefresh(g),Math.max(1,deadline-Date.now()));
 g.expiry.unref();
}
function removeGroup(g:Group){
 clearTimeout(g.expiry);
 if(g.closed)return;g.closed=true;groups.delete(g.id);
 removeChannel(g,'order:'+g.id);setRider(g,null);
}
function send(client:Client,payload:TrackingPayload){
 if(client.closed||client.res.destroyed)return;
 if((client.actor.expires??Infinity)<=Date.now()||client.actor.role==='rider'&&client.actor.id!==payload.rider_id){client.res.end();client.cleanup();return;}
 if(!client.res.write('id: '+payload.version+'-'+(payload.rider_location?.timestamp??0)+'\nevent: tracking\ndata: '+JSON.stringify(payload)+'\n\n')){
  // Do not let slow or disconnected consumers accumulate memory.
  client.res.end();client.cleanup();
 }
}
// Batch authoritative reads across orders arriving in the same event-loop window.
type Pending={id:string;resolve:(row:OrderRow)=>void;reject:(e:unknown)=>void};
const pending:Pending[]=[];
let reading=false;
async function flush(){
 if(reading)return;reading=true;
 try{while(pending.length){
  const batch=pending.splice(0,256);
  try{
   const {rows}=await pool.query<OrderRow>(`SELECT id,version,customer_id,restaurant_id,status,total,payment_status,refund_status,assigned_at,assigned_rider_id,pickup_lat,pickup_lng,drop_lat,drop_lng,created_at,updated_at,ready_at,picked_up_at,delivered_at FROM orders WHERE id=ANY($1::uuid[])`,[batch.map(x=>x.id)]);
   const map=new Map(rows.map(o=>[o.id,o]));
   for(const p of batch){const o=map.get(p.id);if(o)p.resolve(o);else p.reject(Error('Order missing'));}
  }catch(e){for(const p of batch)p.reject(e);}
 }}finally{reading=false;}
}
function project(id:string){
 return new Promise<OrderRow>((resolve,reject)=>{
  pending.push({id,resolve,reject});if(!reading&&pending.length===1)setTimeout(()=>void flush(),5);
 });
}
async function payloadFor(o:OrderRow){
 const location=!terminal(o.status)&&o.assigned_rider_id?await getLocation(o.assigned_rider_id).catch(()=>null):null;
 const current=location?await project(o.id):o;
 return routePayload(current,current.assigned_rider_id===o.assigned_rider_id?location:null);
}
function finishGroup(g:Group){
 for(const client of [...g.clients]){client.res.end();client.cleanup();}
 removeGroup(g);
}
function requestRefresh(g:Group){
 if(g.closed)return;g.dirty=true;
 if(g.refreshing)return;
 g.refreshing=true;
 void (async()=>{
  try{
   // Dirty-flag loop ensures an event during an in-flight read is not discarded.
   while(g.dirty&&!g.closed){
    g.dirty=false;
    const order=await project(g.id);
    if(g.closed)break;
    setRider(g,terminal(order.status)?null:order.assigned_rider_id);
    const payload=await payloadFor(order);
    if(g.closed)break;
    scheduleExpiry(g,payload);
    // Recheck status for every rider notification via this grouped DB read, not a stale cached assignment.
    for(const c of [...g.clients])send(c,payload);
    if(terminal(payload.status)){finishGroup(g);break;}
   }
  }catch(e){log('warn','tracking_refresh_failed',{order_id:g.id,message:errorMessage(e)});}
  finally{g.refreshing=false;if(g.dirty&&!g.closed)requestRefresh(g);}
 })();
}
export async function startTrackingGateway(){
 stopping=false;
 subscriber=redis.duplicate();subscriber.on('error',e=>log('warn','tracking_redis_error',{message:e.message}));
 subscriber.on('ready',()=>{for(const channel of new Set([...channelUsers.keys(),...subscribed]))syncChannel(channel);for(const group of groups.values())requestRefresh(group);});
 await subscriber.connect();
 // Shared reconciliation timer: one DB read per active order, not per browser connection.
 reconcileTimer=setInterval(()=>{
  for(const g of groups.values())requestRefresh(g);
  for(const channel of new Set([...channelUsers.keys(),...subscribed]))syncChannel(channel);
 },env.TRACKING_RECONCILE_MS);
 heartbeatTimer=setInterval(()=>{
  for(const g of groups.values())for(const c of [...g.clients])if(!c.closed&&!c.res.destroyed&&!c.res.write(': heartbeat\n\n')){c.res.end();c.cleanup();}
 },15000);
}
export async function stopTrackingGateway(){
 stopping=true;
 if(reconcileTimer)clearInterval(reconcileTimer);if(heartbeatTimer)clearInterval(heartbeatTimer);
 for(const g of [...groups.values()])finishGroup(g);
 await Promise.allSettled([...operations.values()]);
 if(subscriber?.isOpen)await bounded(subscriber.quit(),env.REDIS_TIMEOUT_MS,'SSE subscriber quit').catch(()=>{subscriber?.destroy();});
 subscribed.clear();channelUsers.clear();
}
export async function openTracking(req:Request,res:Response,orderId:string){
 const client:Client={actor:req.actor,res,closed:false,cleanup:()=>{}};
 client.cleanup=()=>{
  if(client.closed)return;client.closed=true;
  const g=client.group;if(g){g.clients.delete(client);if(!g.clients.size)removeGroup(g);}
 };
 // Register cleanup BEFORE any asynchronous DB or Redis operation.
 res.once('close',client.cleanup);req.once('aborted',client.cleanup);
 const order=await findOrder(orderId);checkAccess(order,req.actor);
 if(client.closed||res.destroyed||req.aborted)return;
 const initial=await payloadFor(order);
 if(trackingClientCount()>=2000||(groups.get(orderId)?.clients.size??0)>=32)fail(429,'STREAM_LIMIT','Tracking stream limit reached');
 if(stopping){res.end();return;}
 if(client.closed||res.destroyed||req.aborted)return;
 res.set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
 res.flushHeaders();res.write('retry: 2000\n\n');
 if(terminal(initial.status)){send(client,initial);res.end();client.cleanup();return;}
 let group=groups.get(orderId);
 if(!group){
  group={id:orderId,clients:new Set(),rider:null,dirty:false,refreshing:false,closed:false};
  groups.set(orderId,group);addChannel(group,'order:'+orderId);
 }
 client.group=group;group.clients.add(client);
 setRider(group,order.assigned_rider_id);
 send(client,initial);
 scheduleExpiry(group,initial);
 requestRefresh(group);
}
