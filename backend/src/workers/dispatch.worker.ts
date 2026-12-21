import { pool,redis,connectRedis } from '../db/index.js';
import { env } from '../config/env.js';
import { prepareCandidates,processDispatchJob } from '../modules/dispatch/dispatch.service.js';
import { runQueue } from './queue.js';
await connectRedis();
await runQueue('jobs',env.WORKER_CONCURRENCY,async job=>processDispatchJob(job,await prepareCandidates(job)));
await redis.quit();await pool.end();
