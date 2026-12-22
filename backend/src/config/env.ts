import { z } from 'zod';
const number=(fallback:number,min:number,max:number)=>z.coerce.number().int().min(min).max(max).default(fallback);
const placeholder=(s:string)=>/replace|placeholder|changeme|your[_ -]|example|default|test.secret/i.test(s);
const schema=z.object({
 NODE_ENV:z.enum(['development','test','evaluation','production']).default('development'),
 ROUTE_BATCHING:z.enum(['true','false']).default('true'),
 PREP_MINUTES:number(15,0,180),SURGE_MIN_WAITING:number(5,1,10000),SURGE_AGE_SECONDS:number(30,0,3600),
 DB_POOL_MAX:number(8,2,100),
 PORT:number(3000,1,65535),
 DATABASE_URL:z.string().min(1), REDIS_URL:z.string().min(1),
 JWT_SECRET:z.string().min(32), PAYMENT_WEBHOOK_SECRET:z.string().min(16),
 ENABLE_EVAL:z.enum(['true','false']).default('false'),
 DISPATCH_RADIUS_KM:z.coerce.number().positive().default(10),
 WORKER_CONCURRENCY:number(8,1,64), NOTIFY_CONCURRENCY:number(8,1,64),
 OFFER_TIMEOUT_SECONDS:number(30,1,300), RIDER_OFFLINE_SECONDS:number(60,10,600),
 CORS_ORIGIN:z.string().min(1).default('*'), TRUST_PROXY_HOPS:number(0,0,5),
 DB_STATEMENT_TIMEOUT_MS:number(5000,500,60000), DB_LOCK_TIMEOUT_MS:number(2000,100,30000),
 REDIS_TIMEOUT_MS:number(1500,100,15000), READY_TIMEOUT_MS:number(2000,100,10000),
 JOB_FALLBACK_POLL_MS:number(5000,500,30000), DISPATCH_ALERT_THRESHOLD:number(5,1,50),
 TRACKING_RECONCILE_MS:number(30000,5000,120000),
 AI_API_KEY:z.string().optional(), AI_BASE_URL:z.string().url().default('https://api.openai.com/v1'), AI_MODEL:z.string().optional()
}).superRefine((v,ctx)=>{
 const reject=(path:string,message:string)=>ctx.addIssue({code:'custom',path:[path],message});
 if(v.NODE_ENV==='production'){
  if(v.ENABLE_EVAL==='true')reject('ENABLE_EVAL','Evaluation actors forbidden in production');
  if(v.CORS_ORIGIN.includes('*'))reject('CORS_ORIGIN','Wildcard origin forbidden in production');
  if(placeholder(v.JWT_SECRET)||v.JWT_SECRET.length<48||new Set(v.JWT_SECRET).size<12)reject('JWT_SECRET','Use a random production JWT secret');
  if(placeholder(v.PAYMENT_WEBHOOK_SECRET)||v.PAYMENT_WEBHOOK_SECRET==='whsec_aiopen_r2_test'||v.PAYMENT_WEBHOOK_SECRET.length<32||new Set(v.PAYMENT_WEBHOOK_SECRET).size<10)reject('PAYMENT_WEBHOOK_SECRET','Use a separate random production webhook secret');
  try{const db=new URL(v.DATABASE_URL);if(db.password&&(placeholder(db.password)||['tomato','postgres','password'].includes(db.password)))reject('DATABASE_URL','Use non-default database credentials');}catch{reject('DATABASE_URL','Invalid database URL');}
  try{const cache=new URL(v.REDIS_URL);if(cache.password&&placeholder(cache.password))reject('REDIS_URL','Replace Redis password placeholder');}catch{reject('REDIS_URL','Invalid Redis URL');}
  if(v.JWT_SECRET===v.PAYMENT_WEBHOOK_SECRET)reject('PAYMENT_WEBHOOK_SECRET','Use a separate signing secret');
 }
 if(v.CORS_ORIGIN!=='*')for(const origin of v.CORS_ORIGIN.split(',').map(x=>x.trim())){
  try{const url=new URL(origin);if(url.origin!==origin||!['http:','https:'].includes(url.protocol)||v.NODE_ENV==='production'&&url.protocol!=='https:')throw Error();}catch{reject('CORS_ORIGIN','Provide valid explicit origins (HTTPS in production)');}
 }
});
export const parseEnv=(input:Record<string,string|undefined>)=>schema.parse(input);
export const env=parseEnv(process.env);
