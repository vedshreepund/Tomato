import { Router,raw } from 'express';
import { createHmac,timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { tx,recordEvent } from '../../db/index.js';
import { env } from '../../config/env.js';
import { fail,uuid } from '../../middleware/http.js';
import { sha } from '../orders/order.service.js';
import type {OrderRow} from '../../types.js';
export const paymentRoutes=Router();
const eventSchema=z.object({id:z.string().min(1).max(200),type:z.literal('payment.succeeded'),data:z.object({order_id:uuid,capture_id:z.string().min(1).max(200).optional(),amount:z.number().finite().positive()})});
type PaymentRow={capture_id:string|null;id:string;order_id:string;amount:string;disposition:string};
paymentRoutes.post('/webhook',raw({type:'application/json',limit:'128kb'}),async(req,res)=>{
 if(!Buffer.isBuffer(req.body))fail(400,'RAW_BODY_REQUIRED','Use application/json');
 const parts=Object.fromEntries((req.get('X-Signature')??'').split(',').map(v=>v.trim().split('=')));
 if(!/^\d+$/.test(parts.t??'')||!/^([a-fA-F0-9]{64})$/.test(parts.v1??''))fail(401,'INVALID_SIGNATURE','Invalid payment signature');
 const timestamp=Number(parts.t);
 if(Math.abs(Math.floor(Date.now()/1000)-timestamp)>300)fail(401,'STALE_SIGNATURE','Webhook timestamp outside 5-minute window');
 const expected=createHmac('sha256',env.PAYMENT_WEBHOOK_SECRET).update(parts.t+'.').update(req.body).digest();
 const received=Buffer.from(parts.v1!,'hex');
 if(!timingSafeEqual(expected,received))fail(401,'INVALID_SIGNATURE','Invalid payment signature');
 let parsed:unknown;try{parsed=JSON.parse(req.body.toString('utf8'));}catch{fail(400,'INVALID_JSON','Malformed webhook body');}
 const e=eventSchema.parse(parsed);
 res.status(200).json(await applyPayment(e,sha(req.body)));
});
export async function applyPayment(e:z.infer<typeof eventSchema>,hash:string,customer?:string){
 const result=await tx(async c=>{
  const {rows:[o]}=await c.query<OrderRow>('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[e.data.order_id]);
  if(customer){
   if(!o||o.customer_id!==customer)fail(403,'FORBIDDEN','Order not available');
   if(o.status==='CANCELLED'||o.payment_status!=='PENDING')fail(409,'NOT_PAYABLE','Order no longer payable');
  }
  async function review(reason:string){
   await c.query('INSERT INTO payment_review(event_id,order_id,amount,body_hash,reason) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[e.id,e.data.order_id,e.data.amount,hash,reason]);
   return {reason};
  }
  if(!o)return review('ORDER_NOT_FOUND');
  if(Math.abs(e.data.amount*100-Math.round(e.data.amount*100))>0.0001||Math.round(e.data.amount*100)!==Math.round(Number(o.total)*100))return review('AMOUNT_MISMATCH');
  const refund=o.status==='CANCELLED'||o.payment_status==='PAID';
  const disposition=refund?'REFUND_REQUIRED':'APPLIED';
  const {rowCount}=await c.query('INSERT INTO payment_events(id,order_id,amount,body_hash,disposition,capture_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',[e.id,o.id,e.data.amount,hash,disposition,e.data.capture_id]);
  if(!rowCount){
   const {rows:[prior]}=await c.query<PaymentRow>('SELECT id,order_id,amount,disposition,capture_id FROM payment_events WHERE id=$1 OR capture_id=$2 ORDER BY (id=$1) DESC LIMIT 1',[e.id,e.data.capture_id]);
   if(!prior||prior.capture_id!==(e.data.capture_id??null)||prior.order_id!==o.id||Math.round(Number(prior.amount)*100)!==Math.round(e.data.amount*100))fail(409,'PAYMENT_EVENT_CONFLICT','Event ID reused with different payment');
   return {received:true,duplicate:true,refund_required:prior.disposition==='REFUND_REQUIRED'};
  }
  await c.query("UPDATE orders SET payment_status='PAID',updated_at=clock_timestamp(),refund_status=CASE WHEN $2::boolean THEN 'REQUIRED' ELSE refund_status END WHERE id=$1",[o.id,refund]);
  if(refund){
   await c.query('INSERT INTO refund_requests(order_id,event_id,amount,reason) VALUES($1,$2,$3,$4) ON CONFLICT(event_id) DO NOTHING',[o.id,e.id,e.data.amount,o.status==='CANCELLED'?'CANCELLED_ORDER':'DUPLICATE_CAPTURE']);
   await recordEvent(c,o.id,'REFUND_REQUIRED',{event_id:e.id});
  }else await recordEvent(c,o.id,'PAYMENT_SUCCEEDED');
  return {received:true,duplicate:false,refund_required:refund};
 });
 if('reason' in result)fail(result.reason==='ORDER_NOT_FOUND'?404:409,result.reason,'Payment requires review');
 return result;
}
