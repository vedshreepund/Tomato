import { pool } from '../../db/index.js';
import { getLocation } from './location.service.js';
import { planStops } from './route.algorithm.js';
import type {OrderRow} from '../../types.js';
export async function riderRoute(id:string){
 const [location,result]=await Promise.all([getLocation(id),pool.query<OrderRow>("SELECT * FROM orders WHERE assigned_rider_id=$1 AND status IN ('READY','PICKED_UP') ORDER BY assigned_at",[id])]);
 if(!location)return {rider_id:id,active_orders:result.rowCount,stops:[],total_distance_km:null,method:'location_unavailable'};
 return {rider_id:id,active_orders:result.rowCount,...planStops(result.rows,location)};
}
