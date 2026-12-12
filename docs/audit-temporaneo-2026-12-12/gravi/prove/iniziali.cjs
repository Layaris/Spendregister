const {openProfile}=require('./backup.cjs')
const {chromium}=require('playwright')
const {randomUUID}=require('crypto')
const assert=require('node:assert/strict')
async function init(p,initial,paid,label){
 const acc=await p.api('/accounts',{name:'Banca Alfa',currency:'EUR',initial_balance:initial,client_id:randomUUID()})
 if(paid)await p.api('/transactions',{account_id:acc.id,type:'expense',currency:'EUR',amount:paid,merchant:'Spesa '+label,client_id:randomUUID()})
}
async function test(b,mode){
 const owner=await openProfile(b)
 const guest=await openProfile(b)
 try{
  const creds={email:'prova-'+randomUUID()+'@example.invalid',password:randomUUID()}
  if(mode==='login'||mode==='same_origin') await owner.api('/register',creds)
  await init(owner,100,10,'A')
  if(mode==='same_origin') {
    await guest.load(await owner.save(),true)
    const bank=(await guest.api('/bootstrap')).accounts.find(a=>a.name==='Banca Alfa')
    await guest.api('/transactions',{account_id:bank.id,type:'expense',currency:'EUR',amount:7,merchant:'Spesa B',client_id:randomUUID()})
  }else if(mode!=='fresh' && mode!=='replace') await init(guest,200,20,'B')
  else {
    const initial=(await guest.api('/bootstrap')).accounts[0]
    assert((await guest.session.request.put('/api/accounts/'+initial.id,{data:{name:'Banca Alfa'}})).ok())
  }
  const profiles=[await owner.snapshot(),await guest.snapshot()]
  if(mode==='login'||mode==='same_origin'){
    await guest.api('/login',{...creds,choice:'merge'})
  }else{
    const data=await owner.save()
    await guest.load(data,mode==='replace')
    if(mode==='repeat')await guest.load(data)
  }
  const after=await guest.snapshot()
  console.log(JSON.stringify({mode,profiles,after}))
 }finally{await guest.session.close();await owner.session.close()}
}
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
 try{for(const mode of process.argv.length>2?process.argv.slice(2):['fresh','replace','add','repeat','login','same_origin'])await test(b,mode)}
 finally{await b.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1})
