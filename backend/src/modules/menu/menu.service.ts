import type pg from 'pg';
import { pool } from '../../db/index.js';
import type {MenuRow} from '../../types.js';
export async function seedMenu(c:pg.PoolClient,restaurantId:string){
 await c.query("INSERT INTO menu_items(restaurant_id,sku,name,price_minor) VALUES($1,'meal','Meal',19900),($1,'drink','Drink',4900) ON CONFLICT(restaurant_id,sku) DO NOTHING",[restaurantId]);
}
export async function listMenu(restaurantId:string){
 const {rows}=await pool.query<MenuRow>('SELECT * FROM menu_items WHERE restaurant_id=$1 AND active ORDER BY sku',[restaurantId]);
 return rows.map(x=>({id:x.id,sku:x.sku,name:x.name,description:x.description,category:x.category,price:Number(x.price_minor)/100,price_minor:Number(x.price_minor)}));
}
