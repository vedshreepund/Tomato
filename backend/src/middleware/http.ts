import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { ZodError,z } from 'zod';
import type { Request,Response,NextFunction } from 'express';
import { env } from '../config/env.js';
import type {Role,Actor} from '../types.js';
import { log } from '../observability/log.js';
export class ApiError extends Error{
 constructor(public status:number,public code:string,message:string,public details?:unknown){super(message);}
}
export function fail(status:number,code:string,message:string,details?:unknown):never{throw new ApiError(status,code,message,details);}
export const uuid=z.string().uuid().transform(v=>v.toLowerCase());
export const idParam=(req:Request,name='id')=>uuid.parse(req.params[name]);
export const signToken=(id:string,role:Role)=>jwt.sign({role},env.JWT_SECRET,{subject:id,algorithm:'HS256',expiresIn:'24h',issuer:'tomato',audience:'tomato-api'});
export function auth(req:Request,_res:Response,next:NextFunction){
 try{
  const token=req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if(!token)fail(401,'UNAUTHENTICATED','Bearer token required');
  const p=jwt.verify(token,env.JWT_SECRET,{algorithms:['HS256'],issuer:'tomato',audience:'tomato-api'});
  if(typeof p==='string')fail(401,'UNAUTHENTICATED','Invalid claims');
  req.actor={expires:(p.exp??0)*1000,id:uuid.parse(p.sub),role:z.enum(['customer','restaurant','rider','admin']).parse(p.role)};
  next();
 }catch(e){next(e instanceof ApiError?e:new ApiError(401,'UNAUTHENTICATED','Invalid or expired token'));}
}
export const allow=(...roles:Role[])=>(req:Request,_res:Response,next:NextFunction)=>roles.includes(req.actor.role)?next():next(new ApiError(403,'FORBIDDEN','Role not authorized'));
export function owner(actor:Actor,id:string){if(actor.role!=='admin'&&actor.id!==id)fail(403,'FORBIDDEN','Resource belongs to another actor');}
export function requestId(req:Request,res:Response,next:NextFunction){req.requestId=randomUUID();res.setHeader('X-Request-Id',req.requestId);next();}
export function errorHandler(input:unknown,req:Request,res:Response,next:NextFunction){
 if(res.headersSent)return next(input);
 let err=input;
 if(err instanceof ZodError)err=new ApiError(400,'VALIDATION_ERROR','Invalid request',err.issues);
 const known=err as {type?:string;code?:string;status?:number;message?:string};
 if(known?.type==='entity.parse.failed')err=new ApiError(400,'INVALID_JSON','Malformed JSON');
 if(known?.type==='entity.too.large')err=new ApiError(413,'PAYLOAD_TOO_LARGE','Request too large');
 if(known?.code==='22P02')err=new ApiError(400,'VALIDATION_ERROR','Invalid identifier');
 if(known?.code==='23505')err=new ApiError(409,'CONFLICT','Resource already exists');
 if(known?.code==='23503')err=new ApiError(400,'INVALID_REFERENCE','Referenced resource does not exist');
 if(/Redis unavailable|Redis command timed out/i.test(known?.message??''))err=new ApiError(503,'REDIS_UNAVAILABLE','Location service temporarily unavailable');
 if(['55P03','57014'].includes(known?.code??''))err=new ApiError(503,'DATABASE_BUSY','Database temporarily unavailable');
 const e=err instanceof ApiError?err:new ApiError(500,'INTERNAL_ERROR','Internal server error');
 if(e.status>=500)log('error','request_failed',{request_id:req.requestId,error:known?.message??String(input),status:e.status});
 res.status(e.status).json({error:{code:e.code,message:e.message,...(e.details?{details:e.details}:{}),request_id:req.requestId}});
}
