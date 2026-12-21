import { Router,raw } from 'express';
import { createHmac,timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { tx,recordEvent } from '../../db/index.js';
import { env } from '../../config/env.js';
import { fail,uuid } from '../../middleware/http.js';
import { sha } from '../orders/order.service.js';
import type {OrderRow} from '../../types.js';
export const paymentRoutes=Router();
const eventSchema=z.object({id:z.string().min(1).max(200),type:z.literal('payment.succeeded'),data:z.object({order_id:uuid,amount:z.number().finite().positive()})});
type PaymentRow={id:string;order_id:string;amount:string;disposition:string};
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
 const hash=sha(req.body);
 const result=await tx(async c=>{
  const {rows:[o]}=await c.query<OrderRow>('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[e.data.order_id]);
  if(!o)fail(404,'ORDER_NOT_FOUND','Order not found');
  if(Math.abs(e.data.amount*100-Math.round(e.data.amount*100))>0.0001||Math.round(e.data.amount*100)!==Math.round(Number(o.total)*100))fail(409,'AMOUNT_MISMATCH','Payment amount differs from order total');
  const refund=o.status==='CANCELLED'||o.payment_status==='PAID';
  const disposition=refund?'REFUND_REQUIRED':'APPLIED';
  const {rowCount}=await c.query('INSERT INTO payment_events(id,order_id,amount,body_hash,disposition) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING',[e.id,o.id,e.data.amount,hash,disposition]);
  if(!rowCount){
   const {rows:[prior]}=await c.query<PaymentRow>('SELECT id,order_id,amount,disposition FROM payment_events WHERE id=$1',[e.id]);
   if(!prior||prior.order_id!==o.id||Math.round(Number(prior.amount)*100)!==Math.round(e.data.amount*100))fail(409,'PAYMENT_EVENT_CONFLICT','Event ID reused with different payment');
   return {received:true,duplicate:true,refund_required:prior.disposition==='REFUND_REQUIRED'};
  }
  await c.query("UPDATE orders SET payment_status='PAID',updated_at=clock_timestamp(),refund_status=CASE WHEN $2::boolean THEN 'REQUIRED' ELSE refund_status END WHERE id=$1",[o.id,refund]);
  if(refund){
   await c.query('INSERT INTO refund_requests(order_id,event_id,amount,reason) VALUES($1,$2,$3,$4) ON CONFLICT(event_id) DO NOTHING',[o.id,e.id,e.data.amount,o.status==='CANCELLED'?'CANCELLED_ORDER':'DUPLICATE_CAPTURE']);
   await recordEvent(c,o.id,'REFUND_REQUIRED',{event_id:e.id});
  }else await recordEvent(c,o.id,'PAYMENT_SUCCEEDED');
  return {received:true,duplicate:false,refund_required:refund};
 });
 res.status(200).json(result);
});
