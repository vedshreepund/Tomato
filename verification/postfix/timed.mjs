import fs from 'node:fs';import {randomUUID as uuid,createHmac} from 'node:crypto'
process.env.API_BASE=process.argv[2]==='local'?'http://127.0.0.1:13009':'https://3-110-155-2.sslip.io'
const {request,base,seed,place,pay,signedPayment,status,ping,offers,accept,sleep,waitFor}=await import('../../dist/scripts/client.js')
const out={time:new Date,base},save=()=>fs.writeFileSync(process.argv[1].split(/[\\/]/).pop()+ (process.argv[2]||'')+'.json',JSON.stringify(out,null,2))
process.on('uncaughtException',e=>{out.failedLine=e.stack.split('\n').find(l=>l.includes('.mjs:'))?.match(/\d+:\d+/)?.[0]||'unknown';save();console.log(out.failedLine);process.exit(1)})
const post=(a,body,headers)=>({method:'POST',token:a?.token,body,headers}),ord=o=>'/api/orders/'+o.id,loc=r=>'/api/riders/'+r.id+'/location',web='/api/payments/webhook',ask='/api/support/ask'
async function test(k,path,opt){let t=Date.now(),{status:s,body:b}=await request(path,opt);out[k]=[s,b.error?.code||b.code||b.status||b.duplicate||null,Date.now()-t];save();return b}
const next=(r,o)=>waitFor(async()=> (await offers(r)).offers.find(x=>x.order_id===o.id),14000,300)
const ready=async(c,r,p)=>{let x=await place(c,r,uuid(),p);await pay(x);await status(x,r,'ACCEPTED');return status(x,r,'READY')}

let p={lat:-31.12,lng:136.42},a=await seed(2,2,2,1,p),[r,b]=a.riders,[m,n]=a.restaurants,[c,d]=a.customers
out.actors=[a.riders.length,a.restaurants.length,a.customers.length,a.riders.every(x=>x.capacity===1),Object.values(a).flat().every(x=>x.id&&x.token)]
let user={email:uuid()+'@example.invalid',password:uuid()},reg=await test('register','/api/auth/register',post(null,user))
out.registrationFields=Object.keys(reg)
await test('login','/api/auth/login',post(null,user));await test('invalid','/api/auth/login',post(null,{...user,password:uuid()}))
for(let [k,token] of [['missing'],['malformed','bad'],['badSignature',c.token.slice(0,-6)+'aaaaaa']])await test(k,'/api/orders',{token})
for(let path of ['delays','summary','refunds','dispatch-alerts'])await test(path,'/api/ops/'+path,c)
await test('wrongGPS',loc(r),post(b,p));await test('uuid','/api/orders/bad',c);await test('pagination','/api/orders?offset=-1',c)
let key=uuid(),body={restaurant_id:m.id,items:[{sku:'meal',quantity:1}],delivery:p,total:1},create=(x=c,y=body,z=key)=>post(x,y,{'Idempotency-Key':z}),path='/api/orders'
for(let [k,v] of Object.entries({missingKey:post(c,body),empty:create(c,body,''),long:create(c,body,'a'.repeat(129)),badJSON:create(c,'{'),large:create(c,{x:'x'.repeat(66000)}),fields:create(c,{}),wrongRole:create(r)}))await test(k,path,v)
for(let q of [0,-1,21,'1'])await test(typeof q+q,path,create(c,{...body,items:[{sku:'meal',quantity:q}]}))
let all=await Promise.all(Array.from({length:10},()=>request(path,create()))),o=all[0].body,url=ord(o)
out.race=[all.map(x=>x.status),new Set(all.map(x=>x.body.id)).size,o.status,o.total]
await test('repeat',path,create());await test('conflict',path,create(c,{...body,delivery:{...p,lat:-30}}))
let second=await test('scoped',path,create(d));out.distinct=second.id!==o.id
await test('foreign',url,d);await test('foreignStream',url+'/track',d);await test('foreignAI',ask,post(d,{order_id:o.id,question:'Where?'}))
let change=(a,s)=>test('placed '+s+(a===m?' owner':a===n?' foreign':' other'),url+'/status',post(a,{status:s}))
for(let s of ['ACCEPTED','READY','BAD','PICKED_UP','DELIVERED'])await change(m,s)
await change(c,'ACCEPTED');await change(n,'ACCEPTED')
let good=signedPayment(o),now=Math.floor(Date.now()/1000)
for(let [k,v] of Object.entries({missingSig:post(null,good.body),badHex:post(null,good.body,{'X-Signature':'t='+now+',v1=zz'}),tamper:{...good,body:good.body+' '},wrong:signedPayment(o,uuid(),now,'wrong'),old:signedPayment(o,uuid(),now-600),future:signedPayment(o,uuid(),now+600),negative:signedPayment({...o,total:-1})}))await test(k,web,v)
if(process.argv[2]==='local'){await test('mismatch',web,signedPayment({...o,total:o.total+1}));await test('unknown',web,signedPayment({...o,id:uuid()}))}
out.before=(await request(url,c)).body.payment_status
await Promise.all([1,2,3].map(i=>test('pay'+i,web,good)));await test('replay',web,good)
await status(o,m,'ACCEPTED');await test('repeatAccepted',url+'/status',post(m,{status:'ACCEPTED'}));await test('jump',url+'/status',post(r,{status:'DELIVERED'}))
await test('postChange',web,good)
await status(second,d,'CANCELLED');let late=signedPayment(second);out.lateRefund=(await test('late',web,late)).refund_required;await test('lateReplay',web,late);await test('reactivate',ord(second)+'/status',post(m,{status:'ACCEPTED'}))
let time=Date.now()
for(let [k,v] of Object.entries({current:{timestamp:time},small:{timestamp:time+4000},dup:{timestamp:time+4000},older:{timestamp:time+1000},tooFuture:{timestamp:time+60000},stale:{timestamp:time-75000},invalidTime:{timestamp:'x'},latitude:{lat:91},longitude:{lng:181}}))await test(k,loc(r),post(r,{...p,...v}))
await ping(b,{...p,lat:p.lat+.02});await ping(r,p);out.last=new Date
await status(o,m,'READY');let f=await next(r,o);out.first=[f.expires_at,!!f.offer_id]
let take=(x,y)=>'/api/riders/'+x.id+'/offers/'+y.offer_id+'/accept'
await test('wrongOffer',take(r,f),post(b,{}));await test('unassignedPickup',url+'/status',post(r,{status:'PICKED_UP'}))
await sleep(31000)
await test('expired',take(r,f),post(r,{}));let g=await next(b,o);out.secondOffer=[new Date,g.expires_at];await Promise.all([b,b,r].map((x,i)=>test('accept'+i,take(x,g),post(x,{}))))
await test('wrongPickup',url+'/status',post(r,{status:'PICKED_UP'}));await test('readyJump',url+'/status',post(b,{status:'DELIVERED'}))
await status(o,b,'PICKED_UP');await test('back',url+'/status',post(m,{status:'READY'}));await status(o,b,'DELIVERED');await test('restart',url+'/status',post(m,{status:'ACCEPTED'}))
await sleep(Math.max(0,Date.parse(out.last)+62000-Date.now()))
let x=await ready(c,m,p);await sleep(2500);out.staleOffers=(await offers(r)).offers.length+(await offers(b)).offers.length;out.checked=new Date;await ping(r,p);await next(r,x);out.resumed=new Date;await status(x,c,'CANCELLED');save();console.log('done')

