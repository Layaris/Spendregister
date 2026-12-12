// Eseguire dalla radice di Ledgy dopo npm ci. Il confronto ricostruisce le due proposte
// in una cartella temporanea e legge i moduli condivisi dal clone. Non modifica il clone.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const {buildSync}=createRequire(resolve('package.json'))('esbuild');
const base='8357b6288bbb113bbc552f5c327dd515c041af04';
const original=execFileSync('git',['show',base+':shared/local.ts'],{encoding:'utf8'});
const dir=mkdtempSync(join(tmpdir(),'ledgy-precisione-'));
const file=join(dir,'shared','local.ts');
function apply(relative){
  execFileSync('git',['apply','--whitespace=error','--include=shared/local.ts','-'],{
    cwd:dir,input:readFileSync(new URL(relative,import.meta.url))
  });
  return readFileSync(file,'utf8');
}
function sources(){
  try{
    mkdirSync(join(dir,'shared'));
    writeFileSync(file,original);
    return [original,apply('../ottimizzazione/qualita.patch'),apply('./viaggi-precisione.patch')];
  } finally {rmSync(dir,{recursive:true,force:true});}
}
async function localDb(contents){
  const b=buildSync({stdin:{contents,loader:'ts',resolveDir:resolve('shared')},bundle:true,platform:'node',format:'esm',write:false});
  return (await import('data:text/javascript;base64,'+Buffer.from(b.outputFiles[0].contents).toString('base64'))).LocalDb;
}
const versions=await Promise.all(sources().map(localDb));
const extras={user_id:'prova',today:'2026-12-12',rates:{},devices:[],settings:{},account:{email:null}};
const trips=[{id:'t',name:'Viaggio',start_date:'2026-12-01',end_date:'2026-12-03'}];
function result(Db,values,order,choice,warm){
  const transactions=values.map((amount_eur,i)=>({
    id:'x'+i,type:'expense',occurred_at:'2026-12-0'+order[i]+'T09:00:00+08:00',amount_eur,amount:-1000,currency:'USD',fx_rate:0.95
  }));
  const trip_items=choice?[{trip_id:'t',transaction_id:'x1',mode:choice}]:[];
  const db=new Db({cursor:1,extras,tables:{trips,transactions,trip_items}});
  if(warm)db.bootstrap();
  return {list:db.get('/trips').items[0].spent,detail:db.get('/trips/t').spent};
}
const cases=[[-0.1,-4.1,-0.8],[-100,-4100,-800],[-0.1,-4.3,-0.6],[-0.3,-4.6,-0.1],
  [-0.4,4.1,-0.5],[0,0,0],[-(2**52),-(2**52),-1],[-(2**52),-0.5,2**52]];
const orders=[[2,3,1],[1,2,3],[1,3,2],[2,1,3],[3,2,1],[3,1,2]];
let tested=0,oldMismatch=0;
for(const values of cases)for(const order of orders)for(const choice of [null,'in','out'])for(const warm of [true,false]){
  const [initial,first,revised]=versions.map(Db=>result(Db,values,order,choice,warm));
  if(!tested)console.log(JSON.stringify({values,order,choice,warm,initial,first,revised}));
  if(first.list!==initial.list)oldMismatch++;
  assert.deepStrictEqual(revised,initial,JSON.stringify({values,order,choice,warm}));
  assert.equal(revised.list,revised.detail);
  tested++;
}
assert.ok(oldMismatch>0);
console.log(JSON.stringify({base,tested,oldMismatch,revisedMismatch:0}));
