import { copyFileSync,cpSync,mkdirSync } from 'node:fs';
mkdirSync('dist/backend/src/db',{recursive:true});
cpSync('backend/src/db/migrations','dist/backend/src/db/migrations',{recursive:true});
copyFileSync('backend/src/openapi.json','dist/backend/src/openapi.json');
mkdirSync('dist/frontend',{recursive:true});
for(const file of ['favicon.svg','demo.html','ops.html','index.html','styles.css'])copyFileSync('frontend/'+file,'dist/frontend/'+file);

mkdirSync('dist/frontend/leaflet',{recursive:true});
for(const file of ['leaflet.js','leaflet.css','images'])cpSync('node_modules/leaflet/dist/'+file,'dist/frontend/leaflet/'+file,{recursive:true});
copyFileSync('node_modules/leaflet/LICENSE','dist/frontend/leaflet/LICENSE');
mkdirSync('dist/scripts',{recursive:true});
copyFileSync('scripts/start-all','dist/scripts/start-all');
