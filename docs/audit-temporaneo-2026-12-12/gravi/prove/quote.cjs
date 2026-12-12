const {openProfile}=require('./backup.cjs')
const {chromium}=require('playwright')
const {randomUUID}=require('crypto')
const assert=require('node:assert/strict')

async function audit(b,mode){
 const p=await openProfile(b)
 const tx=async()=>{const stats=await p.api('/stats?from=2026-12-01&to=2026-12-31');return {...await p.snapshot(),spent:stats.spent}}
 const check80=async()=>{const s=await tx();assert.equal(s.balances[0],-80000);assert.equal(s.spent,80000);return s}
 try{
   const id=(await p.api('/transactions',{type:'expense',amount:80,currency:'EUR',occurred_at:'2026-12-02 12:00:00',merchant:'Cartoleria Riva',client_id:randomUUID()})).id
   const cats=(await p.api('/bootstrap')).categories.filter(a=>a.kind==='expense'&&a.parent_id)
   const split=async (id,amounts)=>p.api('/transactions/'+id+'/split',{parts:amounts.map((amount,i)=>({amount,category_id:cats[i].id}))})
   const ids=(await split(id,[60,20])).ids
   const before=await check80()
   const initial=await p.save()
   if(mode==='nested_first')await split(ids[0],[40,20])
   if(mode==='nested_last')await split(ids[1],[15,5])
   if(mode==='again'||mode==='reversed'){
     await p.api('/transactions/'+id+'/unsplit',{})
     await split(id,[30,50])
   }
   const after=await check80()
   const updated=await p.save()
   if(mode==='reversed'){
      await p.load(initial)
   }else{
      await p.load(initial,true)
      await check80()
      await p.load(updated)
   }
   const merged=await tx()
   await p.load(mode==='reversed'?initial:updated)
   const repeated=await tx()
   console.log(JSON.stringify({mode,before,after,merged,repeated}))
 }finally{await p.session.close()}
}
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
 try{for(const mode of process.argv.length>2?process.argv.slice(2):['nested_first','nested_last','again','reversed','control'])await audit(b,mode)}
 finally{await b.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1})
