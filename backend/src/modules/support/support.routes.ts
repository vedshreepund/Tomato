import { Router } from 'express';
import { z } from 'zod';
import { auth,allow,uuid,fail } from '../../middleware/http.js';
import { pool } from '../../db/index.js';
import { env } from '../../config/env.js';
import { findOrder,checkAccess,publicOrder } from '../orders/order.service.js';
import { getLocation } from '../riders/location.service.js';
import { routePayload } from '../tracking/payload.js';
import { answerSupport,classifyDelay } from '../../../../ai/support.js';
import { rateLimit } from '../auth/rate-limit.js';
import { terminal,type Actor } from '../../types.js';
export const supportRoutes=Router();
supportRoutes.use(auth,rateLimit('support',100,60,'actor'));
export async function context(id:string,actor:Actor){
 const o=await findOrder(id);checkAccess(o,actor);
 const l=!terminal(o.status)&&o.assigned_rider_id?await getLocation(o.assigned_rider_id).catch(()=>null):null;
 const alert=o.status==='READY'&&!o.assigned_rider_id&&!!(await pool.query('SELECT 1 FROM dispatch_alerts WHERE order_id=$1 AND resolved_at IS NULL',[id])).rowCount;
 const current=l||alert?await findOrder(id):o;checkAccess(current,actor);
 return {order:{...publicOrder(current),assigned_at:current.assigned_at,alert},tracking:await routePayload(current,current.assigned_rider_id===o.assigned_rider_id?l:null)};
}
supportRoutes.post('/ask',allow('customer','admin'),async(req,res)=>{
 const question=z.string().min(1).max(1000).parse(req.body?.question??req.body?.message);
 let id=req.body?.order_id??req.body?.orderId;
 if(!id&&req.actor.role==='customer'){
  const {rows:[o]}=await pool.query<{id:string}>('SELECT id FROM orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 1',[req.actor.id]);id=o?.id;
 }
 if(!id)fail(400,'ORDER_REQUIRED','Provide an order_id');
 const orderId=uuid.parse(id);
 // Authorize before optional model request; the tool then reloads fresh facts.
 checkAccess(await findOrder(orderId),req.actor);
 res.json(await answerSupport({question,tool:()=>context(orderId,req.actor),config:{apiKey:env.AI_API_KEY,baseUrl:env.AI_BASE_URL,model:env.AI_MODEL}}));
});
supportRoutes.get('/delays/:id',allow('admin','restaurant'),async(req,res)=>{
 const c=await context(uuid.parse(req.params.id),req.actor);
 res.json({order_id:c.order.id,status:c.order.status,delay_reason:classifyDelay(c.order,c.tracking),eta_seconds:terminal(c.order.status)?null:c.tracking.eta_seconds});
});
