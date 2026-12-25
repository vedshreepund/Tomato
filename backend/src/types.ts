export type Role='customer'|'restaurant'|'rider'|'admin';
export type OrderStatus='PLACED'|'ACCEPTED'|'READY'|'PICKED_UP'|'DELIVERED'|'CANCELLED';
export type RefundStatus='NONE'|'REQUIRED'|'REFUNDED';
export interface Actor {expires?:number;id:string;role:Role}
export interface Point{lat:number;lng:number}
export interface Location extends Point{rider_id:string;timestamp:number}
export interface OrderItem{menu_item_id:string;sku:string;name:string;quantity:number;unit_price_minor:number}
export interface OrderRow{version?:number;
 id:string;customer_id:string;restaurant_id:string;status:OrderStatus;payment_status:'PENDING'|'PAID';refund_status:RefundStatus;
 total:string|number;items:OrderItem[];pickup_lat:number;pickup_lng:number;drop_lat:number;drop_lng:number;
 assigned_rider_id:string|null;assigned_at:Date|null;ready_at:Date|null;picked_up_at:Date|null;delivered_at:Date|null;
 idempotency_key:string;request_hash:string;created_at:Date;updated_at:Date;
}
export interface PublicOrder{
 id:string;customer_id:string;restaurant_id:string;status:OrderStatus;total:number;payment_status:'PENDING'|'PAID';refund_status:RefundStatus;
 rider_id:string|null;assigned_rider_id:string|null;items:OrderItem[];pickup:Point;delivery:Point;
 created_at:Date;updated_at:Date;assigned_at?:Date|null;ready_at:Date|null;picked_up_at:Date|null;delivered_at:Date|null;
}
export type TrackingPayload=Omit<PublicOrder,'items'> & {version?:number;rider_location:Point & {timestamp:number}|null;rider_online:boolean;eta_seconds:number|null;eta_method:'distance_estimate';timestamp:number};
export interface RiderRow{id:string;capacity:number;active_load:number;reserved_load:number}
export interface OfferRow{id:string;order_id:string;rider_id:string;status:'PENDING'|'ACCEPTED'|'EXPIRED'|'CANCELLED';expires_at:Date;expired?:boolean}
export type JobKind='DISPATCH'|'EXPIRE';
export type Queue='jobs'|'notification_jobs';
export interface JobPayload{offer_id?:string;search_limit?:number;retry_count?:number}
export interface JobRow{id:string;kind?:JobKind;order_id:string;payload:JobPayload;lease_token:string;attempts:number}
export interface MenuRow{description?:string|null;category?:string|null;id:string;restaurant_id:string;sku:string;name:string;price_minor:string|number;active:boolean}
export const terminal=(s:OrderStatus)=>s==='DELIVERED'||s==='CANCELLED';
declare global { namespace Express {interface Request{actor:Actor;requestId:string}} }
