export const errorMessage=(e:unknown)=>e instanceof Error?e.message:String(e);
export function log(level:'info'|'warn'|'error',event:string,fields:Record<string,unknown>={}){
 const entry=JSON.stringify({timestamp:new Date().toISOString(),level,event,...fields});
 if(level==='error')console.error(entry);else if(level==='warn')console.warn(entry);else console.log(entry);
}
