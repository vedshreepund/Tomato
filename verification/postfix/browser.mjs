import fs from 'node:fs';import {randomUUID as uuid,createHmac} from 'node:crypto'
process.env.API_BASE=process.argv[2]==='local'?'http://127.0.0.1:13009':'https://3-110-155-2.sslip.io'
const {request,base,seed,place,pay,signedPayment,status,ping,offers,accept,sleep,waitFor}=await import('../../dist/scripts/client.js')
const out={time:new Date,base},save=()=>fs.writeFileSync(process.argv[1].split(/[\\/]/).pop()+ (process.argv[2]||'')+'.json',JSON.stringify(out,null,2))
process.on('uncaughtException',e=>{out.failedLine=e.stack.split('\n').find(l=>l.includes('.mjs:'))?.match(/\d+:\d+/)?.[0]||'unknown';save();console.log(out.failedLine);process.exit(1)})
const post=(a,body,headers)=>({method:'POST',token:a?.token,body,headers}),ord=o=>'/api/orders/'+o.id,loc=r=>'/api/riders/'+r.id+'/location',web='/api/payments/webhook',ask='/api/support/ask'
async function test(k,path,opt){let t=Date.now(),{status:s,body:b}=await request(path,opt);out[k]=[s,b.error?.code||b.code||b.status||b.duplicate||null,Date.now()-t];save();return b}
const next=(r,o)=>waitFor(async()=> (await offers(r)).offers.find(x=>x.order_id===o.id),14000,300)
const ready=async(c,r,p)=>{let x=await place(c,r,uuid(),p);await pay(x);await status(x,r,'ACCEPTED');return status(x,r,'READY')}

import {chromium} from 'playwright'
let browser=await chromium.launch({channel:'chrome'});try{
let p={lat:-17.21,lng:134.2},a=await seed(1,1,1,1,p),[m]=a.restaurants,[c]=a.customers,[r]=a.riders
let o=await place(c,m,uuid(),p)
for(let [name,width,path,actor] of [['home',1280,'/'],['mobile',390,'/'],['swagger',1280,'/docs'],['demo',1280,'/demo.html'],['ops',1280,'/ops.html'],['customer',390,'/',c],['restaurant',1280,'/',m],['rider',390,'/',r]]){
let page=await browser.newPage({viewport:{width,height:850}});page.setDefaultTimeout(12000)
let info=out[name]={errors:0,failed:0,http:[]}
page.on('pageerror',()=>info.errors++);page.on('console',x=>{if(x.type()==='error')info.errors++});page.on('response',x=>{if(x.status()>=400)info.http.push(x.status())});page.on('requestfailed',()=>info.failed++)
if(actor)await page.addInitScript(v=>sessionStorage.setItem('tomato',JSON.stringify(v)),{...actor,role:name})
await page.goto(base+path,{waitUntil:'domcontentloaded'});await sleep(1600)
let click=name=>page.getByRole('button',{name,exact:true}).first().click()
if(name==='customer'){await click('Pay now');await page.getByText('Test payment received.').waitFor()}
if(name==='restaurant'){await click('Accept');await click('Ready for pickup');await next(r,o)}
if(name==='rider'){await page.getByRole('button',{name:/Accept #/}).click();await click('Pick up');await page.getByRole('button',{name:'Delivered',exact:true}).waitFor()}
info.overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);if(name==='swagger')info.operations=await page.locator('.opblock').count()
if(['home','mobile','rider','restaurant'].includes(name))await page.screenshot({path:name+'.png',mask:[page.locator('input')]})
if(name==='rider'){await click('Delivered');await sleep(750)}
save();await page.close()}
out.final=(await request(ord(o),c)).body.status;save()
}finally{await browser.close()}

