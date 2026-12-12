const {openProfile}=require('./backup.cjs')
const {chromium}=require('playwright')
const {randomUUID}=require('crypto')
const assert=require('node:assert/strict')

async function inspect(p){
 const boot=await p.api('/bootstrap')
 const tx=(await p.api('/transactions?limit=100')).items
 const stats=await p.api('/stats?from=2026-01-01&to=2099-01-01')
 const result={spent:stats.spent,accounts:{}}
 for(const a of boot.accounts){
   const rows=tx.filter(r=>r.account_id===a.id).map(r=>[r.amount,r.source,!!r.duplicate_of])
   result.accounts[a.name]={balance:a.balance,rows}
 }
 return result
}

async function audit(b,mode){
 const p=await openProfile(b)
 const other=await openProfile(b)
 try{
  const correction=(await p.api('/bootstrap')).accounts[0]
  await p.api('/accounts/'+correction.id+'/adjust',{balance:500,currency:'EUR'})
  for(const name of ['Manuale','Manuale senza codice','Divisa']){
     const account=await p.api('/accounts',{name,currency:'EUR',initial_balance:0,client_id:randomUUID()})
     const tx=await p.api('/transactions',{type:'expense',amount:80,currency:'EUR',account_id:account.id,merchant:'Cartoleria Riva',...(name==='Manuale senza codice'?{}:{client_id:randomUUID()})})
     if(name==='Divisa')await p.split(tx.id)
  }
  const original=await inspect(p)
  const source=await p.save()
  await other.load(source,true)
  const copy=await inspect(other)
  const returned=await other.save()
  await p.load(mode==='roundtrip'?returned:source)
  const merged=await inspect(p)
  await p.load(mode==='roundtrip'?returned:source)
  const repeated=await inspect(p)
  assert.equal(original.accounts[correction.name].balance,500000)
  console.log(JSON.stringify({mode,original,copy,merged,repeated}))
 }finally{await other.session.close();await p.session.close()}
}
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
 try{for(const mode of ['roundtrip','original'])await audit(b,mode)}
 finally{await b.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1})
