import {Router} from 'express';
import {z} from 'zod';
import {auth,allow,idParam,fail} from '../../middleware/http.js';
import {pool} from '../../db/index.js';
import {coords} from '../orders/order.service.js';
export const addresses=Router();
addresses.use(auth,allow('customer'));
addresses.get('/',async(req,res)=>{
 const {rows}=await pool.query('SELECT id,label,address,lat,lng FROM saved_addresses WHERE customer_id=$1 ORDER BY created_at DESC',[req.actor.id]);
 res.json({addresses:rows});
});
addresses.post('/',async(req,res)=>{
 const d=coords.extend({label:z.string().trim().min(1).max(50),address:z.string().trim().min(1).max(500)}).parse(req.body);
 const {rows:[item]}=await pool.query('INSERT INTO saved_addresses(customer_id,label,address,lat,lng) VALUES($1,$2,$3,$4,$5) RETURNING id,label,address,lat,lng',[req.actor.id,d.label,d.address,d.lat,d.lng]);
 res.status(201).json(item);
});
addresses.delete('/:id',async(req,res)=>{
 if(!(await pool.query('DELETE FROM saved_addresses WHERE customer_id=$1 AND id=$2',[req.actor.id,idParam(req)])).rowCount)fail(404,'NOT_FOUND','Address not found');
 res.status(204).end();
});
