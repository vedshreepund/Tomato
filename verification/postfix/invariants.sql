begin read only;
select now(),kind,now()-last_poll from worker_health;
with s as (select * from orders where created_at between $$2026-12-25 08:20:20+00$$ and $$2026-12-25 08:22:35+00$$ and drop_lat between 24.21 and 24.23)
select count(*),count(delivered_at),count(distinct assigned_rider_id),percentile_disc(array[.5,.95,.99,1]) within group(order by extract(epoch from assigned_at-ready_at)*1000),count(*) filter(where (select count(*) from payment_events p where p.order_id=s.id and disposition=$$APPLIED$$)<>1) from s;
with movements as (select rider_id,created_at t,1 d from offers union all select rider_id,case when f.status=$$ACCEPTED$$ then o.delivered_at else f.resolved_at end,-1 from offers f join orders o on o.id=f.order_id where f.created_at>$$2026-12-25 08:20:20+00$$), loads as(select rider_id,sum(d) over(partition by rider_id order by t) n from movements where t between $$2026-12-25 08:20:20+00$$ and $$2026-12-25 08:22:35+00$$) select max(n),count(*) filter(where n>capacity) from loads join riders on riders.id=rider_id;
select count(*)-count(distinct order_id) from offers where status=$$ACCEPTED$$;
select count(*)-count(distinct order_id) from payment_events where disposition=$$APPLIED$$;
select count(*)-count(distinct event_id) from refund_requests;
select count(*)-count(distinct event_id) from refund_receipts;
commit;
