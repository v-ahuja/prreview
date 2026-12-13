import {readFile} from 'node:fs/promises';
import {database} from '../src/db.js';
import {sharingRepository} from '../src/sharing/repository.js';
import {appJwt,installationToken,paginate} from '../src/github.js';
// Run on a trusted backend scheduler (for example every five minutes). Inventory
// failures abort before database deletion. No user/model token is involved.
for(const name of ['SHARING_DATABASE_URL','SHARING_GITHUB_APP_ID','SHARING_GITHUB_PRIVATE_KEY_FILE'])if(!process.env[name])throw new Error(`Missing ${name}`);
const startedAt=new Date(),cfg={appId:process.env.SHARING_GITHUB_APP_ID,privateKey:await readFile(process.env.SHARING_GITHUB_PRIVATE_KEY_FILE,'utf8')};
const installations=await paginate('/app/installations',appJwt(cfg)),repoIds=[],suspendedInstallations=[];
for(const installation of installations){
  if(installation.suspended_at){suspendedInstallations.push(String(installation.id));continue;}
  const token=await installationToken(cfg,installation.id);
  repoIds.push(...(await paginate('/installation/repositories',token,'repositories')).map(r=>String(r.id)));
}
const db=database(process.env.SHARING_DATABASE_URL);
try{const result=await sharingRepository(db).reconcile({repoIds,suspendedInstallations,startedAt});console.log(JSON.stringify({removedRepositories:result.removed}));}
finally{await db.pool.end();}
