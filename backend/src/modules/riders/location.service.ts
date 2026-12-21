import { redis,redisOp } from '../../db/index.js';
import { env } from '../../config/env.js';
import type {Location} from '../../types.js';
const GEO='{tomato:riders}:geo',SEEN='{tomato:riders}:seen',LOC='{tomato:riders}:location';
const WRITE_LUA=`
local previous=redis.call('ZSCORE',KEYS[2],ARGV[1])
if previous and tonumber(previous)>tonumber(ARGV[4]) then return 0 end
redis.call('GEOADD',KEYS[1],ARGV[2],ARGV[3],ARGV[1])
redis.call('ZADD',KEYS[2],ARGV[4],ARGV[1])
redis.call('HSET',KEYS[3],ARGV[1],ARGV[5])
redis.call('PUBLISH','rider:'..ARGV[1],ARGV[5])
return 1
`;
const PRUNE_LUA=`
local ids=redis.call('ZRANGEBYSCORE',KEYS[2],'-inf',ARGV[1],'LIMIT',0,ARGV[2])
for _,id in ipairs(ids) do
 redis.call('ZREM',KEYS[1],id)
 redis.call('ZREM',KEYS[2],id)
 redis.call('HDEL',KEYS[3],id)
end
return #ids
`;
const cutoff=()=>Date.now()-env.RIDER_OFFLINE_SECONDS*1000;
export async function pruneStale(batch=500,maxBatches=10):Promise<number>{
 let total=0;
 for(let i=0;i<maxBatches;i++){
  const n=Number(await redisOp(()=>redis.eval(PRUNE_LUA,{keys:[GEO,SEEN,LOC],arguments:[String(cutoff()),String(batch)]})));
  total+=n;if(n<batch)break;
 }return total;
}
export async function writeLocation(id:string,lat:number,lng:number):Promise<Location>{
 const timestamp=Date.now();
 const data={rider_id:id,lat,lng,timestamp};
 await redisOp(()=>redis.eval(WRITE_LUA,{keys:[GEO,SEEN,LOC],arguments:[id,String(lng),String(lat),String(timestamp),JSON.stringify(data)]}));
 return data;
}
export async function getLocation(id:string):Promise<Location|null>{
 const v=await redisOp(()=>redis.hGet(LOC,id));
 if(!v)return null;const loc=JSON.parse(v) as Location;
 return loc.timestamp>cutoff()?loc:null;
}
export async function isOnline(id:string){
 const t=await redisOp(()=>redis.zScore(SEEN,id));
 return t!==null&&t>cutoff();
}
export interface Candidate{id:string;distance_km:number}
export async function nearestOnline(lat:number,lng:number,radius=env.DISPATCH_RADIUS_KM,limit=500):Promise<Candidate[]>{
 // Atomically remove stale members so they cannot consume GEOSEARCH's candidate limit.
 await pruneStale(500,10);
 const entries=await redisOp(()=>redis.sendCommand(['GEOSEARCH',GEO,'FROMLONLAT',String(lng),String(lat),'BYRADIUS',String(radius),'km','ASC','COUNT',String(limit),'WITHDIST'])) as unknown as [string,string][];
 if(!entries.length)return [];
 const ids=entries.map(x=>String(x[0]));
 const times=await redisOp(()=>redis.sendCommand(['ZMSCORE',SEEN,...ids])) as unknown as (string|null)[];
 return entries.filter((_,i)=>times[i]!=null&&Number(times[i])>cutoff()).map(x=>({id:String(x[0]),distance_km:Number(x[1])}));
}
