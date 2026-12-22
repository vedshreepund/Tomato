import { rateLimit } from '../auth/rate-limit.js';
import { pool } from '../../db/index.js';
import type { OrderRow } from '../../types.js';
import { Router } from 'express';
import { z } from 'zod';
import { auth,allow,idParam,fail } from '../../middleware/http.js';
import { createOrder,changeStatus,findOrder,checkAccess,publicOrder } from './order.service.js';
import { openTracking } from '../tracking/tracking.service.js';
export const orderRoutes=Router();
orderRoutes.use(auth);
orderRoutes.get('/',async(req,res)=>{
 const {role,id}=req.actor;
 const offset=z.coerce.number().int().min(0).default(0).parse(req.query.offset);
 const scope={customer:'customer_id=$1',restaurant:'restaurant_id=$1',rider:'assigned_rider_id=$1',admin:'$1::uuid IS NOT NULL'}[role];
 const group=z.enum(['active','past']).optional().parse(req.query.group);
 const filter=group==="active"?" AND status NOT IN ('CANCELLED','DELIVERED')":group==="past"?" AND status IN ('CANCELLED','DELIVERED')":"";
 const {rows}=await pool.query<OrderRow>(`SELECT * FROM orders WHERE ${scope}${filter}
  ORDER BY (status IN ('DELIVERED','CANCELLED')),created_at DESC,id LIMIT 51 OFFSET $2`,[id,offset]);
 res.json({orders:rows.slice(0,50).map(publicOrder),more:rows.length>50});
});
orderRoutes.post('/',allow('customer'),rateLimit('orders',60,60,'actor'),async(req,res)=>{
 const key=req.get('Idempotency-Key');
 if(!key||key.length>128)fail(400,'IDEMPOTENCY_KEY_REQUIRED','Supply a valid Idempotency-Key header');
 const result=await createOrder(req.actor,key,req.body);
 res.status(result.created?201:200).json(result.order);
});
orderRoutes.get('/:id/events',async(req,res)=>{
 const o=await findOrder(idParam(req));checkAccess(o,req.actor);
 const {rows}=await pool.query(`SELECT type,created_at,data->'surge' AS surge FROM order_events WHERE order_id=$1 ORDER BY id`,[o.id]);
 res.json({events:rows});
});
orderRoutes.get('/:id/track',async(req,res)=>openTracking(req,res,idParam(req)));
orderRoutes.get('/:id',async(req,res)=>{
 const o=await findOrder(idParam(req));checkAccess(o,req.actor);res.json(publicOrder(o));
});
orderRoutes.post('/:id/status',async(req,res)=>{
 const status=z.string().transform(v=>v.toUpperCase()).pipe(z.enum(['ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED'])).parse(req.body?.status);
 res.json(await changeStatus(idParam(req),req.actor,status));
});
