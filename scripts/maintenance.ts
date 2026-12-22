import { pool,redis,connectRedis } from '../backend/src/db/index.js';
import { pruneStale } from '../backend/src/modules/riders/location.service.js';
import { log,errorMessage } from '../backend/src/observability/log.js';
import {recover} from '../backend/src/workers/recovery.js';
const watch=process.argv.includes('--watch');
let running=true,timer:NodeJS.Timeout|undefined;
let cancelWait:()=>void=()=>{};
function pause(ms:number){return new Promise<void>(resolve=>{cancelWait=()=>{if(timer)clearTimeout(timer);resolve();};timer=setTimeout(cancelWait,ms);});}
process.once('SIGTERM',()=>{running=false;cancelWait();});process.once('SIGINT',()=>{running=false;cancelWait();});
async function clean(){
 const c=await pool.connect();
 try{
  const {rows:[x]}=await c.query<{locked:boolean}>('SELECT pg_try_advisory_lock(673110) AS locked');
  if(!x?.locked)return;
  try{
   for(const table of ['jobs','notification_jobs'] as const){
    let deleted=0;for(let batch=0;batch<10;batch++){
     const {rowCount}=await c.query(`DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} WHERE completed_at < clock_timestamp()-interval '7 days' ORDER BY id LIMIT 10000)`);
     deleted+=rowCount??0;if((rowCount??0)<10000)break;
    }log('info','jobs_pruned',{table,deleted});
   }
  }finally{await c.query('SELECT pg_advisory_unlock(673110)');}
 }finally{c.release();}
}
void connectRedis().catch(console.error);
let lastClean=0;
try{
 do{
  try{
   await pool.query("DELETE FROM rider_watch w USING orders o WHERE w.order_id=o.id AND (o.status IN ('DELIVERED','CANCELLED') OR o.assigned_rider_id IS DISTINCT FROM w.rider_id)");
   await pool.query("UPDATE dispatch_alerts a SET resolved_at=now() WHERE reason='OFFLINE_AFTER_PICKUP' AND resolved_at IS NULL AND NOT EXISTS(SELECT 1 FROM rider_watch w WHERE w.order_id=a.order_id)");
   await recover();
   const pruned=await pruneStale();if(pruned)log('info','stale_riders_pruned',{count:pruned});}
  catch(e){log('warn','redis_maintenance_failed',{message:errorMessage(e)});if(!watch)process.exitCode=1;}
  try{if(Date.now()-lastClean>=3600000){await clean();lastClean=Date.now();}}
  catch(e){log('error','database_maintenance_failed',{message:errorMessage(e)});if(!watch)process.exitCode=1;}
  if(watch&&running)await pause(10000);
 }while(watch&&running);
}finally{if(redis.isOpen)redis.destroy();await pool.end();}
