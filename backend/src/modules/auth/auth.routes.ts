import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool,tx } from '../../db/index.js';
import { auth,allow,fail,signToken } from '../../middleware/http.js';
import type {Role} from '../../types.js';
export const authRoutes=Router();
const credentials=z.object({email:z.string().email().max(200).transform(v=>v.toLowerCase()),password:z.string().min(8).refine(p=>Buffer.byteLength(p,'utf8')<=72,'Password exceeds bcrypt byte limit')});
const provision=credentials.extend({name:z.string().trim().max(120).optional(),address:z.string().trim().max(500).optional(),role:z.enum(['customer','restaurant','rider']),lat:z.number().min(-85.05112878).max(85.05112878).optional(),lng:z.number().min(-180).max(180).optional(),capacity:z.number().int().min(1).max(20).default(2)});
type CreateInput=z.infer<typeof credentials>&{role:Role;name?:string;address?:string;lat?:number;lng?:number;capacity?:number};
async function create(data:CreateInput){
 const hash=await bcrypt.hash(data.password,12);
 return tx(async c=>{
  const {rows:[a]}=await c.query<{id:string;role:Role}>('INSERT INTO actors(role,email,password_hash) VALUES($1,$2,$3) RETURNING id,role',[data.role,data.email,hash]);
  if(a.role==='restaurant'){
   if(data.lat==null||data.lng==null)fail(400,'LOCATION_REQUIRED','Restaurant coordinates required');
   await c.query('INSERT INTO restaurants(id,lat,lng,name,address) VALUES($1,$2,$3,$4,$5)',[a.id,data.lat,data.lng,data.name,data.address]);
  }
  if(a.role==='rider')await c.query('INSERT INTO riders(id,capacity) VALUES($1,$2)',[a.id,data.capacity??2]);
  return {...a,token:signToken(a.id,a.role)};
 });
}
authRoutes.post('/register',async(req,res)=>{res.status(201).json(await create({...credentials.parse(req.body),role:'customer'}));});
authRoutes.post('/login',async(req,res)=>{
 const d=credentials.parse(req.body);
 const {rows:[a]}=await pool.query<{id:string;role:Role;password_hash:string|null}>('SELECT * FROM actors WHERE email=$1',[d.email]);
 if(!a?.password_hash||!await bcrypt.compare(d.password,a.password_hash))fail(401,'BAD_CREDENTIALS','Invalid email or password');
 res.json({id:a.id,role:a.role,token:signToken(a.id,a.role)});
});
authRoutes.post('/provision',auth,allow('admin'),async(req,res)=>{res.status(201).json(await create(provision.parse(req.body)));});
