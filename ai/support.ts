import type {OrderStatus,PublicOrder,TrackingPayload} from '../backend/src/types.js';
type Intent='tracking'|'delay';
export type DelayReason='DISPATCH_RETRYING'|'PICKUP_OVERDUE'|'ORDER_CANCELLED'|'DELIVERED'|'PAYMENT_PENDING'|'RESTAURANT_ACCEPTANCE_PENDING'|'FOOD_PREPARATION'|'RIDER_ASSIGNMENT_PENDING'|'RIDER_LOCATION_STALE'|'AWAITING_PICKUP'|'IN_TRANSIT'|'UNKNOWN';
type OrderFacts={ready_at?:Date|null;assigned_at?:Date|null;alert?:boolean}&Pick<PublicOrder,'id'|'status'|'payment_status'|'rider_id'>;
type TrackingFacts=Pick<TrackingPayload,'eta_seconds'|'rider_online'>;
export interface FactContext{order:OrderFacts;tracking:TrackingFacts}
export interface AIConfig{apiKey?:string;baseUrl?:string;model?:string}
export function classifyDelay(order:Partial<OrderFacts>&Pick<OrderFacts,'status'|'payment_status'|'rider_id'>,tracking:Pick<TrackingFacts,'rider_online'>):DelayReason{
 if(order.status==='CANCELLED')return 'ORDER_CANCELLED';
 if(order.status==='DELIVERED')return 'DELIVERED';
 if(order.payment_status!=='PAID')return 'PAYMENT_PENDING';
 if(order.status==='PLACED')return 'RESTAURANT_ACCEPTANCE_PENDING';
 if(order.status==='ACCEPTED')return 'FOOD_PREPARATION';
 if(order.status==='READY'&&!order.rider_id&&order.alert)return 'DISPATCH_RETRYING';
 if(order.status==='READY'&&!order.rider_id)return 'RIDER_ASSIGNMENT_PENDING';
 if(tracking.rider_online===false)return 'RIDER_LOCATION_STALE';
 if(order.status==='READY'&&order.assigned_at&&Date.now()-order.assigned_at.getTime()>600000)return 'PICKUP_OVERDUE';
 if(order.status==='READY')return 'AWAITING_PICKUP';
 if(order.status==='PICKED_UP')return 'IN_TRANSIT';
 return 'UNKNOWN';
}
const reasons:Record<DelayReason,string>={
 DISPATCH_RETRYING:'Repeated dispatch attempts have raised an active alert.',PICKUP_OVERDUE:'More than ten minutes have passed since assignment without recorded pickup.',
 ORDER_CANCELLED:'The order was cancelled.',DELIVERED:'The order has been delivered.',
 PAYMENT_PENDING:'Payment confirmation is pending.',RESTAURANT_ACCEPTANCE_PENDING:'The restaurant has not accepted the order yet.',
 FOOD_PREPARATION:'The restaurant is preparing the food.',RIDER_ASSIGNMENT_PENDING:'The food is ready, but a rider has not accepted an offer yet.',
 RIDER_LOCATION_STALE:'The assigned rider has not sent a fresh location; the precise cause of the delay is unknown.',
 AWAITING_PICKUP:'A rider has accepted the order, but pickup has not been recorded.',IN_TRANSIT:'Pickup is recorded and the delivery is in transit.',
 UNKNOWN:'There is not enough recorded information to identify a cause.'
};
async function chooseIntent(question:string,config:AIConfig):Promise<Intent>{
 const local:Intent=/late|delay|taking.*long|slow|why/i.test(question)?'delay':'tracking';
 if(!config.apiKey||!config.model)return local;
 try{
  const resp=await fetch((config.baseUrl??'https://api.openai.com/v1').replace(/\/$/,'')+'/chat/completions',{
   method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.apiKey},signal:AbortSignal.timeout(2500),
   body:JSON.stringify({model:config.model,messages:[{role:'system',content:'Classify only: call get_order_context with intent tracking or delay. Do not produce an answer or use any other tool.'},{role:'user',content:question}],
    tools:[{type:'function',function:{name:'get_order_context',description:'Request authorized order facts',parameters:{type:'object',properties:{intent:{type:'string',enum:['tracking','delay']}},required:['intent'],additionalProperties:false}}}],
    tool_choice:{type:'function',function:{name:'get_order_context'}}})
  });
  if(!resp.ok)return local;
  const data=await resp.json() as {choices?:{message?:{tool_calls?:{function?:{name:string;arguments:string}}[]}}[]};
  const call=data.choices?.[0]?.message?.tool_calls?.[0]?.function;
  if(call?.name!=='get_order_context')return local;
  const {intent}=JSON.parse(call.arguments) as {intent?:Intent};return intent==='tracking'||intent==='delay'?intent:local;
 }catch{return local;}
}
export async function answerSupport({question,tool,config}:{question:string;tool:(name:'get_order_context')=>Promise<FactContext>;config:AIConfig}){
 const intent=await chooseIntent(question,config);
 const {order,tracking}=await tool('get_order_context');
 const delay_reason=classifyDelay(order,tracking);
 const terminal=order.status==='CANCELLED'||order.status==='DELIVERED';
 const eta=terminal?'Live tracking has ended.':tracking.eta_seconds==null?'No reliable ETA is available yet.':`Estimated remaining time: ${Math.ceil(tracking.eta_seconds/60)} minute(s).`;
 const answer=intent==='delay'
  ?`${reasons[delay_reason]} Current status: ${order.status}. ${eta} No unverified cause is inferred.`
  :`Your order status is ${order.status}. ${reasons[delay_reason]} ${eta}`;
 return {answer,intent,delay_reason,order_id:order.id,status:order.status,eta_seconds:terminal?null:tracking.eta_seconds,grounded:true,tool_calls:[{name:'get_order_context',order_id:order.id}]};
}
