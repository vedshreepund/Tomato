import type {Point,TrackingPayload} from '../backend/src/types.js';
declare const L:typeof import('leaflet');
function mapAt(host:HTMLElement,p:Point){
 host.className='geo';
 const map=L.map(host,{scrollWheelZoom:false}).setView(p,14);
 L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
  maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
 }).addTo(map);
 return map;
}
export function picker(parent:HTMLElement,lat:HTMLInputElement,lng:HTMLInputElement){
 const panel=document.createElement('details'),title=document.createElement('summary'),host=document.createElement('div');
 title.textContent='Choose a delivery pin';panel.append(title,host);parent.append(panel);
 let map:import('leaflet').Map|undefined;
 panel.ontoggle=()=>{
  if(!panel.open)return;
  if(map){map.invalidateSize();return}
  const start=lat.value&&lng.value?{lat:+lat.value,lng:+lng.value}:{lat:19.8762,lng:75.3433};
  map=mapAt(host,start);
  const pin=L.marker(start,{draggable:true,title:'Delivery pin'}).addTo(map);
  function select(p:Point){
   pin.setLatLng(p);lat.value=p.lat.toFixed(6);lng.value=p.lng.toFixed(6);
  }
  map.on('click',e=>select(e.latlng.wrap()));
  pin.on('dragend',()=>select(pin.getLatLng().wrap()));
  const center=document.createElement('button');center.type='button';center.textContent='Use map center';
  center.onclick=()=>select(map!.getCenter().wrap());panel.append(center);
  for(const input of [lat,lng])input.addEventListener('change',()=>{
   if(lat.value&&lng.value){
    const p={lat:+lat.value,lng:+lng.value};pin.setLatLng(p);map!.panTo(p);
   }
  });
 };
}
export function liveMap(host:HTMLElement){
 let map:import('leaflet').Map|undefined,rider:import('leaflet').Marker|undefined;
 return (t:TrackingPayload)=>{
  if(!map){
   map=mapAt(host,t.delivery);
   L.marker(t.pickup).addTo(map).bindPopup('Pickup');
   L.marker(t.delivery).addTo(map).bindPopup('Delivery');
   map.fitBounds(L.latLngBounds([t.pickup,t.delivery,...(t.rider_location?[t.rider_location]:[])]),{padding:[25,25],maxZoom:16});
  }
  if(t.rider_location){
   rider??=L.marker(t.rider_location,{title:'Rider'}).addTo(map).bindTooltip('Rider',{permanent:true});
   rider.setLatLng(t.rider_location);
   if(!map.getBounds().contains(t.rider_location))map.panTo(t.rider_location);
  }else{rider?.remove();rider=undefined}
 };
}
