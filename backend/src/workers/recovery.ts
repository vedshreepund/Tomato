import {pool,tx,enqueue,recordEvent,redis,redisOp} from '../db/index.js';
import {env} from '../config/env.js';
import {isOnline} from '../modules/riders/location.service.js';
import type {OrderRow} from '../types.js';
let cursor='00000000-0000-0000-0000-000000000000';
export async function recover(){
 const {rows}=await pool.query<OrderRow>(`SELECT id,assigned_rider_id,version FROM orders WHERE status IN ('READY','PICKED_UP')
 AND assigned_rider_id IS NOT NULL AND id>$1 ORDER BY id LIMIT 250`,[cursor]);
 cursor=rows.length===250?rows[249].id:'00000000-0000-0000-0000-000000000000';
 if(!rows.length)return;
 const times=await redisOp(()=>redis.zmScore('{tomato:riders}:seen',rows.map(o=>o.assigned_rider_id!)));
 const online=rows.filter((_,i)=>Number(times[i])>Date.now()-env.RIDER_OFFLINE_SECONDS*1000);
 await pool.query('DELETE FROM rider_watch WHERE order_id=ANY($1::uuid[])',[online.map(o=>o.id)]);
 for(const row of rows){
  if(online.includes(row))continue;
  await tx(async c=>{
   const {rows:[o]}=await c.query<OrderRow>('SELECT * FROM orders WHERE id=$1 AND version=$2 FOR UPDATE SKIP LOCKED',[row.id,row.version]);
   if(!o||!o.assigned_rider_id)return;
   const {rows:[watch]}=await c.query(`INSERT INTO rider_watch VALUES($1,$2,now()) ON CONFLICT(order_id) DO UPDATE SET
    missing_since=CASE WHEN rider_watch.rider_id=excluded.rider_id THEN rider_watch.missing_since ELSE now() END,rider_id=excluded.rider_id
    RETURNING missing_since<now()-interval '30 seconds' AS overdue`,[o.id,o.assigned_rider_id]);
   if(!watch.overdue||await isOnline(o.assigned_rider_id))return;
   if(o.status==='PICKED_UP'){
    await c.query(`INSERT INTO dispatch_alerts(order_id,failure_count,reason) VALUES($1,1,'OFFLINE_AFTER_PICKUP')
     ON CONFLICT(order_id) DO UPDATE SET reason=excluded.reason,resolved_at=NULL,last_seen_at=now()`,[o.id]);return;
   }
   await c.query("UPDATE offers SET status='CANCELLED',resolved_at=now() WHERE order_id=$1 AND status='ACCEPTED'",[o.id]);
   await c.query('UPDATE riders SET active_load=active_load-1 WHERE id=$1',[o.assigned_rider_id]);
   await c.query('UPDATE orders SET assigned_rider_id=NULL,assigned_at=NULL,updated_at=now() WHERE id=$1',[o.id]);
   await enqueue(c,'DISPATCH',o.id);await recordEvent(c,o.id,'RIDER_LOST',{rider_id:o.assigned_rider_id});
  });
 }
}
