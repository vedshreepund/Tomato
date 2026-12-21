import pg from 'pg';
import { readFile,readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { env } from '../config/env.js';
import { log } from '../observability/log.js';
const folder=new URL('./migrations/',import.meta.url);
// Separate migration connection: application queries remain short and bounded.
const c=new pg.Client({connectionString:env.DATABASE_URL,connectionTimeoutMillis:5000,statement_timeout:60000,lock_timeout:10000,query_timeout:65000});
await c.connect();
try{
 await c.query('SELECT pg_advisory_lock(673109)');
 await c.query('CREATE TABLE IF NOT EXISTS schema_migrations(version text PRIMARY KEY,checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
 const files=(await readdir(folder)).filter(x=>/^\d+_.+\.sql$/.test(x)).sort();
 for(const file of files){
  const sql=await readFile(new URL(file,folder),'utf8'), checksum=createHash('sha256').update(sql).digest('hex');
  const {rows:[old]}=await c.query<{checksum:string}>('SELECT checksum FROM schema_migrations WHERE version=$1',[file]);
  if(old){if(old.checksum!==checksum)throw Error('Migration checksum mismatch: '+file);continue;}
  try{
   await c.query('BEGIN');await c.query(sql);
   await c.query('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[file,checksum]);
   await c.query('COMMIT');log('info','migration_applied',{file});
  }catch(e){await c.query('ROLLBACK');throw e;}
 }
}finally{await c.query('SELECT pg_advisory_unlock(673109)').catch(()=>{});await c.end();}
