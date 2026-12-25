import { createHmac,randomUUID } from 'node:crypto';
import type {Point,OrderStatus,PublicOrder,TrackingPayload} from '../backend/src/types.js';
export interface ClientActor{id:string;token:string}
export interface ClientRider extends ClientActor{capacity:number}
export interface Actors{riders:ClientRider[];restaurants:ClientActor[];customers:ClientActor[]}
export interface ClientOffer{offer_id:string;order_id:string}
export interface MenuItem{id:string;sku:string;name:string;price:number;price_minor:number}
export interface SupportResponse{answer:string;status:OrderStatus;delay_reason:string;eta_seconds:number|null;grounded:boolean}
export type ClientOrder=Pick<PublicOrder,'id'|'status'|'total'|'payment_status'|'refund_status'|'rider_id'|'items'>&{ready_at?:string|null;assigned_at?:string|null};
export type TrackEvent=Pick<TrackingPayload,'id'|'status'|'rider_id'|'rider_location'|'rider_online'|'eta_seconds'>;
export const base=process.env.API_BASE??'http://localhost:3000';
export const near={lat:26.2183,lng:78.1828};
export const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
export interface Options{method?:string;body?:unknown;token?:string;headers?:Record<string,string>}
export async function request<T=unknown>(path:string,{method='GET',body,token,headers={}}:Options={}){
 const raw=body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body);
 const response=await fetch(base+path,{method,headers:{...(raw!==undefined?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{}),...headers},body:raw,signal:AbortSignal.timeout(15000)});
 return {status:response.status,body:await response.json() as T};
}
export async function ok<T>(path:string,opts?:Options):Promise<T>{
 const r=await request<T>(path,opts);if(r.status<200||r.status>=300)throw new Error(path+' '+r.status+' '+JSON.stringify(r.body));return r.body;
}
export const seed=(riders:number,restaurants=1,customers=1,capacity=2,position:Point=near)=>ok<Actors>('/api/eval/actors',{method:'POST',body:{riders,restaurants,customers,near:position,rider_capacity:capacity}});
export const getMenu=(customer:ClientActor,restaurant:ClientActor)=>ok<{menu:MenuItem[]}>('/api/restaurants/'+restaurant.id+'/menu',{token:customer.token});
export const place=(customer:ClientActor,restaurant:ClientActor,key:string=randomUUID(),position:Point=near,quantity=1)=>ok<ClientOrder>('/api/orders',{method:'POST',token:customer.token,headers:{'Idempotency-Key':key},body:{restaurant_id:restaurant.id,items:[{sku:'meal',quantity}],delivery:{lat:position.lat+0.003,lng:position.lng+0.003}}});
export const status=(order:Pick<ClientOrder,'id'>,actor:ClientActor,target:OrderStatus)=>ok<ClientOrder>('/api/orders/'+order.id+'/status',{method:'POST',token:actor.token,body:{status:target}});
export const ping=(rider:ClientActor,position:Point=near)=>ok('/api/riders/'+rider.id+'/location',{method:'POST',token:rider.token,body:position});
export const offers=(rider:ClientActor)=>ok<{offers:ClientOffer[]}>('/api/riders/'+rider.id+'/offers',{token:rider.token});
export const accept=(rider:ClientActor,offer:ClientOffer)=>ok<ClientOrder>('/api/riders/'+rider.id+'/offers/'+offer.offer_id+'/accept',{method:'POST',token:rider.token,body:{}});
export function signedPayment(order:Pick<ClientOrder,'id'|'total'>,id:string=randomUUID(),t=Math.floor(Date.now()/1000),secret=process.env.PAYMENT_WEBHOOK_SECRET??'whsec_aiopen_r2_test'):Options{
 const body=JSON.stringify({id,type:'payment.succeeded',data:{order_id:order.id,amount:order.total}});
 const v1=createHmac('sha256',secret).update(t+'.'+body).digest('hex');
 return {method:'POST',body,headers:{'X-Signature':`t=${t},v1=${v1}`}};
}
export const pay=(order:Pick<ClientOrder,'id'|'total'>)=>ok<{received:boolean;duplicate:boolean;refund_required:boolean}>('/api/payments/webhook',signedPayment(order));
export async function waitFor<T>(fn:()=>Promise<T|null|undefined|false>,timeout=10000,interval=150):Promise<T>{
 const start=Date.now();
 while(Date.now()-start<timeout){const v=await fn();if(v)return v;await sleep(interval);}
 throw new Error('Timed out waiting for condition');
}
