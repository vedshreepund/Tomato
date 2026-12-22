import bcrypt from 'bcryptjs';
import {z} from 'zod';
import {env} from '../backend/src/config/env.js';
import {pool,tx} from '../backend/src/db/index.js';
import {seedMenu} from '../backend/src/modules/menu/menu.service.js';

if(env.NODE_ENV!=='evaluation'||env.ENABLE_EVAL!=='true')throw Error('Only available for evaluation');
const adminPassword=z.string().min(16).max(72).parse(process.env.DEMO_ADMIN_PASSWORD);
try{
 await tx(async c=>{
  for(const role of ['admin','restaurant','rider','customer']){
   const email=role+'@tomato.example';
   const hash=await bcrypt.hash(role==='admin'?adminPassword:'TomatoDemo2026!',12);
   const {rows:[actor]}=await c.query('INSERT INTO actors(role,email,password_hash) VALUES($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id',[role,email,hash]);
   if(!actor){
    const {rows:[existing]}=await c.query('SELECT role,password_hash FROM actors WHERE email=$1',[email]);
    if(existing.role!==role||!await bcrypt.compare(role==='admin'?adminPassword:'TomatoDemo2026!',existing.password_hash))throw Error('Existing demo account conflict: '+role);
    continue;
   }
   if(role==='restaurant'){
    await c.query("INSERT INTO restaurants(id,name,address,lat,lng) VALUES($1,'Tomato Kitchen','Market Road, Aurangabad',19.8762,75.3433)",[actor.id]);
    await seedMenu(c,actor.id);
   }
   if(role==='rider')await c.query('INSERT INTO riders(id,capacity) VALUES($1,2)',[actor.id]);
  }
 });
 console.log('Evaluation accounts ready');
}finally{await pool.end()}
