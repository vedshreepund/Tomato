import {execFileSync,spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {parseEnv} from 'node:util';
import {readFileSync} from 'node:fs';
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
async function verify(sim){
 const containers=[],network='tomato-'+randomBytes(8).toString('hex');
 const env={...parseEnv(readFileSync('.env.example','utf8')),
  JWT_SECRET:randomBytes(40).toString('hex'),API_BASE:'http://127.0.0.1:3000',
  DATABASE_URL:'postgresql://postgres:localtest@db/postgres',REDIS_URL:'redis://cache:6379',
  RUN_INTEGRATION:'1',SIM_RIDERS:'100',SIM_ORDERS:'300',SIM_SECONDS:'120'};
 function service(alias,image,...opts){
  const id=docker('run','--rm','-d','--network',network,'--network-alias',alias,...opts,image);
  containers.push(id);return id;
 }
 docker('network','create',network);
 try{
  const pg=service('db','postgres:16-alpine','-e','POSTGRES_PASSWORD=localtest');
  service('cache','redis:7-alpine');
  const app=docker('run','--rm','-d','--network',network,...Object.entries(env).flatMap(([k,v])=>['-e',k+'='+v]),
   process.env.VERIFY_IMAGE||'tomato-dispatch:local','sleep','infinity');
  containers.push(app);
  docker('cp','dist/.',app+':/app/dist/');
  for(let i=0;i<60;i++){
   await sleep(500);
   try{docker('exec',pg,'pg_isready','-h','127.0.0.1','-U','postgres');break}catch{}
  }
  const run=(...args)=>new Promise((resolve,reject)=>{
   spawn('docker',['exec',app,'node',...args],{stdio:'inherit'}).on('exit',code=>code===0?resolve():reject(Error(args.join(' ')+' exit '+code)));
  });
  await run('dist/backend/src/db/migrate.js');
  for(const file of ['server','workers/dispatch.worker','workers/notification.worker'])docker('exec','-d',app,'node','dist/backend/src/'+file+'.js');
  docker('exec','-d',app,'node','dist/scripts/maintenance.js','--watch');
  await run('--input-type=module','-e',`for(let i=0;i<60;i++){
   await new Promise(r=>setTimeout(r,500));
   if((await fetch(process.env.API_BASE+'/ready').catch(()=>null))?.ok)process.exit(0);
  }process.exit(1)`);
  try{
   if(sim)await run('dist/scripts/simulator.js');
   else await run('--test','dist/backend/tests/*.test.js');
  }finally{
   await run('dist/scripts/audit.js');
   if(sim)console.log(docker('exec',pg,'psql','-U','postgres','-c',
    "ANALYZE orders; EXPLAIN SELECT * FROM orders WHERE restaurant_id=(SELECT id FROM restaurants LIMIT 1) ORDER BY (status IN ('DELIVERED','CANCELLED')), created_at DESC,id LIMIT 51; EXPLAIN SELECT * FROM order_events WHERE order_id=(SELECT id FROM orders LIMIT 1) ORDER BY id; EXPLAIN SELECT * FROM zone_pressure;"));
  }
 }finally{
  for(const id of containers.reverse())docker('stop','-t','1',id);
  docker('network','rm',network);
 }
}
for(const result of await Promise.allSettled(process.argv.includes('--integration')?[verify(false)]:[verify(false),verify(true)])){
 if(result.status==='rejected'){console.error(result.reason);process.exitCode=1}
}
