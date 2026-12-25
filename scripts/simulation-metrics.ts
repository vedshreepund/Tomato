import type {ClientOrder} from './client.js';

export function assignmentMs(order:Pick<ClientOrder,'ready_at'|'assigned_at'>){
 const elapsed=Date.parse(order.assigned_at??'')-Date.parse(order.ready_at??'');
 if(!Number.isFinite(elapsed)||elapsed<0)throw Error('Invalid server assignment timestamps');
 return elapsed;
}

export function claimOffer(owned:Set<string>,seen:Set<string>,offer:{order_id:string;offer_id:string}){
 if(!owned.has(offer.order_id)||seen.has(offer.offer_id))return false;
 seen.add(offer.offer_id);
 return true;
}

export function percentiles(samples:number[]){
 const sorted=[...samples].sort((a,b)=>a-b);
 const at=(q:number)=>sorted[Math.ceil(q*sorted.length)-1]??null;
 return {p50:at(.5),p95:at(.95),p99:at(.99),max:at(1)};
}
