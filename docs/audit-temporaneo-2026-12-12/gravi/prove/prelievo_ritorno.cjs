const {openProfile}=require('./backup.cjs')
const {chromium}=require('playwright')
const assert=require('node:assert/strict')

const items=async p=>(await p.api('/transactions?limit=100')).items
async function inspect(p){
 const boot=await p.api('/bootstrap')
 const tx=await items(p)
 return {balances:Object.fromEntries(boot.accounts.map(a=>[a.name,a.balance])),rows:tx.map(r=>[r.amount,r.status,!!r.duplicate_of]),groups:new Set(tx.map(r=>r.transfer_group)).size}
}
async function test(b,mode){
 const a=await openProfile(b)
 const copy=await openProfile(b)
 try{
  const acc=(await a.api('/bootstrap')).accounts[0]
  assert((await a.session.request.put('/api/accounts/'+acc.id,{data:{archived:true}})).ok())
  await a.api('/accounts',{name:'Banca Alfa',currency:'EUR',initial_balance:0})
  await a.capture('Cash withdrawal 80.00 EUR ATM CENTRO RRN 900100200300')
  const original=await inspect(a)
  const file=await a.save()
  await copy.load(file,true)
  const restored=await inspect(copy)
  await a.load(mode==='return'?await copy.save():file)
  const merged=await inspect(a)
  const id=(await items(a)).find(t=>t.amount===-80000).id
  assert((await a.session.request.put('/api/transactions/'+id,{data:{amount:90}})).ok())
  const edited=await inspect(a)
  assert((await a.session.request.delete('/api/transactions/'+id)).ok())
  const deleted=await inspect(a)
  console.log(JSON.stringify({mode,original,restored,merged,edited,deleted}))
 }finally{await copy.session.close();await a.session.close()}
}
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
 try{for(const mode of ['return','direct'])await test(b,mode)}
 finally{await b.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1})
