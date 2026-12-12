// Eseguire dalla radice del repository con la patch applicata e npm ci già completato.
// Il confronto usa lo stesso bundler e gli stessi moduli condivisi per entrambe le versioni.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const sha = 'bfdb2072f428c16073487818a7608b12f40053af';
async function localDb(input) {
  const js = execFileSync(resolve('node_modules/.bin/esbuild'),
    ['--sourcefile=local.ts', '--loader=ts', '--bundle', '--platform=node', '--format=esm', '--log-level=error'],
    {input, cwd:'shared'});
  return (await import('data:text/javascript;base64,' + js.toString('base64'))).LocalDb;
}
const Before = await localDb(execFileSync('git', ['show', sha + ':shared/local.ts']));
const After = await localDb(readFileSync('shared/local.ts'));
assert.notEqual(Before, After, 'La patch deve essere applicata prima della prova');
console.log(process.version, 'base', sha);

// Verifica mirata senza benchmark, per ripetere rapidamente i casi limite anche sotto carico.
function checkEdges() {
  const extras = {user_id:'u',today:'2024-03-01',rates:{},devices:[],settings:{},account:{email:null}};
  const dates = ['2024-02-28T23:59:59-12:00','2024-02-29T00:00:00+14:00','2024-02-29T23:59:59-11:00','2024-03-01T00:00:00+14:00'];
  const trips = ['a','b'].map(id => ({id, start_date:'2024-02-29', end_date:'2024-02-29', name:id}));
  const paths = ['/trips','/trips/a','/trips/b','/transactions?trip=a&sum=1','/transactions?trip=b&sum=1'];
  let checks = 0;
  for (const date of dates) for (const mode of ['in','out',null]) for (const type of ['expense','income','transfer']) {
    for (const state of [{},{duplicate_of:'altro'},{deleted_at:'2024-03-01'}]) for (const amount of [-1000,0,1500,-(2**52)]) {
      const tx = {id:'x',type,amount,currency:'EUR',amount_eur:amount,occurred_at:date,occurred_utc:date,created_at:date,...state};
      const txs = [tx,...[-(2**52),-1,-1].map((v,k) => ({
        ...tx,id:'z'+k,type:'expense',amount:v,amount_eur:v,occurred_at:dates[1],duplicate_of:null,deleted_at:null,_r:k+1
      }))];
      const choice = {trip_id:'a',transaction_id:'x',mode};
      const snap = {cursor:0,extras,tables:{trips,transactions:txs,trip_items:mode?[choice]:[]}};
      const before = new Before(snap), after = new After(snap);
      const update = [
        {changes:{transactions:[{...tx,occurred_at:dates[3]}]}},
        {changes:{trip_items:[{...choice,mode:'in'}],trips:[{...trips[1],end_date:'2024-03-01'}]}},
        {removed:{transactions:['x'],trip_items:['a|x']}},
        {changes:{transactions:[tx]},removed:{trips:['b']}},
      ];
      before.bootstrap(); after.bootstrap();
      for (const [i,u] of [{},...update].entries()) {
        for (const db of [before,after]) db.apply({...extras,...u,cursor:i+1});
        for (const path of paths) {
          assert.deepStrictEqual(after.get(path),before.get(path),JSON.stringify({date,mode,type,state,amount,i,path}));
          checks++;
        }
      }
    }
  }
  console.log('OK',checks,'confronti mirati su giorno bisestile, fusi, segni, precisione, inserimento e sincronizzazione');
}
if (process.argv.includes('--limiti')) {
  checkEdges();
  process.exit(0);
}

// Dati sintetici, ripetibili. Nessun dato personale.
export function archivio(n, count, randomOrder = true, seed = 17) {
  const rand = max => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % max);
  const day = i => new Date(Date.UTC(2019, 0, 1 + i)).toISOString().slice(0, 10);
  const transactions = Array.from({length: n}, (_, i) => {
    const type = i % 40 === 0 ? 'income' : i % 39 === 0 ? 'transfer' : 'expense';
    const missing = rand(37) === 0;
    const amount = (type === 'income' ? 1 : -1) * (5000 + rand(200000));
    const occurred_at = day(Math.floor(i * 2555 / n)) + 'T10:00:00+08:00';
    return { id: 'm' + i, occurred_at, occurred_utc: occurred_at, created_at: occurred_at, type, amount, amount_eur: missing ? 0 : amount,
      currency: missing ? 'CHF' : 'EUR', fx_rate: null, category_id: i % 9 ? 'c' + (i % 6) : null,
      duplicate_of: rand(71) ? null : 'm1', deleted_at: rand(53) ? null : '2026-01-01' };
  });
  if (randomOrder) for (let i = n - 1; i > 0; i--) {
    const j = rand(i + 1);
    [transactions[i], transactions[j]] = [transactions[j], transactions[i]];
  }
  const trips = Array.from({length: count}, (_, i) => {
    const d = rand(2548);
    return { id: 'v' + i, name: 'Viaggio ' + i, place: null, country: null, start_date: day(d), end_date: day(d + 6) };
  });
  const trip_items = trips.flatMap(({id}) => ['in', 'out', 'in', 'out'].map(mode => ({ trip_id: id, transaction_id: 'm' + rand(n), mode })));
  const extras = { user_id: 'u', today: '2026-01-01', rates: {}, devices: [], settings: {}, account: { email: null } };
  return {cursor: 1, extras, tables: {trips, transactions, trip_items}};
}
// --expose-gc consente di controllare se l'indice o il raggruppamento trattengono righe eliminate.
async function checkMemory() {
  assert.equal(typeof global.gc, 'function', 'Avvia Node con --expose-gc');
  function scenario(kind) {
    const snapshot = archivio(5000,30);
    const {trips,transactions} = snapshot.tables;
    if (kind === 'sovrapposti') {
      for (const t of trips) Object.assign(t,{start_date:'2019-01-01',end_date:'2025-12-31'});
    }
    if (kind === 'manuali') {
      snapshot.tables.trip_items = transactions.map(({id},i)=>({
        trip_id:'v0',transaction_id:id,mode:i%2 ? 'in' : 'out'
      }));
    }
    if (kind === 'precisione') {
      for (const tx of transactions) tx.amount_eur = -(2**52);
    }
    const db = new After(snapshot);
    const baseline = new Before(snapshot);
    const refs = ['trips','transactions','trip_items'].flatMap(name =>
      [...db.tables[name].values()].map(row => new WeakRef(row)));
    db.bootstrap();
    for (const path of ['/trips','/trips/v0']) {
      assert.deepStrictEqual(db.get(path),baseline.get(path));
    }
    for (let i=0;i<4;i++) {
      db.get('/trips');
      db.get('/trips/v0');
    }
    const removed = Object.fromEntries(['trips','transactions','trip_items'].map(name=>
      [name, [...db.tables[name].keys()]]));
    db.apply({...snapshot.extras,cursor:2,removed});
    return {db,refs};
  }
  for (const kind of ['normali','sovrapposti','manuali','precisione']) {
    const {db,refs} = scenario(kind);
    await new Promise(resolve => setImmediate(resolve));
    global.gc();
    await new Promise(resolve => setImmediate(resolve));
    global.gc();
    const retained = refs.filter(ref => ref.deref() !== undefined).length;
    console.log(kind,'righe ancora raggiungibili dopo la rimozione',retained,'su',refs.length);
    assert.equal(retained,0);
    assert.deepStrictEqual(db.trips(),{items:[]});
  }
}
if (process.argv.includes('--memoria')) {
  await checkMemory();
  process.exit(0);
}

let count = 0;
for (let seed=1;seed<=500;seed++) {
  const snap = archivio(1 + seed%254,seed%11,seed%3!==0,seed);
  const {transactions, trips, trip_items} = snap.tables;
  if (trips.length) {
    const added = transactions.at(-1);
    trips[0].start_date = transactions[0].occurred_at.slice(0,10);
    trips[0].end_date = '2025-12-31';
    trip_items.push({trip_id:trips[0].id,transaction_id:added.id,mode:'in'});
    trip_items.push({trip_id:trips[0].id,transaction_id:'assente',mode:'in'});
    if (trips.length>1) trips[1].start_date=trips[0].start_date;
    if (trips.length>1) trips[1].end_date=trips[0].end_date;
  }
  const a=new Before(snap), b=new After(snap);
  function verify() {
    const paths=['/trips','/trips/assente',...trips.map(t=>'/trips/'+t.id),'/transactions?trip=v0&sum=1&day_net=1','/transactions?trip=assente'];
    for (const path of paths) {
      assert.deepStrictEqual(b.get(path),a.get(path),JSON.stringify({seed,path}));
      count++;
    }
  }
  verify();
  a.bootstrap(); b.bootstrap();
  verify();
  const updates=[
    {changes:{trip_items:[{trip_id:'v0',transaction_id:'m0',mode:'out'}]}},
    {changes:{transactions:[{...transactions[0],occurred_at:'2025-12-25'}]},removed:{trip_items:['v0|m0']}},
    {removed:{transactions:[transactions[0].id]}}
  ];
  for (const [i,d] of updates.entries()) {
    const r={cursor:i+2,...snap.extras,...d};
    assert.equal(a.apply(r),b.apply(r));
    verify();
  }
}
console.log('OK', count, 'confronti su 500 archivi, cinque stati per archivio');

// Misura indipendente dalla velocità della macchina.
for (const Db of [Before,After]) {
  const snap = archivio(5000,30);
  let reads = 0;
  for (const tx of snap.tables.transactions) {
    const value = tx.occurred_at;
    Object.defineProperty(tx,'occurred_at',{get() { reads++; return value; }});
  }
  const db = new Db(snap);
  db.bootstrap();
  reads = 0;
  db.trips();
  const first = reads;
  reads = 0;
  db.apply({cursor:2, ...snap.extras, settings:{theme:'light'}});
  db.trips();
  console.log(Db === Before ? 'Base' : 'Patch', 'letture di occurred_at dopo bootstrap / dopo cambio tema', first, reads);
}

const median = xs => xs.slice().sort((a,b)=>a-b)[Math.floor(xs.length/2)];
function run(db,path,reps) {
  const start = performance.now();
  for(let i = 0; i < reps; i++) db.get(path);
  return (performance.now() - start)/reps;
}
console.log('Righe | viaggi | ordine | percorso | indice | ms base | ms patch | rapporto');
for (const [n,count,mixed] of [[5000,1,true],[5000,30,true],[5000,30,false],[25000,100,true]]) {
  const snap = archivio(n,count,mixed);
  for(const path of ['/trips','/trips/v0']) {
    const db = [new Before(snap),new After(snap)];
    assert.deepStrictEqual(db[0].get(path),db[1].get(path));
    for (const x of db) {
      x.bootstrap();
      run(x,path,5);
    }
    for(const cold of path === '/trips' ? [true,false] : [false]) {
      const times = [[],[]];
      const reps = cold || n > 5000 ? 1 : 10;
      for (let k=0;k<21;k++) {
        for (const i of k%2 ? [1,0] : [0,1]) {
          const x = cold ? new [Before,After][i](snap) : db[i];
          times[i].push(run(x,path,reps));
        }
      }
      const [a,b] = times.map(median);
      console.log([n,count,mixed?'misto':'cronologico',path,cold?'assente':'pronto',a.toFixed(4),b.toFixed(4),(a/b).toFixed(1)].join(' | '));
    }
  }
}
