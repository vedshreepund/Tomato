import { Router } from 'express';
import { z } from 'zod';
import { auth,allow,owner,idParam,fail } from '../../middleware/http.js';
import { pool } from '../../db/index.js';
import { listMenu } from './menu.service.js';
export const menuRoutes=Router();
menuRoutes.use(auth);
menuRoutes.get('/',async(_req,res)=>{
 const {rows}=await pool.query('SELECT id,name,address,lat,lng,accepting_orders FROM restaurants ORDER BY id');
 res.json({restaurants:rows});
});
menuRoutes.get('/:id/menu',async(req,res)=>{
 const id=idParam(req);if(!(await pool.query('SELECT 1 FROM restaurants WHERE id=$1',[id])).rowCount)fail(404,'RESTAURANT_NOT_FOUND','Restaurant not found');
 if(req.query.manage==='1'){
  owner(req.actor,id);
  const {rows}=await pool.query('SELECT id,sku,name,description,category,price_minor,active FROM menu_items WHERE restaurant_id=$1 ORDER BY sku',[id]);
  return res.json({menu:rows});
 }
 res.json({menu:await listMenu(id)});
});
const input=z.object({description:z.string().trim().max(600).optional(),category:z.string().trim().max(80).optional(),sku:z.string().trim().min(1).max(80).regex(/^[a-zA-Z0-9_-]+$/),name:z.string().trim().min(1).max(120),price_minor:z.number().int().min(1).max(100000000),active:z.boolean().default(true)});
menuRoutes.post('/:id/menu',allow('restaurant','admin'),async(req,res)=>{
 const id=idParam(req);owner(req.actor,id);const d=input.parse(req.body);
 const {rows:[item]}=await pool.query(`INSERT INTO menu_items(restaurant_id,sku,name,description,category,price_minor,active) VALUES($1,$2,$3,$4,$5,$6,$7)
 ON CONFLICT(restaurant_id,sku) DO UPDATE SET name=EXCLUDED.name,description=coalesce(EXCLUDED.description,menu_items.description),category=coalesce(EXCLUDED.category,menu_items.category),price_minor=EXCLUDED.price_minor,active=EXCLUDED.active RETURNING id,sku,name,description,category,price_minor,active`,[id,d.sku,d.name,d.description,d.category,d.price_minor,d.active]);
 res.status(201).json({...item,price_minor:Number(item.price_minor)});
});
