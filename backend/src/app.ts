import {addresses} from './modules/auth/address.routes.js';
import express from 'express';
import swaggerUi from 'swagger-ui-dist';
import helmet from 'helmet';
import cors from 'cors';
import { fileURLToPath } from 'node:url';
import { env } from './config/env.js';
import {tx,recordEvent} from "./db/index.js";
import {uuid,fail} from "./middleware/http.js";
import {z} from "zod";
import { pool,redis,redisOp,bounded } from './db/index.js';
import { requestId,errorHandler,ApiError,auth,allow } from './middleware/http.js';
import { paymentRoutes } from './modules/payments/payment.routes.js';
import { orderRoutes } from './modules/orders/order.routes.js';
import { riderRoutes } from './modules/riders/rider.routes.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { evalRoutes } from './modules/eval/eval.routes.js';
import { supportRoutes,context } from './modules/support/support.routes.js';
import { classifyDelay } from '../../ai/support.js';
import { menuRoutes } from './modules/menu/menu.routes.js';
import { rateLimit } from './modules/auth/rate-limit.js';
import { prometheusMetrics,requestMetrics } from './observability/metrics.js';
import { readFileSync } from 'node:fs';
export const app=express();
app.disable('x-powered-by');
app.set('trust proxy',env.TRUST_PROXY_HOPS===0?false:env.TRUST_PROXY_HOPS);
const origins=env.CORS_ORIGIN==='*'?'*':env.CORS_ORIGIN.split(',').map(x=>x.trim());
app.use(requestId,requestMetrics,helmet({referrerPolicy:{policy:'strict-origin-when-cross-origin'},contentSecurityPolicy:{directives:{'img-src':["'self'",'data:','https://tile.openstreetmap.org']}}}),cors({origin:origins}));
app.get('/api/config',(_req,res)=>res.json({evaluation:env.ENABLE_EVAL==='true'}));
app.get('/health',(_req,res)=>{res.json({status:'ok'});});
app.get('/ready',async(req,res)=>{
 try{
  await bounded(Promise.all([pool.query('SELECT 1'),redisOp(()=>redis.ping())]),env.READY_TIMEOUT_MS,'readiness');
  if(req.query.workers==='1'){
   const {rowCount}=await bounded(pool.query(`SELECT kind FROM worker_health
    WHERE kind IN ('DISPATCH','EXPIRE','notification_jobs')
    AND last_poll>clock_timestamp()-interval '30 seconds'`),env.READY_TIMEOUT_MS,'worker readiness');
   if(rowCount!==3)throw Error('Worker unavailable');
  }
  res.json({status:'ready'});
 }catch{throw new ApiError(503,'NOT_READY','Dependency unavailable');}
});
app.get('/metrics',...(env.NODE_ENV==='production'?[auth,allow('admin')]:[]),async(_req,res)=>{res.type('text/plain').send(await prometheusMetrics());});
// Raw webhook bytes must be mounted before JSON parsing.
app.use('/api/payments',paymentRoutes);
app.use(express.json({limit:'64kb'}));
app.use('/api/auth',rateLimit('auth',25,60),authRoutes);
app.use('/api/orders',orderRoutes);
app.use('/api/addresses',addresses);
app.use('/api/riders',riderRoutes);
app.use('/api/restaurants',menuRoutes);
app.use('/api/support',supportRoutes);
if(env.ENABLE_EVAL==='true')app.use('/api/eval',evalRoutes);
app.get('/api/ops/delays',auth,allow('admin'),async(req,res)=>{
 const {rows}=await pool.query(`SELECT o.id FROM orders o
  LEFT JOIN dispatch_alerts a ON a.order_id=o.id AND a.resolved_at IS NULL
  WHERE status NOT IN ('DELIVERED','CANCELLED') AND
   (a.order_id IS NOT NULL OR
    (status IN ('PLACED','ACCEPTED') AND o.created_at<now()-$1::int*interval '1 minute') OR
    (status='READY' AND coalesce(assigned_at,ready_at)<now()-interval '10 minutes') OR
    (status='PICKED_UP' AND picked_up_at<now()-interval '30 minutes'))
  ORDER BY o.created_at LIMIT 100`,[env.PREP_MINUTES]);
 const delays=[];
 for(const {id} of rows){
  const {order,tracking}=await context(id,req.actor);
  if(!['CANCELLED','DELIVERED'].includes(order.status))delays.push({order_id:id,status:order.status,
   delay_reason:classifyDelay(order,tracking),eta_seconds:tracking.eta_seconds});
 }
 res.json({delays});
});
app.get('/api/ops/dispatch-alerts',auth,allow('admin'),async(_req,res)=>{
 const {rows}=await pool.query('SELECT * FROM dispatch_alerts WHERE resolved_at IS NULL ORDER BY first_seen_at LIMIT 100');
 res.json({alerts:rows});
});
app.get('/api/ops/refunds',auth,allow('admin'),async(_req,res)=>{
 const {rows}=await pool.query("SELECT * FROM refund_requests WHERE status='PENDING' ORDER BY created_at LIMIT 100");res.json({refunds:rows});
});
app.get('/api/ops/summary',auth,allow('admin'),async(req,res)=>{
 const {rows}=await pool.query("SELECT x,y,waiting,oldest, waiting >= $1 AND oldest<=now()-$2::int*interval '1 second' AS surge FROM zone_pressure ORDER BY oldest LIMIT 100",[env.SURGE_MIN_WAITING,env.SURGE_AGE_SECONDS]);
 const {rows:[counts]}=await pool.query(`SELECT (SELECT count(*) FROM payment_review) reviews,(SELECT count(*) FROM refund_requests WHERE status='PENDING') refunds,(SELECT count(*) FROM dispatch_alerts WHERE resolved_at IS NULL) alerts`);
 res.json({...counts,zones:rows,client_ip:req.ip});
});
app.post('/api/ops/refunds/:id/confirm',auth,allow('admin'),async(req,res)=>{
 const id=uuid.parse(req.params.id),reference=z.string().trim().min(1).max(180).parse(req.body?.reference);
 await tx(async c=>{
  const {rows:[r]}=await c.query('SELECT r.order_id,r.event_id FROM refund_requests r JOIN orders o ON o.id=r.order_id WHERE r.id=$1 FOR UPDATE OF o',[id]);
  if(!r)fail(404,'NOT_FOUND','Refund not found');
  const inserted=await c.query('INSERT INTO refund_receipts(event_id,reference) VALUES($1,$2) ON CONFLICT DO NOTHING',[r.event_id,reference]);
  if(!inserted.rowCount){
   if(!(await c.query('SELECT 1 FROM refund_receipts WHERE event_id=$1 AND reference=$2',[r.event_id,reference])).rowCount)fail(409,'REFERENCE_CONFLICT','Refund reference conflict');
   return;
  }
  await c.query("UPDATE refund_requests SET status='REFUNDED' WHERE id=$1",[id]);
  await c.query("UPDATE orders SET refund_status='REFUNDED',updated_at=now() WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM refund_requests WHERE order_id=$1 AND status='PENDING')",[r.order_id]);
  await recordEvent(c,r.order_id,'REFUND_CONFIRMED',{refund_id:id,admin:req.actor.id});
 });
 res.json({id,status:'REFUNDED'});
});
const spec=JSON.parse(readFileSync(new URL('./openapi.json',import.meta.url),'utf8'));
app.get('/openapi.json',(_req,res)=>{res.json(spec);});
app.use('/docs-assets',express.static(swaggerUi.getAbsoluteFSPath()));
app.get('/docs',(_req,res)=>{res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>Tomato API</title><link rel="stylesheet" href="/docs-assets/swagger-ui.css"></head><body><div id="swagger-ui"></div><p><a href="/openapi.json">OpenAPI JSON</a></p><script src="/docs-assets/swagger-ui-bundle.js"></script><script type="module" src="/docs-init.js"></script></body></html>`);});
app.use(express.static(fileURLToPath(new URL('../../frontend/',import.meta.url))));
app.use((_req,_res,next)=>next(new ApiError(404,'NOT_FOUND','Route not found')));
app.use(errorHandler);
