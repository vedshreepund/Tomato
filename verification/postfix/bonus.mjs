import fs from 'node:fs';import {randomUUID as uuid,createHmac} from 'node:crypto'
process.env.API_BASE=process.argv[2]==='local'?'http://127.0.0.1:13009':'https://3-110-155-2.sslip.io'
const {request,base,seed,place,pay,signedPayment,status,ping,offers,accept,sleep,waitFor}=await import('../../dist/scripts/client.js')
const out={time:new Date,base},save=()=>fs.writeFileSync(process.argv[1].split(/[\\/]/).pop()+ (process.argv[2]||'')+'.json',JSON.stringify(out,null,2))
process.on('uncaughtException',e=>{out.failedLine=e.stack.split('\n').find(l=>l.includes('.mjs:'))?.match(/\d+:\d+/)?.[0]||'unknown';save();console.log(out.failedLine);process.exit(1)})
const post=(a,body,headers)=>({method:'POST',token:a?.token,body,headers}),ord=o=>'/api/orders/'+o.id,loc=r=>'/api/riders/'+r.id+'/location',web='/api/payments/webhook',ask='/api/support/ask'
async function test(k,path,opt){let t=Date.now(),{status:s,body:b}=await request(path,opt);out[k]=[s,b.error?.code||b.code||b.status||b.duplicate||null,Date.now()-t];save();return b}
const next=(r,o)=>waitFor(async()=> (await offers(r)).offers.find(x=>x.order_id===o.id),14000,300)
const ready=async(c,r,p)=>{let x=await place(c,r,uuid(),p);await pay(x);await status(x,r,'ACCEPTED');return status(x,r,'READY')}

let p={lat:-26.1,lng:134.123},a=await seed(0,1,2,2,p),[c,d]=a.customers,[m]=a.restaurants,oo=[]
for(let i=0;i<5;i++)oo.push(await ready(c,m,p))
let t=Date.now(),counts={}
for(let i=0;i<57;i++){let x=await request('/api/orders',post(c,{}));counts[x.status]=(counts[x.status]||0)+1;await sleep(80)}
out.counts=counts;out.other=(await request('/api/orders',post(d,{}))).status;save()
await sleep(Math.max(0,t+34000-Date.now()))
let [r]=(await seed(1,0,0,1,{...p,lat:p.lat+.108})).riders
await ping(r,p.lat?{...p,lat:p.lat+.108}:p)
for(let i=0;i<24;i++){let f=(await offers(r)).offers.find(x=>oo.some(y=>y.id===x.order_id));if(f){let o=oo.find(y=>y.id===f.order_id);out.surge=[Date.now()-t,oo.indexOf(o),(await request(ord(o)+'/events',c)).body.events.map(e=>[e.type,e.surge])];break}await sleep(1000)}
for(let o of oo)await status(o,c,'CANCELLED')
await sleep(Math.max(0,t+62500-Date.now()));out.recovery=(await request('/api/orders',post(c,{}))).status;save();console.log(out)

