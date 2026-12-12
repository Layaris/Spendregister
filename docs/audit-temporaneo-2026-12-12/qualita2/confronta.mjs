// Eseguire nella radice di Ledgy, dopo npm ci e l'applicazione di ricerca.patch.
// Confronto in memoria con la versione originale di shared/text.ts, a parità di tutti gli altri file.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
const { build, stop } = createRequire(resolve('package.json'))('esbuild');
const base = '8357b6288bbb113bbc552f5c327dd515c041af04';
const beforeText = execFileSync('git', ['show', base + ':shared/text.ts'], {encoding: 'utf8'});
const afterText = readFileSync('shared/text.ts', 'utf8');
assert.notEqual(beforeText, afterText, 'Applicare prima ricerca.patch');
async function load(contents) {
  const result = await build({
    bundle:true, write:false, platform:'node', format:'esm', target:'node24',
    stdin:{contents:"export {LocalDb} from './shared/local'; export * from './shared/text';", resolveDir:process.cwd()},
    plugins:[{name:'testo', setup(ctx){
      ctx.onLoad({filter:/[\\/]shared[\\/]text\.ts$/}, () => ({contents, loader:'ts'}));
    }}],
  });
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
}
const prev = await load(beforeText);
const next = await load(afterText);
stop();
assert.notEqual(prev.foldSearch, next.foldSearch);
console.log(process.version, 'base', base);

function verifyFolding(){
  // Tutte le posizioni Unicode, comprese le unità surrogate isolate che possono esistere nelle stringhe JS.
  for(let i=0; i<=0x10ffff; i++){
    const s=String.fromCodePoint(i);
    if(next.foldSearch(s)!==prev.foldSearch(s) || next.foldsLikeSql(s)!==prev.foldsLikeSql(s))
      throw Error('Differenza U+' + i.toString(16));
  }
  const groups=[
    'ABCDEFGHIJKLMNOPQRSTUVWXYZÀÁÂÃÄÅÈÉÊËÌÍÎÏÒÓÔÕÖÙÚÛÜÇÑÝ', 'CAFFÈ LARGO', 'Caffe\u0300', '10%_',
    'PHỞ 24', 'ĐÀ NẴNG', 'ΣΟΣ', 'İzmir', '广州', '北京 VISA', 'Bar • €', '💳', '', 'maiuscole', 'ßẞ',
    'KOPI BALI', '精算', 'МЕТРО', 'سوق', '15\nA', 'O’NEIL', 'ÇĶÑÀ', 'A\u200dÜ', 'A'.repeat(2000),
  ];
  // SQL su UTF-8 valido. Le surrogate isolate non attraversano SQLite.
  const db=new DatabaseSync(':memory:');
  const sql=next.foldSql('s');
  assert.equal(sql,prev.foldSql('s'));
  const st=db.prepare('SELECT '+sql+' AS r FROM (SELECT ? AS s)');
  let count=0;
  for(const a of groups)for(const b of groups)for(const sep of ['',' ','_','/','-']){
    const original=a+sep+b;
    const actual=next.foldSearch(original);
    assert.equal(actual, prev.foldSearch(original));
    assert.equal(next.foldsLikeSql(original), prev.foldsLikeSql(original));
    assert.equal(actual, st.get(original).r, original);
    count++;
  }
  db.close();
  console.log('OK',0x110000,'posizioni Unicode nelle due funzioni,',count,'testi misti contro SQLite');
}

const shops=['CAFFÈ ROMA','KOPI BALI','Warung Dewi','GRAB TRANSPORT','PHỞ 24','ĐÀ NẴNG','10%_DISCOUNT','北京 出租车','PIZZERIA','CAFFE\u0300 ROMA','广州 Subway','OTEL İZMİR','MARKET 24','HOTEL BUENOS AIRES','FARMACIA','Rent a Car'];
const notes=['anticipo 10%','CENA AZIENDALE','ICED COFFEE','ordine confermato', 'viaggio · 25 €', '買い物', '€', null];
const places=['Denpasar','Roma','Singapore','Canggu','广州','ĐÀ NẴNG','BERLIN',null];
function snapshot(n){
  const transactions=Array.from({length:n},(_,i)=>{
    const merchant=shops[i%shops.length];
    const at=new Date(Date.UTC(2020,0,1+(i*193)%2450,i%24,i%60)).toISOString();
    const type=i%31===0?'transfer':i%28===0?'income':'expense';
    const amount=(type==='income'?1:-1)*(1000+(i*137)%50000);
    const currency=i%4?'EUR':'USD';
    const fx_rate=currency==='EUR'?1:(i%84?0.95:null);
    return {id:'s'+i, occurred_at:at, occurred_utc:at, created_at:at, type, amount, currency, fx_rate, amount_eur:Math.round(amount*(fx_rate??0)),
      merchant, merchant_raw:i%7?'MOBILE '+merchant+' REF '+(i%125):null,
      note:notes[Math.floor(i/3)%notes.length],card:i%5?'VISA 2121':null,place:places[Math.floor(i/5)%places.length],
      category_id:i%6?'c1':'c2',account_id:i%7?'a':'b',status:i%19?'confirmed':'review',label_ids:i%5?null:'l',
      duplicate_of:i%83?null:'s15',deleted_at:i%101?null:'2026-01-01'};
  });
  return {
    cursor:1,
    extras:{user_id:'audit',today:'2026-12-12',rates:{USD:0.95},devices:[],settings:{},account:{email:null}},
    tables:{transactions,labels:[{id:'l',name:'Test'}],categories:[{id:'c1'},{id:'c2',parent_id:'c1'}]},
  };
}
const pathFor=(q,filters={})=>'/transactions?'+new URLSearchParams({day_net:'1',q,sum:'1',limit:'61',offset:'0',...filters});
function databases(n,onlyShop=false){
  const snap=snapshot(n);
  if(onlyShop)for(const row of snap.tables.transactions)row.merchant_raw=row.note=row.place=row.card=null;
  const dbs=[new prev.LocalDb(snap),new next.LocalDb(snap)];
  for(const d of dbs)d.bootstrap();
  return {dbs,snap};
}
function verifyTransactions(){
  const {dbs:[a,b],snap}=databases(1600);
  const sample=snap.tables.transactions[2];
  const changes=[
    {changes:{transactions:[{...sample,note:'CAFFÈ 广州',card:'CARTE CHIARA'}]}},
    {removed:{transactions:[sample.id]}},
    {changes:{transactions:[{...sample,merchant:'PHỞ CAFFÈ'}]}},
  ];
  let checks=0;
  for(const [k,delta] of [{},...changes].entries()){
    for(const db of [a,b])db.apply({...snap.extras,...delta,cursor:k+2});
    for(const q of [...shops,'c','ca','caffè','CAFFE','MI MANCA','_','%','10%','VISA','2121','广州','CHIARA','Đà','phở','💳','']) {
      for(const f of [{},{from:'2024-01-01',to:'2025-01-01'},{offset:'60'},{account:'a',label:'l'},
                     {category:'c1',exact:'1',dcur:'USD'},{currency:'USD',min:'1000',max:'35000'},{status:'review'},{type:'transfer'}]){
        const url=pathFor(q,f);
        assert.deepStrictEqual(b.get(url),a.get(url),url);
        checks++;
      }
    }
  }
  console.log('OK',checks,'risposte complete di Movimenti, prima e dopo modifica, rimozione e reinserimento');
}

// Confronta anche il predicato SQL del Worker (i cinque instr separati) con l'ordine della prima pagina locale.
function verifySqlPage(){
  const {dbs:[,current],snap}=databases(1600);
  const fields=['merchant','merchant_raw','note','card','place'];
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t(id,occurred_utc,created_at,deleted_at,'+fields.join(',')+')');
  const insert=db.prepare('INSERT INTO t VALUES(?,?,?,?,?,?,?,?,?)');
  for(const row of snap.tables.transactions)insert.run(row.id,row.occurred_utc,row.created_at,row.deleted_at,...fields.map(k=>row[k]));
  const predicate=fields.map(k=>'instr('+next.foldSql(k)+',?)>0').join(' OR ');
  const query=db.prepare('SELECT id FROM t WHERE deleted_at IS NULL AND ('+predicate+') ORDER BY occurred_utc DESC,created_at DESC,id DESC LIMIT 61 OFFSET ?');
  let checks=0;
  for(const q of [...shops,'caffè','CAFFE','广州','10%','_','VISA','PHỞ','phở','10%_','Đà','Σ','€']){
    for(const offset of [0,60]){
      const ids=query.all(...fields.map(()=>next.foldSearch(q)),offset).map(row=>row.id);
      assert.deepStrictEqual(current.get(pathFor(q,{offset})).items.map(row=>row.id),ids,q);
      checks++;
    }
  }
  db.close();
  console.log('OK',checks,'pagine confrontate con SQLite su cinque campi');
}

// CPU del processo e tempo trascorso sono separati. Il secondo risente del carico di altri programmi.
// La misura include filtri, ordinamento, riepilogo, netti per giorno e creazione della risposta locale.
function benchmarks(){
  const median=xs=>[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)].toFixed(3);
  console.log('Mediane 21 campioni alternati per versione, ms. Righe | query | risultati | CPU base | CPU patch | tempo base | tempo patch');
  for(const [n,onlyShop] of [[5000,false],[5000,true],[20000,false],[20000,true]]){
    const {dbs}=databases(n,onlyShop);
    for(const [q,filters] of onlyShop ? [['spesa assente'],['caffè']] : [['spesa assente'],['caffè'],['广州'],['VISA'],['ca',{from:'2026-01-01',to:'2026-02-01'}]]){
      const url=pathFor(q,filters);
      const original=dbs[0].get(url);
      assert.deepStrictEqual(dbs[1].get(url),original);
      const samples=[{cpu:[],wall:[]},{cpu:[],wall:[]}];
      for(let i=0;i<25;i++){
        for(const order of [i%2,1-i%2]){
          const cpu=process.cpuUsage();
          const start=performance.now();
          const answer=dbs[order].get(url);
          const wall=performance.now()-start;
          const {user,system}=process.cpuUsage(cpu);
          assert.equal(answer.summary.count,original.summary.count);
          if(i<4)continue;
          samples[order].cpu.push((user+system)/1000);
          samples[order].wall.push(wall);
        }
      }
      console.log([n, q+(filters?' gennaio 2026':'')+(onlyShop?' solo negozio':''),original.summary.count,...samples.map(s=>median(s.cpu)),...samples.map(s=>median(s.wall))].join(' | '));
    }
  }
}
if(!process.argv.includes('--solo-tempi')){ verifyFolding(); verifyTransactions(); verifySqlPage(); }
if(!process.argv.includes('--solo-verifiche'))benchmarks();
