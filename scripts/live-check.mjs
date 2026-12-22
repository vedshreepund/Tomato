import {spawnSync} from 'node:child_process';
import {writeFileSync,mkdirSync} from 'node:fs';
import assert from 'node:assert/strict';
const origin=new URL(process.argv[2]);
assert.equal(origin.protocol,'https:');
assert.equal(origin.pathname,'/');
const get=async(path,options={})=>{
 const response=await fetch(new URL(path,origin),{...options,signal:AbortSignal.timeout(15000)});
 assert.equal(response.ok,true,path+' HTTP '+response.status);
 return response;
};
assert.equal((await (await get('/ready')).json()).status,'ready');
await get('/docs');
assert.equal((await (await get('/api/config')).json()).evaluation,true);
if(process.env.DEMO_ADMIN_PASSWORD){
 const auth=await (await get('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({email:'admin@tomato.example',password:process.env.DEMO_ADMIN_PASSWORD})})).json();
 const summary=await (await get('/api/ops/summary',{headers:{Authorization:'Bearer '+auth.token,'X-Forwarded-For':'192.0.2.2'}})).json();
 const client=(await (await fetch('https://checkip.amazonaws.com')).text()).trim();
 assert.equal(summary.client_ip,client,'Proxy IP mismatch');
 console.log('Proxy client address verified');
}
const r=spawnSync(process.execPath,['dist/scripts/simulator.js'],{encoding:'utf8',env:{...process.env,
 API_BASE:origin.origin,SIM_ORDERS:'300',SIM_RIDERS:'100',SIM_SECONDS:'120',SIM_REALISTIC:'0',
 PAYMENT_WEBHOOK_SECRET:'whsec_aiopen_r2_test'}});
mkdirSync('verification',{recursive:true});
writeFileSync('verification/live-simulator.json',JSON.stringify({origin:origin.origin,at:new Date(),result:JSON.parse(r.stdout)},null,2)+'\n');
console.log(r.stdout);
if(r.status!==0)process.exitCode=1;
