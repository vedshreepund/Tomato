import { pool,redis,connectRedis } from '../db/index.js';
import { env } from '../config/env.js';
import { prepareCandidates,processDispatchJob } from '../modules/dispatch/dispatch.service.js';
import { runQueue } from './queue.js';
void connectRedis().catch(console.error);
await Promise.all([runQueue('jobs',2,job=>processDispatchJob(job,[]),'EXPIRE'),
runQueue('jobs',env.WORKER_CONCURRENCY,async job=>processDispatchJob(job,await prepareCandidates(job)),'DISPATCH')]);
if(redis.isOpen)redis.destroy();await pool.end();
