import { Router } from 'express';
import { auth,allow,owner,idParam,fail } from '../../middleware/http.js';
import { pool } from '../../db/index.js';
import { coords } from '../orders/order.service.js';
import { writeLocation } from './location.service.js';
import { acceptOffer } from '../dispatch/dispatch.service.js';
import { riderRoute } from './route.service.js';
export const riderRoutes=Router();
riderRoutes.use(auth,allow('rider','admin'));
riderRoutes.post('/:id/location',async(req,res)=>{
 const id=idParam(req);owner(req.actor,id);const p=coords.parse(req.body);
 if(req.actor.role==='admin'&&!(await pool.query('SELECT 1 FROM riders WHERE id=$1',[id])).rowCount)fail(404,'RIDER_NOT_FOUND','Rider not found');
 res.json(await writeLocation(id,p.lat,p.lng));
});
riderRoutes.get('/:id/offers',async(req,res)=>{
 const id=idParam(req);owner(req.actor,id);
 const {rows}=await pool.query("SELECT id AS offer_id,order_id FROM offers WHERE rider_id=$1 AND status='PENDING' AND expires_at>clock_timestamp() ORDER BY created_at",[id]);
 res.json({offers:rows});
});
riderRoutes.post('/:id/offers/:offerId/accept',async(req,res)=>{
 const id=idParam(req);owner(req.actor,id);res.json(await acceptOffer(id,idParam(req,'offerId')));
});
riderRoutes.get('/:id/route',async(req,res)=>{const id=idParam(req);owner(req.actor,id);res.json(await riderRoute(id));});
