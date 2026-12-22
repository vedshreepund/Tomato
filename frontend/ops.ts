const summary=document.querySelector('p')!,table=document.querySelector('tbody')!;
document.querySelector('form')!.onsubmit=async event=>{
 event.preventDefault();table.replaceChildren();summary.textContent='Loading…';
 try{
  const response=await fetch('/api/ops/summary',{headers:{Authorization:'Bearer '+document.querySelector('input')!.value},cache:'no-store'});
  if(!response.ok)throw Error(String(response.status));
  const data=await response.json() as {alerts:string;reviews:string;refunds:string;zones:{x:number;y:number;waiting:string;oldest:string;surge:boolean}[]};
  summary.textContent=data.alerts+' open alerts · '+data.reviews+' payment reviews · '+data.refunds+' pending refunds';
  for(const zone of data.zones){
   const row=document.createElement('tr');
   for(const value of [zone.x+', '+zone.y,zone.waiting,new Date(zone.oldest).toLocaleString(),zone.surge?'Surge':'Normal']){
    const cell=document.createElement('td');cell.textContent=value;row.append(cell);
   }
   table.append(row);
  }
 }catch{summary.textContent='Unable to load the dashboard. Check your admin token and connection.';}
};
