import { Router } from 'express';
import { z } from 'zod';
import { tx } from '../../db/index.js';
import { signToken } from '../../middleware/http.js';
import { coords } from '../orders/order.service.js';
import { writeLocation } from '../riders/location.service.js';
import { seedMenu } from '../menu/menu.service.js';
import type {Role} from '../../types.js';
export const evalRoutes=Router();
const spec=z.object({riders:z.number().int().min(0).max(500),restaurants:z.number().int().min(0).max(500),customers:z.number().int().min(0).max(500),near:coords,rider_capacity:z.number().int().min(1).max(20).default(2)});
type SeedActor={id:string;token:string};
evalRoutes.post('/actors',async(req,res)=>{
 const d=spec.parse(req.body);
 const result=await tx(async c=>{
  const out:{riders:(SeedActor&{capacity:number})[];restaurants:SeedActor[];customers:SeedActor[]}={riders:[],restaurants:[],customers:[]};
  const pairs:[Role,number][]=[['rider',d.riders],['restaurant',d.restaurants],['customer',d.customers]];
  for(const [role,count] of pairs){
   if(!count)continue;
   const {rows}=await c.query<{id:string}>('INSERT INTO actors(role) SELECT $1 FROM generate_series(1,$2::integer) RETURNING id',[role,count]);
   for(const a of rows){
    const actor={id:a.id,token:signToken(a.id,role)};
    if(role==='rider'){
     await c.query('INSERT INTO riders(id,capacity) VALUES($1,$2)',[a.id,d.rider_capacity]);out.riders.push({...actor,capacity:d.rider_capacity});
    }else if(role==='restaurant'){
     await c.query('INSERT INTO restaurants(id,lat,lng,name,address) VALUES($1,$2,$3,$4,$5)',[a.id,d.near.lat,d.near.lng,'Tomato Kitchen '+a.id.slice(0,6),'Market Road']);await seedMenu(c,a.id);out.restaurants.push(actor);
    }else out.customers.push(actor);
   }
  }
  return out;
 });
 await Promise.all(result.riders.map(a=>writeLocation(a.id,d.near.lat,d.near.lng)));
 res.status(201).json(result);
});
