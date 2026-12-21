import express from 'express';
import swaggerUi from 'swagger-ui-dist';
import helmet from 'helmet';
import cors from 'cors';
import { fileURLToPath } from 'node:url';
import { env } from './config/env.js';
import { pool,redis,redisOp,bounded } from './db/index.js';
import { requestId,errorHandler,ApiError,auth,allow } from './middleware/http.js';
import { paymentRoutes } from './modules/payments/payment.routes.js';
import { orderRoutes } from './modules/orders/order.routes.js';
import { riderRoutes } from './modules/riders/rider.routes.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { evalRoutes } from './modules/eval/eval.routes.js';
import { supportRoutes } from './modules/support/support.routes.js';
import { menuRoutes } from './modules/menu/menu.routes.js';
import { rateLimit } from './modules/auth/rate-limit.js';
import { prometheusMetrics,requestMetrics } from './observability/metrics.js';
import { readFileSync } from 'node:fs';
export const app=express();
app.disable('x-powered-by');
app.set('trust proxy',env.TRUST_PROXY_HOPS===0?false:env.TRUST_PROXY_HOPS);
const origins=env.CORS_ORIGIN==='*'?'*':env.CORS_ORIGIN.split(',').map(x=>x.trim());
app.use(requestId,requestMetrics,helmet(),cors({origin:origins}));
app.get('/health',(_req,res)=>{res.json({status:'ok'});});
app.get('/ready',async(_req,res)=>{
 try{
  await bounded(Promise.all([pool.query('SELECT 1'),redisOp(()=>redis.ping())]),env.READY_TIMEOUT_MS,'readiness');
  res.json({status:'ready'});
 }catch{throw new ApiError(503,'NOT_READY','Dependency unavailable');}
});
app.get('/metrics',...(env.NODE_ENV==='production'?[auth,allow('admin')]:[]),async(_req,res)=>{res.type('text/plain').send(await prometheusMetrics());});
// Raw webhook bytes must be mounted before JSON parsing.
app.use('/api/payments',paymentRoutes);
app.use(express.json({limit:'64kb'}));
app.use('/api/auth',rateLimit('auth',25,60),authRoutes);
app.use('/api/orders',orderRoutes);
app.use('/api/riders',riderRoutes);
app.use('/api/restaurants',menuRoutes);
app.use('/api/support',supportRoutes);
if(env.ENABLE_EVAL==='true')app.use('/api/eval',evalRoutes);
app.get('/api/ops/dispatch-alerts',auth,allow('admin'),async(_req,res)=>{
 const {rows}=await pool.query('SELECT * FROM dispatch_alerts WHERE resolved_at IS NULL ORDER BY first_seen_at LIMIT 100');
 res.json({alerts:rows});
});
app.get('/api/ops/refunds',auth,allow('admin'),async(_req,res)=>{
 const {rows}=await pool.query("SELECT * FROM refund_requests WHERE status='PENDING' ORDER BY created_at LIMIT 100");res.json({refunds:rows});
});
const spec=JSON.parse(readFileSync(new URL('./openapi.json',import.meta.url),'utf8'));
app.get('/openapi.json',(_req,res)=>{res.json(spec);});
app.use('/docs-assets',express.static(swaggerUi.getAbsoluteFSPath()));
app.get('/docs',(_req,res)=>{res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>Tomato API</title><link rel="stylesheet" href="/docs-assets/swagger-ui.css"></head><body><div id="swagger-ui"></div><p><a href="/openapi.json">OpenAPI JSON</a></p><script src="/docs-assets/swagger-ui-bundle.js"></script><script type="module" src="/docs-init.js"></script></body></html>`);});
app.use(express.static(fileURLToPath(new URL('../../frontend/',import.meta.url))));
app.use((_req,_res,next)=>next(new ApiError(404,'NOT_FOUND','Route not found')));
app.use(errorHandler);
