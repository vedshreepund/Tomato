// Run from the repository root. AWS credentials come from the AWS CLI profile.
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync,existsSync,readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {isIPv4} from 'node:net';
import {parseEnv} from 'node:util';
const region='ap-southeast-1',name='tomato-evaluation',mode=process.argv[2];
const secret=()=>randomBytes(36).toString('hex');
function run(exe,args,input){
 const r=spawnSync(exe,args,{encoding:'utf8',input,windowsHide:true,maxBuffer:8*1024*1024});
 if(r.status!==0)throw Error(exe+' failed: '+(r.error?.message||r.stderr.slice(-550)));
 return r.stdout.trim();
}
function aws(...args){
 return JSON.parse(run('aws',['lightsail',...args,'--region',region,'--output','json','--no-cli-pager']));
}
const instance=()=>aws('get-instance','--instance-name',name).instance;
const env=parseEnv(readFileSync('.env','utf8'));
if(mode==='create'){
 const bundle=process.argv[3];
 if(!['small_3_0','medium_3_0'].includes(bundle))throw Error('Specify the approved Lightsail bundle');
 if(aws('get-instances').instances.some(i=>i.name===name))throw Error('Instance already exists');
 aws('create-instances','--instance-names',name,'--availability-zone',region+'a','--blueprint-id','ubuntu_24_04','--bundle-id',bundle,'--ip-address-type','ipv4','--tags','key=Project,value=TomatoEvaluation');
 console.log('Created Lightsail instance request. Run deploy when ready.');
}else if(['deploy','audit','status'].includes(mode)){
 const vm=instance();
 if(!vm.tags.some(t=>t.key==='Project'&&t.value==='TomatoEvaluation'))throw Error('Unexpected deployment target');
 const ip=vm.publicIpAddress;
 if(vm.state.name!=='running'||!isIPv4(ip))throw Error('Instance is not ready yet');
 const host=process.env.PUBLIC_HOST||ip.replaceAll('.','-')+'.sslip.io';
 if(!/^[a-zA-Z0-9.-]+$/.test(host))throw Error('Invalid hostname');
 const url='https://'+host;
 console.log(url);
 if(mode==='status')process.exit(0);
 const client=(await (await fetch('https://checkip.amazonaws.com')).text()).trim();
 if(!isIPv4(client))throw Error('IPv4 required for the SSH allowlist');
 const ports=[80,443,22].map(port=>({fromPort:port,toPort:port,protocol:'tcp',cidrs:[port===22?client+'/32':'0.0.0.0/0']}));
 const dir=mkdtempSync(join(tmpdir(),'tomato-'));
 try{
  const rules=join(dir,'ports.json');
  writeFileSync(rules,JSON.stringify(ports));
  aws('put-instance-public-ports','--instance-name',name,'--port-infos','file://'+rules);
  const {accessDetails:d}=aws('get-instance-access-details','--instance-name',name,'--protocol','ssh');
  if(!d.hostKeys?.length||d.ipAddress!==ip)throw Error('Waiting for AWS SSH host keys');
  const key=join(dir,'identity'),known=join(dir,'hosts');
  writeFileSync(key,d.privateKey.trim()+'\n',{mode:0o600});
  if(process.platform==='win32')run('icacls',[key,'/inheritance:r','/grant:r',run('whoami',[])+':R']);
  writeFileSync(key+'-cert.pub',d.certKey.trim()+'\n');
  writeFileSync(known,d.hostKeys.map(k=>[ip,k.algorithm,k.publicKey].join(' ')).join('\n')+'\n');
  const remote=(cmd,stdin)=>run('ssh',['-i',key,'-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','ConnectTimeout=15','-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile='+known,d.username+'@'+ip,'set -eu; '+cmd],stdin);
  const compose='sudo docker compose -f compose.aws.yaml';
  if(mode==='audit'){
   console.log(remote('cd tomato; '+compose+' exec -T api node dist/scripts/audit.js'));
  }else{
   const version=run('git',['rev-parse','HEAD']);
   if(!/^[a-f0-9]{40}$/.test(version))throw Error('Invalid revision');
   const config={PUBLIC_HOST:host,AI_MODEL:env.AI_MODEL,AI_BASE_URL:env.AI_BASE_URL,AI_API_KEY:env.AI_API_KEY};
   if(Object.values(config).some(v=>!v||/[\r\n'$]/.test(v)))throw Error('Missing or unsupported AI configuration');
   remote('cloud-init status --wait >/dev/null || true; sudo apt-get update -qq; sudo DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io docker-compose-v2 git; sudo systemctl enable --now docker');
   remote('if [ ! -d tomato/.git ]; then git clone https://github.com/vedshreepund/Tomato.git tomato; fi; cd tomato; git fetch origin main; git checkout --detach '+version);
   const credentials=['JWT_SECRET','DB_PASSWORD','DEMO_ADMIN_PASSWORD'].map(k=>k+'='+secret()).join('\n');
   remote('cd tomato; umask 077; if [ ! -f .env ]; then cat >.env; fi',credentials+'\n');
   remote("cd tomato; umask 077; grep -E '^(JWT_SECRET|DB_PASSWORD|DEMO_ADMIN_PASSWORD)=' .env >.env.next; cat >>.env.next; mv .env.next .env",
    Object.entries(config).map(([k,v])=>k+"='"+v+"'").join('\n')+'\n');
   remote('cd tomato; '+compose+' up --build -d --wait --wait-timeout 180; export DEMO_ADMIN_PASSWORD=$(sed -n "s/^DEMO_ADMIN_PASSWORD=//p" .env); sudo --preserve-env=DEMO_ADMIN_PASSWORD docker compose -f compose.aws.yaml exec -T -e DEMO_ADMIN_PASSWORD api node dist/scripts/demo.js');
   for(let i=0;i<60;i++){
    const ready=await fetch(url+'/ready',{signal:AbortSignal.timeout(5000)}).catch(()=>null);
    if(ready?.ok&&(await ready.json()).status==='ready'){console.log('Ready '+url);break}
    if(i===59)throw Error('Public readiness failed. Check DNS and TLS.');
    await sleep(3000);
   }
  }
 }finally{
  for(const f of ['identity','identity-cert.pub','hosts','ports.json'])if(existsSync(join(dir,f)))unlinkSync(join(dir,f));
  rmdirSync(dir);
 }
}else throw Error('Use create <bundle>, deploy, audit or status');
