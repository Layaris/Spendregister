/** Confronta la copia incrementale vera di Ledgy con Worker e scaricamenti integrali. Eseguire dalla radice del repo. */
const {createRequire}=require('node:module')
const {randomUUID}=require('node:crypto')
const {deepStrictEqual:eq,ok}=require('node:assert/strict')
const {mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {buildSync}=createRequire(join(process.cwd(),'package.json'))('esbuild')
const dir=mkdtempSync(join(tmpdir(),'prova-copia-'))
const outfile=join(dir,'locale.cjs')
buildSync({entryPoints:['shared/local.ts'],outfile,bundle:true,platform:'node',format:'cjs'})
const {LocalDb,LOCAL_TABLES}=require(outfile)
rmSync(dir,{recursive:true,force:true})
const base=process.env.LEDGY_LOCAL||'http://localhost:21345'
ok(['localhost','127.0.0.1'].includes(new URL(base).hostname))
let cookie=''
async function api(path,data,method=data?'POST':'GET'){
  const res=await fetch(base+'/api'+path,{method,headers:{Origin:base,Cookie:cookie,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined})
  if(res.headers.has('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0]
  ok(res.ok,method+' '+path.split('/')[1]+' '+res.status)
  return res.json()
}
async function full(table,limit=1000,change){
  let rows=[],after=0,n=0
  do{
    const page=await api('/sync/full?table='+table+'&limit='+limit+'&after='+after)
    rows.push(...page.rows)
    after=page.next
    if(change&&n===0)await change()
    ok(++n<1000)
  }while(after!=null)
  return rows
}
async function download(change){
  const {cursor,reset,...extras}=await api('/sync?since=0')
  ok(reset)
  const tables={}
  for(const t of LOCAL_TABLES)tables[t]=await full(t,t==='transactions'?4:1000,t==='transactions'?change:null)
  const local=new LocalDb({cursor,extras,tables})
  local.apply(await api('/sync?since='+cursor))
  return local
}
const stats='/stats?from=2026-01-01&to=2027-01-01&today=2026-12-12'
let checks=0
async function check(local,label){
  const delta=await api('/sync?since='+local.cursor)
  ok(!delta.reset)
  local.apply(delta)
  const cols=a=>a.accounts.map(x=>[x.name,x.currency,x.balance,x.balance_eur,x.unconverted_eur]).sort()
  const summarize=s=>[s.spent,s.income]
  const txs=data=>data.rows.map(r=>[r.id,r.amount,r.amount_eur,r.currency,r.deleted_at,r.account_id,r.note,r.label_ids,r.split_group]).sort()
  const snap=local.snapshot()
  eq(cols(local.get('/bootstrap')),cols(await api('/bootstrap')),'saldi '+label)
  eq(summarize(local.get(stats)),summarize(await api(stats)),'flusso '+label)
  eq(txs({rows:snap.tables.transactions}),txs({rows:await full('transactions')}),'movimenti '+label)
  const trips=t=>t.map(x=>[x.k,x.mode]).sort()
  eq(trips(snap.tables.trip_items),trips(await full('trip_items')),'assegnazioni '+label)
  checks++
  if(checks%12===0 || label==='recupero')console.log(JSON.stringify({checks,label,rows:snap.tables.transactions.length,balances:cols(local.get('/bootstrap')),spent_income:summarize(local.get(stats))}))
}
async function main(){
  await api('/guest',{})
  const acc=[]
  for(const currency of ['EUR','USD','SGD','IDR'])acc.push((await api('/accounts',{currency,name:'Prova '+currency,initial_balance:50})).id)
  const trip=(await api('/trips',{name:'Trasferta',start_date:'2026-12-01',end_date:'2026-12-12'})).id
  let local=await download()
  const amounts=[10.25,50,63.19,20000]
  const rates=['EUR','USD','SGD','IDR']
  const ids=[]
  const update=(id,data)=>api('/transactions/'+id,data,'PUT')
  for(let k=0;k<24;k++){
    const i=k%4
    const data={account_id:acc[(i+1)%4],type:'expense',amount:amounts[i],currency:rates[i],merchant:'Prova '+k,client_id:randomUUID(),occurred_at:'2026-12-'+String(k+1).padStart(2,'0')+' 10:00:00'}
    const id=(await api('/transactions',data)).id
    ids.push(id)
    eq((await api('/transactions',data)).id,id)
    await check(local,'inserimento e reinvio')
    await api('/trips/of/'+id,{trip_id:k%2===0?trip:null},'PUT')
    await update(id,{note:'Riga '+k,labels:['Prova A','Prova B'],account_id:acc[(i+2)%4]})
    await check(local,'assegnazione e spostamento')
    await api('/transactions/'+id+'/split',{parts:[{amount:3},{amount:+(amounts[i]-3).toFixed(2)}]})
    await check(local,'divisione')
    await api('/transactions/'+id+'/unsplit',{})
    await check(local,'riunione')
  }
  local=await download(async()=>{
    await update(ids.at(-1),{occurred_at:'2026-11-14 09:15:00'})
    await update(ids[0],{occurred_at:'2026-12-31 10:55:00'})
    await api('/transactions/'+ids[1],null,'DELETE')
    await api('/transactions/'+ids[2]+'/split',{parts:[{amount:15},{amount:48.19}]})
  })
  await check(local,'recupero')
  console.log(JSON.stringify({checks,comparisons:checks*4,ok:true}))
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
