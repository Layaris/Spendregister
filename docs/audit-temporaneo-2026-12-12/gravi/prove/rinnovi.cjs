const {openProfile,base}=require('./backup.cjs')
const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const today=new Date(Date.now()+8*3600*1000).toISOString().slice(0,10)
const tomorrow=new Date(Date.now()+32*3600*1000).toISOString().slice(0,10)
const cron=async()=>assert((await fetch(base+'/__scheduled?cron=0+1+*+*+*')).ok)
async function snapshot(p){
 const data=await p.snapshot()
 const stats=await p.api('/stats?from='+today+'&to='+tomorrow)
 const subs=await p.api('/recurring?today='+today)
 const rows=(await p.api('/transactions?limit=50')).items
 return {...data,spent:stats.spent,subs:subs.confirmed.map(x=>[x.merchant,x.state,x.next_date]),sources:rows.map(x=>x.source)}
}
async function test(b,mode){
 const a=await openProfile(b)
 const g=await openProfile(b)
 const merchant='Palestra Aurora'
 try{
  await a.api('/recurring',{merchant,amount_eur:-45000,status:'confirmed',period:'month',every:1,next_date:today,auto_add:true})
  if(mode==='before')await g.load(await a.save(),true)
  await cron()
  if(mode==='after')await g.load(await a.save(),true)
  await cron()
  const owner=await snapshot(a)
  const copy=await snapshot(g)
  if(mode!=='control'){
   const data=await g.save()
   await a.load(data)
  }
  const merged=await snapshot(a)
  await a.api('/transactions',{merchant,amount:45,currency:'EUR',type:'expense',occurred_at:today+' 11:00:00'})
  await cron()
  const paid=await snapshot(a)
  console.log(JSON.stringify({mode,owner,copy,merged,paid}))
 }finally{await g.session.close();await a.session.close()}
}
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
 try{for(const mode of process.argv.length>2?process.argv.slice(2):['before','after','control'])await test(b,mode)}
 finally{await b.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1})
