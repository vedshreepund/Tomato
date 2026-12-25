import {supportCounts} from '../../../ai/support.js';
import type {Request,Response,NextFunction} from 'express';
import { pool,bounded } from '../db/index.js';
import { env } from '../config/env.js';
import { log } from './log.js';
import { trackingClientCount,trackingGroupCount,trackingChannelCount } from '../modules/tracking/tracking.service.js';
const bounds=[.005,.01,.025,.05,.1,.25,.5,1,2,5,10,Infinity];
const counters=new Map<string,{count:number;seconds:number;buckets:number[]}>();
const routePatterns:[RegExp,string][]=[
 [/^\/api\/orders$/,'orders'],[/^\/api\/orders\/[^/]+\/track$/,'track'],[/^\/api\/orders\/[^/]+\/status$/,'order_status'],[/^\/api\/orders\/[^/]+$/,'order'],
 [/^\/api\/riders\/[^/]+\/location$/,'rider_location'],[/^\/api\/riders\/[^/]+\/offers\/[^/]+\/accept$/,'offer_accept'],[/^\/api\/riders\/[^/]+\/offers$/,'offers'],
 [/^\/api\/payments\/webhook$/,'webhook'],[/^\/api\/support\/ask$/,'support'],[/^\/api\/auth\//,'auth'],[/^\/api\/eval\//,'eval'],[/^\/ready$/,'ready'],[/^\/health$/,'health'],[/^\/api\/restaurants\//,'menu']
];
export function requestMetrics(req:Request,res:Response,next:NextFunction){
 const start=performance.now(),route=routePatterns.find(([pattern])=>pattern.test(req.path))?.[1]??'other';
 res.once('finish',()=>{
  const seconds=(performance.now()-start)/1000,key=`route="${route}",method="${req.method}",status="${res.statusCode}"`;
  const old=counters.get(key)??{count:0,seconds:0,buckets:bounds.map(()=>0)};bounds.forEach((b,i)=>{if(seconds<=b)old.buckets[i]++;});old.count++;old.seconds+=seconds;counters.set(key,old);
  // Do not log auth tokens, headers, request bodies, or rider coordinates.
  if(route!=='health'&&route!=='ready')log('info','http_request',{request_id:req.requestId,method:req.method,route,status:res.statusCode,duration_ms:Math.round(seconds*1000)});
 });
 next();
}
export async function prometheusMetrics(){
 const lines=['# TYPE tomato_http_requests_total counter','# TYPE tomato_http_request_duration_seconds histogram'];
 for(const [kind,count] of Object.entries(supportCounts))lines.push('tomato_support_'+kind+'_total '+count);
 for(const [labels,v] of counters){bounds.forEach((b,i)=>lines.push(`tomato_http_request_duration_seconds_bucket{${labels},le="${b===Infinity?'+Inf':b}"} ${v.buckets[i]}`));lines.push(`tomato_http_request_duration_seconds_count{${labels}} ${v.count}`,`tomato_http_requests_total{${labels}} ${v.count}`,`tomato_http_request_duration_seconds_sum{${labels}} ${v.seconds}`);}
 lines.push('# TYPE tomato_sse_clients gauge','tomato_sse_clients '+trackingClientCount(),'tomato_sse_orders '+trackingGroupCount(),'tomato_redis_subscriptions '+trackingChannelCount());
 try{
  const {rows:[m]}=await bounded(pool.query<{dispatch_pending:string;notifications_pending:string;dispatch_due:string;dispatch_alerts:string;refund_pending:string;oldest_due_seconds:string}>(`SELECT
   (SELECT count(*) FROM jobs WHERE completed_at IS NULL) dispatch_pending,
   (SELECT count(*) FROM notification_jobs WHERE completed_at IS NULL) notifications_pending,
   (SELECT count(*) FROM jobs WHERE completed_at IS NULL AND run_at<=clock_timestamp()) dispatch_due,
   (SELECT count(*) FROM dispatch_alerts WHERE resolved_at IS NULL) dispatch_alerts,
   (SELECT count(*) FROM refund_requests WHERE status='PENDING') refund_pending,
   COALESCE((SELECT GREATEST(0,EXTRACT(EPOCH FROM clock_timestamp()-MIN(run_at))) FROM jobs WHERE completed_at IS NULL AND run_at<=clock_timestamp()),0) oldest_due_seconds`),env.READY_TIMEOUT_MS,'metrics query');
  if(m)for(const [k,v] of Object.entries(m))lines.push('tomato_'+k+' '+Number(v));
  lines.push('tomato_database_up 1');
 }catch{lines.push('tomato_database_up 0');}
 return lines.join('\n')+'\n';
}
