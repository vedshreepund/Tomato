import fs from 'node:fs';import {randomUUID as uuid,createHmac} from 'node:crypto'
process.env.API_BASE=process.argv[2]==='local'?'http://127.0.0.1:13009':'https://3-110-155-2.sslip.io'
const {request,base,seed,place,pay,signedPayment,status,ping,offers,accept,sleep,waitFor}=await import('../../dist/scripts/client.js')
const out={time:new Date,base},save=()=>fs.writeFileSync(process.argv[1].split(/[\\/]/).pop()+ (process.argv[2]||'')+'.json',JSON.stringify(out,null,2))
process.on('uncaughtException',e=>{out.failedLine=e.stack.split('\n').find(l=>l.includes('.mjs:'))?.match(/\d+:\d+/)?.[0]||'unknown';save();console.log(out.failedLine);process.exit(1)})
const post=(a,body,headers)=>({method:'POST',token:a?.token,body,headers}),ord=o=>'/api/orders/'+o.id,loc=r=>'/api/riders/'+r.id+'/location',web='/api/payments/webhook',ask='/api/support/ask'
async function test(k,path,opt){let t=Date.now(),{status:s,body:b}=await request(path,opt);out[k]=[s,b.error?.code||b.code||b.status||b.duplicate||null,Date.now()-t];save();return b}
const next=(r,o)=>waitFor(async()=> (await offers(r)).offers.find(x=>x.order_id===o.id),14000,300)
const ready=async(c,r,p)=>{let x=await place(c,r,uuid(),p);await pay(x);await status(x,r,'ACCEPTED');return status(x,r,'READY')}
async function stream(c,o,ms=150000){
let ac=new AbortController(),res=await fetch(base+ord(o)+'/track',{headers:{Authorization:'Bearer '+c.token},signal:AbortSignal.any([ac.signal,AbortSignal.timeout(ms)])}),s={type:res.headers.get('content-type'),events:[],beats:0,close:()=>ac.abort()}
s.done=(async()=>{let buf='';for await(let chunk of res.body){buf+=Buffer.from(chunk).toString();let lines=buf.split('\n');buf=lines.pop();for(let l of lines){if(l.startsWith(': heartbeat'))s.beats++;if(l.startsWith('data: ')){let x=JSON.parse(l.slice(6));s.events.push([Date.now(),x.status,!!x.rider_id,x.rider_location?.lat??null,x.eta_seconds])}}}s.ended=true})().catch(()=>{});return s}

let p={lat:-16.32,lng:137.32},a=await seed(2,1,1,1,p),[r,b]=a.riders,[m]=a.restaurants,[c]=a.customers;await ping(b,{...p,lat:p.lat+.02})
let o=await ready(c,m,p),f=await next(r,o);await accept(r,f);await status(o,r,'PICKED_UP')
let s=out.s=await stream(c,o,155000);let t=(await request(loc(r),post(r,p))).body.timestamp
out.last=t;save()
for(let i=0;i<24;i++){await ping(b,{...p,lat:p.lat+.02});await sleep(4900)
if(i===12||i===22){let x=await request(ord(o),c);out[i]=[x.body.status,x.body.rider_id===r.id,(await offers(b)).offers.length,(await request('/api/support/delays/'+o.id,m)).body.delay_reason];save()}}
await ping(r,p);await sleep(700);await status(o,r,'DELIVERED');await sleep(500);s.close();save();console.log(out[22])

