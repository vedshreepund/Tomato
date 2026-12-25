import fs from 'node:fs';import tls from 'node:tls'
let host='3-110-155-2.sslip.io',base='https://'+host,out={time:new Date,urls:{}}
let t=tls.connect(443,host,{servername:host},()=>{out.tls=[t.remoteAddress,t.authorized,t.getPeerCertificate().valid_to];t.end()});t.setTimeout(8000,()=>t.destroy())
for(let p of ['http://'+host+'/', '/', '/docs','/openapi.json','/health','/favicon.ico','/ready?workers=1','/ready','/metrics','/ops.html','/demo.html','/api/config','/styles.css','/dashboard.js','/maps.js','/app.js','/ops.js','/docs-init.js','/docs-assets/swagger-ui.css','/docs-assets/swagger-ui-bundle.js','https://api.github.com/repos/vedshreepund/Tomato/actions/runs?per_page=1']){
let start=Date.now(),r=await fetch(p.startsWith('/')?base+p:p,{redirect:'manual',signal:AbortSignal.timeout(12000)}),s=await r.text();out.urls[p]=[r.status,Date.now()-start,s.length,r.headers.get('location')]
if(p.includes('github')&&r.ok){let x=JSON.parse(s).workflow_runs[0];out.ci=[x.head_sha,x.conclusion]}
if(p.includes('openapi'))out.specEqual=JSON.stringify(JSON.parse(s))===JSON.stringify(JSON.parse(fs.readFileSync('../../backend/src/openapi.json')))
}fs.writeFileSync('public.json',JSON.stringify(out));console.log(out)

