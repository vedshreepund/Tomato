import pg from 'pg';
import { pool } from '../db/index.js';
import { env } from '../config/env.js';
import { log,errorMessage } from '../observability/log.js';
import type {JobRow,Queue} from '../types.js';
const channels:Record<Queue,string>={jobs:'tomato_dispatch_jobs',notification_jobs:'tomato_notification_jobs'};
export async function claimJobs(queue:Queue,limit:number,kind?:string){
 const {rows}=await pool.query<JobRow>(`WITH selected AS (
  SELECT id FROM ${queue} WHERE completed_at IS NULL ${kind?"AND kind=$2":""} AND run_at<=clock_timestamp()
  AND (lease_until IS NULL OR lease_until<=clock_timestamp())
  ORDER BY ${kind==='DISPATCH'?'(SELECT ready_at FROM orders WHERE orders.id=jobs.order_id),':''} run_at,id LIMIT $1 FOR UPDATE SKIP LOCKED)
  UPDATE ${queue} j SET lease_until=clock_timestamp()+interval '45 seconds',lease_token=gen_random_uuid(),attempts=attempts+1
  FROM selected s WHERE j.id=s.id RETURNING j.*`,kind?[limit,kind]:[limit]);
 return rows;
}
async function nextDelay(queue:Queue,kind?:string):Promise<number>{
 const {rows:[x]}=await pool.query<{due_ms:string|null}>(`SELECT EXTRACT(EPOCH FROM (MIN(GREATEST(run_at,COALESCE(lease_until,run_at)))-clock_timestamp()))*1000 AS due_ms FROM ${queue} WHERE completed_at IS NULL ${kind?"AND kind=$1":""}`,kind?[kind]:[]);
 const due=x?.due_ms==null?env.JOB_FALLBACK_POLL_MS:Number(x.due_ms);
 return Math.max(250,Math.min(env.JOB_FALLBACK_POLL_MS,due));
}
export async function completeJob(queue:Queue,job:JobRow){
 await pool.query(`UPDATE ${queue} SET completed_at=clock_timestamp(),lease_until=NULL WHERE id=$1 AND lease_token=$2`,[job.id,job.lease_token]);
}
async function retryJob(queue:Queue,job:JobRow,error:unknown){
 log('error','job_failed',{queue,job_id:job.id,attempts:job.attempts,message:errorMessage(error)});
 await pool.query(`UPDATE ${queue} SET lease_until=NULL,run_at=clock_timestamp()+($3::integer*interval '1 second'),last_error=$4 WHERE id=$1 AND lease_token=$2`,[job.id,job.lease_token,Math.ceil((.5+Math.random()*.5)*Math.min(60,2**Math.min(job.attempts,6))),errorMessage(error).slice(0,500)]).catch(e=>log('error','job_retry_write_failed',{message:errorMessage(e)}));
}
class Wakeup{
 generation=0;
 private waiters=new Set<()=>void>();
 signal(){this.generation++;for(const w of [...this.waiters])w();}
 wait(version:number,ms:number){
  if(version!==this.generation)return Promise.resolve();
  return new Promise<void>(resolve=>{
   const finish=()=>{clearTimeout(timer);this.waiters.delete(finish);resolve();};
   const timer=setTimeout(finish,ms);this.waiters.add(finish);
   if(version!==this.generation)finish();
  });
 }
}
export async function runQueue(queue:Queue,concurrency:number,handler:(job:JobRow)=>Promise<unknown>,kind?:string){
 let running=true,listener:pg.Client|undefined,reconnectTimer:NodeJS.Timeout|undefined;
 let nextHeartbeat=0;
 const wakeup=new Wakeup();
 let connecting=false;
 function retryListen(){if(running&&!reconnectTimer)reconnectTimer=setTimeout(()=>{reconnectTimer=undefined;void listen();},5000);}
 async function listen(){
  if(!running||connecting)return;connecting=true;
  const c=new pg.Client({connectionString:env.DATABASE_URL,connectionTimeoutMillis:2500,statement_timeout:env.DB_STATEMENT_TIMEOUT_MS});
  c.on('notification',()=>wakeup.signal());
  c.on('end',()=>{if(listener===c){listener=undefined;retryListen();}});
  c.on('error',e=>{log('warn','listen_error',{queue,message:e.message});if(listener===c){listener=undefined;void c.end().catch(()=>{});}retryListen();});
  try{await c.connect();await c.query('LISTEN '+channels[queue]);if(!running){await c.end();return;}listener=c;wakeup.signal();}
  catch(e){log('warn','listen_connect_failed',{queue,message:errorMessage(e)});await c.end().catch(()=>{});retryListen();}
  finally{connecting=false;}
 }
 const stop=()=>{running=false;wakeup.signal();if(reconnectTimer)clearTimeout(reconnectTimer);};
 process.once('SIGTERM',stop);process.once('SIGINT',stop);
 void listen();
 log('info','queue_worker_started',{queue,concurrency});
 try{
  while(running){
   const version=wakeup.generation;
   try{
    const jobs=await claimJobs(queue,concurrency,kind);
    if(Date.now()>=nextHeartbeat){
     // Publish progress from the polling loop so a stalled handler cannot renew it.
     await pool.query(`INSERT INTO worker_health(kind,last_poll) VALUES($1,clock_timestamp())
      ON CONFLICT(kind) DO UPDATE SET last_poll=clock_timestamp()`,[kind??queue])
      .catch(e=>log('warn','worker_heartbeat_failed',{message:errorMessage(e)}));
     nextHeartbeat=Date.now()+5000;
    }
    if(jobs.length){
     await Promise.all(jobs.map(async j=>{
      const renew=setInterval(()=>void pool.query(`UPDATE ${queue} SET lease_until=now()+interval '45 seconds' WHERE id=$1 AND lease_token=$2 AND completed_at IS NULL AND lease_until>now()`,[j.id,j.lease_token]).catch(e=>log('warn','lease_renew_failed',{message:errorMessage(e)})),15000);
      try{await handler(j);}catch(e){await retryJob(queue,j,e);}finally{clearInterval(renew);}
     }));continue;
    }
    await wakeup.wait(version,await nextDelay(queue,kind));
   }catch(e){log('error','queue_loop_failed',{queue,message:errorMessage(e)});await wakeup.wait(version,env.JOB_FALLBACK_POLL_MS);}
  }
 }finally{stop();if(listener)await listener.end().catch(()=>{});process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop);}
}
