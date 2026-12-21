import { pool,redis,redisOp,connectRedis } from '../db/index.js';
import { env } from '../config/env.js';
import { completeJob,runQueue } from './queue.js';
await connectRedis();
await runQueue('notification_jobs',env.NOTIFY_CONCURRENCY,async job=>{
 await redisOp(()=>redis.publish('order:'+job.order_id,JSON.stringify({order_id:job.order_id})));
 await completeJob('notification_jobs',job);
});
await redis.quit();await pool.end();
