import pg from 'pg';
import { createClient } from 'redis';
import { env } from '../config/env.js';
import { log,errorMessage } from '../observability/log.js';
import type {JobKind,JobPayload} from '../types.js';
export const pool=new pg.Pool({connectionString:env.DATABASE_URL,max:env.DB_POOL_MAX,connectionTimeoutMillis:2500,idleTimeoutMillis:30000,
 statement_timeout:env.DB_STATEMENT_TIMEOUT_MS,lock_timeout:env.DB_LOCK_TIMEOUT_MS,query_timeout:env.DB_STATEMENT_TIMEOUT_MS+1000});
pool.on('error',err=>log('error','postgres_pool_error',{message:err.message}));
export const redis=createClient({url:env.REDIS_URL,commandsQueueMaxLength:2048,disableOfflineQueue:true,socket:{connectTimeout:env.REDIS_TIMEOUT_MS,reconnectStrategy:retries=>Math.min(2000,100*2**Math.min(retries,5))}});
redis.on('error',err=>log('warn','redis_error',{message:err.message}));
export async function connectRedis(){if(!redis.isOpen)await redis.connect();}
export async function bounded<T>(p:Promise<T>,ms:number,label:string):Promise<T>{
 let timer:NodeJS.Timeout|undefined;
 try{return await Promise.race([p,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out')),ms);timer.unref();})]);}
 finally{if(timer)clearTimeout(timer);}
}
let failures=0,openUntil=0;
export async function redisOp<T>(fn:()=>Promise<T>):Promise<T>{
 if(!redis.isReady)throw Error('Redis unavailable');
 if(Date.now()<openUntil)throw Error('Redis circuit open');
 try{const result=await bounded(fn(),env.REDIS_TIMEOUT_MS,'Redis command');failures=0;return result;}
 catch(e){if(++failures>=5){openUntil=Date.now()+2000;failures=0;}throw e;}
}
export async function tx<T>(fn:(c:pg.PoolClient)=>Promise<T>):Promise<T>{
 const c=await pool.connect();let broken=false;
 try{await c.query('BEGIN');const result=await fn(c);await c.query('COMMIT');return result;}
 catch(e){await c.query('ROLLBACK').catch(err=>{broken=true;log('error','rollback_failed',{message:errorMessage(err)});});throw e;}
 finally{c.release(broken);}
}
export async function enqueue(c:pg.PoolClient,kind:JobKind,orderId:string,payload:JobPayload={},delaySeconds=0){
 await c.query("INSERT INTO jobs(kind,order_id,payload,run_at) VALUES($1,$2,$3,clock_timestamp()+($4::double precision*interval '1 second'))",[kind,orderId,JSON.stringify(payload),delaySeconds]);
}
export async function recordEvent(c:pg.PoolClient,orderId:string,type:string,data:Record<string,unknown>={}){
 await c.query('INSERT INTO order_events(order_id,type,data) VALUES($1,$2,$3)',[orderId,type,JSON.stringify(data)]);
 await c.query('INSERT INTO notification_jobs(order_id) VALUES($1)',[orderId]);
}
