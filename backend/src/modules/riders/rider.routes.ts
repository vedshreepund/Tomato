import {z} from 'zod';
import {rateLimit} from '../auth/rate-limit.js';
import { Router } from 'express';
import { auth,allow,owner,idParam,fail } from '../../middleware/http.js';
import { pool } from '../../db/index.js';
import { coords } from '../orders/order.service.js';
import { writeLocation } from './location.service.js';
import { acceptOffer,rejectOffer } from '../dispatch/dispatch.service.js';
import { riderRoute } from './route.service.js';
export const riderRoutes=Router();
riderRoutes.use(auth,allow('rider','admin'));
riderRoutes.post('/:id/location',rateLimit('location',240,60,'actor'),async(req,res)=>{
 const id=idParam(req);owner(req.actor,id);const p=coords.parse(req.body);
 if(req.actor.role==='admin'&&!(await pool.query('SELECT 1 FROM riders WHERE id=$1',[id])).rowCount)fail(404,'RIDER_NOT_FOUND','Rider not found');
 const sample=await writeLocation(id,p.lat,p.lng,z.number().int().positive().optional().parse(req.body.timestamp));
 if('returned' in sample&&sample.returned){
  // Wake a bounded set of waiting orders near a returning rider.
  await pool.query(`UPDATE jobs SET run_at=now() WHERE id IN (
    SELECT j.id FROM jobs j JOIN orders o ON o.id=j.order_id
    WHERE j.completed_at IS NULL AND j.kind='DISPATCH' AND j.lease_until IS NULL AND j.run_at>now()
    AND o.status='READY' AND o.assigned_rider_id IS NULL AND abs(o.pickup_lat-$1)<0.1 AND abs(o.pickup_lng-$2)<0.12
    ORDER BY o.ready_at LIMIT 8 FOR UPDATE OF j SKIP LOCKED)`,[p.lat,p.lng]).catch(()=>{});
 }
 res.json({rider_id:id,lat:p.lat,lng:p.lng,timestamp:sample.timestamp});
});
riderRoutes.get('/:id/offers',async(req,res)=>{
 const id=idParam(req);owner(req.actor,id);
 const {rows}=await pool.query("SELECT id AS offer_id,order_id,expires_at FROM offers WHERE rider_id=$1 AND status='PENDING' AND expires_at>clock_timestamp() ORDER BY created_at",[id]);
 res.json({offers:rows});
});
 riderRoutes.post('/:id/offers/:offerId/reject',async(req,res)=>{
 const id=idParam(req);owner(req.actor,id);res.json(await rejectOffer(id,idParam(req,'offerId')));
});
riderRoutes.post('/:id/offers/:offerId/accept',async(req,res)=>{
 const id=idParam(req);owner(req.actor,id);res.json(await acceptOffer(id,idParam(req,'offerId')));
});
riderRoutes.get('/:id/route',async(req,res)=>{const id=idParam(req);owner(req.actor,id);res.json(await riderRoute(id));});
