import bcrypt from 'bcryptjs';
import { pool } from '../backend/src/db/index.js';
import { z } from 'zod';
try{
 const email=z.string().email().parse(process.env.ADMIN_EMAIL).toLowerCase();
 const password=z.string().min(12).max(72).parse(process.env.ADMIN_PASSWORD);
 const hash=await bcrypt.hash(password,12);
 const {rows:[a]}=await pool.query("INSERT INTO actors(role,email,password_hash) VALUES('admin',$1,$2) RETURNING id",[email,hash]);
 console.log('Admin created',a.id);
}finally{await pool.end();}
