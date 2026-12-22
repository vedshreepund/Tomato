import { pool } from '../backend/src/db/index.js';
const c=await pool.connect();
try{
 await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 const {rows:[invariants]}=await c.query(`
 WITH active AS (SELECT assigned_rider_id AS id,count(*) AS n FROM orders WHERE status IN ('READY','PICKED_UP') AND assigned_rider_id IS NOT NULL GROUP BY 1),
 pending AS (SELECT rider_id AS id,count(*) AS n FROM offers WHERE status='PENDING' GROUP BY 1)
 SELECT
 (SELECT count(*)::int FROM riders r LEFT JOIN active a USING(id) LEFT JOIN pending p USING(id)
 WHERE r.active_load<>coalesce(a.n,0) OR r.reserved_load<>coalesce(p.n,0) OR r.active_load+r.reserved_load>r.capacity) AS rider_invariant_violations,
 (SELECT count(*)::int FROM (SELECT order_id FROM offers WHERE status='ACCEPTED' GROUP BY order_id HAVING count(*)>1) s) AS duplicate_accepted_orders,
 (SELECT count(*)::int FROM orders o WHERE o.assigned_rider_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id=o.id AND f.rider_id=o.assigned_rider_id AND f.status='ACCEPTED')) AS assignment_mismatches,
 (SELECT count(*)::int FROM orders WHERE status IN ('ACCEPTED','READY','PICKED_UP','DELIVERED') AND payment_status<>'PAID') AS unpaid_accepted_orders,
 (SELECT count(*)::int FROM payment_events p JOIN orders o ON o.id=p.order_id WHERE o.status='CANCELLED' AND NOT EXISTS(SELECT 1 FROM refund_requests r WHERE r.event_id=p.id)) AS missing_cancelled_payment_refunds,
 (SELECT count(*)::int FROM refund_requests r JOIN orders o ON o.id=r.order_id WHERE r.status='PENDING' AND o.refund_status<>'REQUIRED') AS refund_flag_mismatches,
 (SELECT count(*)::int FROM payment_review) AS payments_for_review,
 (SELECT count(*)::int FROM payment_events p WHERE disposition='REFUND_REQUIRED' AND NOT EXISTS(SELECT 1 FROM refund_requests r WHERE r.event_id=p.id)) AS missing_refunds,
 (SELECT count(*)::int FROM refund_requests r WHERE status='REFUNDED' AND NOT EXISTS(SELECT 1 FROM refund_receipts p WHERE p.event_id=r.event_id)) AS missing_receipts,
 (SELECT count(*)::int FROM orders WHERE status='READY' AND assigned_rider_id IS NULL AND NOT EXISTS(SELECT 1 FROM jobs WHERE order_id=orders.id AND completed_at IS NULL) AND NOT EXISTS(SELECT 1 FROM offers WHERE order_id=orders.id AND status='PENDING')) AS stranded_orders,
 (SELECT count(*)::int FROM orders) AS orders`);
 await c.query('COMMIT');
 console.log(JSON.stringify(invariants,null,2));
 if(Object.entries(invariants).some(([k,v])=>k!=='orders'&&Number(v)>0))process.exitCode=1;
}finally{c.release();await pool.end();}
