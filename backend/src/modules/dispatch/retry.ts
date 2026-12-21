// count is the consecutive failure number, starting at one.
export const retryDelay=(count:number)=>Math.min(60,2**Math.min(Math.max(1,count),6));
