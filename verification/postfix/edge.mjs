import fs from 'node:fs';import {randomUUID as uuid,createHmac} from 'node:crypto'
process.env.API_BASE=process.argv[2]==='local'?'http://127.0.0.1:13009':'https://3-110-155-2.sslip.io'
const {request,base,seed,place,pay,signedPayment,status,ping,offers,accept,sleep,waitFor}=await import('../../dist/scripts/client.js')
const out={time:new Date,base},save=()=>fs.writeFileSync(process.argv[1].split(/[\\/]/).pop()+ (process.argv[2]||'')+'.json',JSON.stringify(out,null,2))
process.on('uncaughtException',e=>{out.failedLine=e.stack.split('\n').find(l=>l.includes('.mjs:'))?.match(/\d+:\d+/)?.[0]||'unknown';save();console.log(out.failedLine);process.exit(1)})
const post=(a,body,headers)=>({method:'POST',token:a?.token,body,headers}),ord=o=>'/api/orders/'+o.id,loc=r=>'/api/riders/'+r.id+'/location',web='/api/payments/webhook',ask='/api/support/ask'
async function test(k,path,opt){let t=Date.now(),{status:s,body:b}=await request(path,opt);out[k]=[s,b.error?.code||b.code||b.status||b.duplicate||null,Date.now()-t];save();return b}
const next=(r,o)=>waitFor(async()=> (await offers(r)).offers.find(x=>x.order_id===o.id),14000,300)
const ready=async(c,r,p)=>{let x=await place(c,r,uuid(),p);await pay(x);await status(x,r,'ACCEPTED');return status(x,r,'READY')}

let p={lat:-19.21,lng:132.123},a=await seed(2,1,1,2,p),[r,b]=a.riders,[c]=a.customers,[m]=a.restaurants
await ping(b,{...p,lat:p.lat+.012})
let o=await ready(c,m,p),f=await next(r,o),y=await ready(c,m,p)
out.spareNearest=!!await next(r,y);out.spareFar=(await offers(b)).offers.some(x=>x.order_id===y.id);await status(y,c,'CANCELLED')
await Promise.all([test('acceptRace','/api/riders/'+r.id+'/offers/'+f.offer_id+'/accept',post(r,{})),test('cancelRace',ord(o)+'/status',post(c,{status:'CANCELLED'}))])
out.after=(await request(ord(o),c)).body.status
let h=await place(c,m,uuid(),p),id=uuid()
await Promise.all([test('paymentRace',web,signedPayment(h,id)),test('cancelPayment',ord(h)+'/status',post(c,{status:'CANCELLED'}))])
out.refund=(await request(ord(h),c)).body.refund_status
let v=await place(c,m,uuid(),p);await test('reuse',web,signedPayment(v,id));out.reuseState=(await request(ord(v),c)).body.payment_status
await pay(v);let dup=signedPayment(v);out.extraRefund=(await test('extra',web,dup)).refund_required;await test('extraRepeat',web,dup);await status(v,c,'CANCELLED')
let x=await ready(c,m,{...p,lng:p.lng+.105});await accept(r,await next(r,x));let z=await ready(c,m,{...p,lng:p.lng-.105});out.incompatibleFar=!!await next(b,z);await status(z,c,'CANCELLED');await status(x,c,'CANCELLED')
save();console.log(out)

