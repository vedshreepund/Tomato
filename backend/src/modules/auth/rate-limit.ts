import { redis,redisOp } from '../../db/index.js';
import { ApiError } from '../../middleware/http.js';
import type {Request,Response,NextFunction} from 'express';
const LUA="local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]); end; return n";
export function rateLimit(name:string,limit:number,seconds:number,by:'ip'|'actor'='ip'){
 return async(req:Request,res:Response,next:NextFunction)=>{
  try{
   const identity=by==='actor'?req.actor.id:(req.ip??req.socket.remoteAddress??'unknown');
   const count=Number(await redisOp(()=>redis.eval(LUA,{keys:['rl:'+name+':'+identity],arguments:[String(seconds)]})));
   res.set({'X-RateLimit-Limit':String(limit),'X-RateLimit-Remaining':String(Math.max(0,limit-count))});
   if(count>limit){res.set('Retry-After',String(seconds));return next(new ApiError(429,'RATE_LIMITED','Try again later'));}
   next();
  }catch{next(new ApiError(503,'RATE_LIMIT_UNAVAILABLE','Try again later'));}
 };
}
