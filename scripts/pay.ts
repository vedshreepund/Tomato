import { createHmac,randomUUID } from 'node:crypto';
const [order_id,amount]=process.argv.slice(2);
const secret=process.env.PAYMENT_WEBHOOK_SECRET;
if(!order_id||!amount||!secret){console.error('Usage: set PAYMENT_WEBHOOK_SECRET then node dist/scripts/pay.js ORDER_ID AMOUNT');process.exit(1);}
const raw=JSON.stringify({id:randomUUID(),type:'payment.succeeded',data:{order_id,amount:Number(amount)}});
const t=Math.floor(Date.now()/1000);const sig=createHmac('sha256',secret).update(t+'.'+raw).digest('hex');
const res=await fetch((process.env.API_BASE??'http://localhost:3000')+'/api/payments/webhook',{method:'POST',headers:{'Content-Type':'application/json','X-Signature':`t=${t},v1=${sig}`},body:raw});
console.log(res.status,await res.text());if(!res.ok)process.exitCode=1;
