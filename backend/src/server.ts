import { app } from './app.js';
import { env } from './config/env.js';
import { connectRedis,redis,pool,bounded } from './db/index.js';
import { startTrackingGateway,stopTrackingGateway } from './modules/tracking/tracking.service.js';
import { log,errorMessage } from './observability/log.js';
await connectRedis();await pool.query('SELECT 1');await startTrackingGateway();
const server=app.listen(env.PORT,()=>log('info','api_started',{port:env.PORT,mode:env.NODE_ENV}));
let closing=false;
async function shutdown(){
 if(closing)return;closing=true;
 const watchdog=setTimeout(()=>process.exit(1),10000);watchdog.unref();
 try{const closed=new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));await stopTrackingGateway();await closed;await bounded(redis.quit(),2000,'redis quit').catch(()=>redis.destroy());await pool.end();}
 catch(e){log('error','shutdown_failed',{message:errorMessage(e)});process.exitCode=1;}
 finally{clearTimeout(watchdog);}
}
process.once('SIGTERM',()=>void shutdown());process.once('SIGINT',()=>void shutdown());
