import test from 'node:test';
import assert from 'node:assert/strict';
import {answerSupport} from '../../ai/support.js';

test('provider selects intent while the authorized tool supplies all order facts',async t=>{
 const requests:{url:string;init?:RequestInit}[]=[];
 const fetchMock=t.mock.method(globalThis,'fetch',async(url:string,init?:RequestInit)=>{
  requests.push({url,init});
  return Response.json({choices:[{message:{content:'Delivered',tool_calls:[{
   function:{name:'get_order_context',arguments:'{"intent":"delay"}'}
  }]}}]});
 });
 const input:Parameters<typeof answerSupport>[0]={
  config:{baseUrl:'https://provider.invalid/v1/',model:'test',apiKey:'test-key'},
  question:'Where is it?',
  tool:async()=>({order:{id:'private-id',status:'PLACED',payment_status:'PAID',rider_id:null},tracking:{eta_seconds:null,rider_online:false}})
 };
 const result=await answerSupport(input);
 assert.equal(result.intent,'delay');
 assert.equal(result.status,'PLACED');
 assert.doesNotMatch(result.answer,/delivered/i);
 assert.equal(requests[0].url,'https://provider.invalid/v1/chat/completions');
 assert.equal(new Headers(requests[0].init?.headers).get('Authorization'),'Bearer test-key');
 const body=String(requests[0].init?.body);
 assert.doesNotMatch(body,/private-id/);
 assert.equal(JSON.parse(body).tool_choice.function.name,'get_order_context');
 fetchMock.mock.mockImplementation(async()=>new Response(null,{status:503}));
 assert.equal((await answerSupport(input)).intent,'tracking');
 fetchMock.mock.mockImplementation(async()=>{throw Error('offline')});
 assert.equal((await answerSupport(input)).status,'PLACED');
});
