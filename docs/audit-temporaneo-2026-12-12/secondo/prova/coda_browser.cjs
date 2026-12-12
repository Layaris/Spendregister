/** Chromium e Worker reali in locale. La coda viene solo letta per misurare gli esiti. */
const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const base=process.env.LEDGY_LOCAL||'http://localhost:21345'
assert(['localhost','127.0.0.1'].includes(new URL(base).hostname))
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const later=()=>{let done;const p=new Promise(r=>done=r);return {p,done}}
const online=page=>page.evaluate(()=>window.dispatchEvent(new Event('online')))
async function wait(fn,msg,steps=150){
  for(let i=0;i<steps;i++){
    const value=await fn()
    if(value)return value
    await pause(180)
  }
  throw new Error('Non raggiunto: '+msg)
}
async function session(browser){
  const ctx=await browser.newContext({baseURL:base,serviceWorkers:'block',timezoneId:'Asia/Makassar'})
  ctx.setDefaultTimeout(35000)
  const api=async(path,data)=>{
    const res=await ctx.request.fetch('/api'+path,{method:data?'POST':'GET',data})
    assert(res.ok(),path+' '+res.status())
    return res.json()
  }
  await api('/guest',{})
  return {api,ctx}
}
async function edits(browser,late,field='note'){
  const shop=field==='merchant'
  const definitive=shop?'Palestra Cedro':'Seconda definitiva'
  const today=new Date(Date.now()+8*3600*1000).toISOString().slice(0,10)
  const {api,ctx}=await session(browser)
  const release=later()
  try{
    const make=async s=>(await api('/transactions',{merchant:s,amount:shop&&s==='Seconda'?45:15,currency:'EUR',note:'Originale'})).id
    const a=await make('Prima'),b=await make('Seconda')
    if(shop)await api('/recurring',{new:true,merchant:definitive,period:'month',every:1,amount_eur:-45000,amount:45000,currency:'EUR',status:'confirmed',next_date:today,auto_add:true,account_id:(await api('/bootstrap')).accounts[0].id})
    const page=await ctx.newPage()
    const input=()=>shop?page.getByPlaceholder('Negozio o persona'):page.getByLabel('Descrizione',{exact:true})
    const queue=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('ledgy-edits')??'[]'))
    const note=async txt=>{
      const field=input()
      await field.fill(txt)
      await field.press('Tab')
    }
    let paused=false,offline=true
    const seen=[]
    await page.route('**/api/transactions/*',async route=>{
      const req=route.request()
      if(req.method()!=='PUT')return route.continue()
      if(offline)return route.abort('internetdisconnected')
      const txt=req.postDataJSON()[field]
      seen.push(txt)
      if(txt==='Prima in attesa'){paused=true;await release.p}
      await route.continue()
    })
    for(const [id,label] of [[a,'Prima'],[b,'Seconda']]){
      await page.goto(base+'/#/m/'+id)
      await page.getByText(label,{exact:true}).first().waitFor()
      await wait(async()=>await input().inputValue()===(shop?label:'Originale'),'nota iniziale')
      await note(label+' in attesa')
      await wait(async()=>(await queue()).some(x=>x.id===id && x.patch[field]===label+' in attesa'),'accodamento')
    }
    offline=false
    await online(page)
    await wait(()=>paused,'invio della prima modifica')
    if(!late){release.done();await wait(async()=>!(await queue()).length,'svuotamento di controllo')}
    await note(definitive)
    const current=async()=>(await api('/transactions/'+b))[field]
    await wait(async()=>await current()===definitive && !(await queue()).some(x=>x.id===b),'salvataggio online della seconda modifica')
    const interim=await current()
    release.done()
    await wait(async()=>!(await queue()).length,'svuotamento finale')
    await pause(1600)
    if(shop)assert((await fetch(base+'/__scheduled?cron=0+1+*+*+*')).ok)
    const rows=(await api('/transactions?limit=50')).items.map(t=>[t.source,t.amount,t.merchant]).sort()
    const balance=(await api('/bootstrap')).accounts.reduce((v,x)=>v+x.balance,0)
    console.log(JSON.stringify({case:'modifiche',field,late,interim,seen,final:await current(),queued:(await queue()).length,rows,balance}))
  }finally{release.done();await ctx.close()}
}
async function merchants(browser,late){return edits(browser,late,'merchant')}
async function tabs(browser,failed){
  const {api,ctx}=await session(browser)
  const release=later()
  try{
    const page=await ctx.newPage(),second=await ctx.newPage()
    const queue=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('ledgy-outbox')??'[]'))
    const count=async()=>(await api('/transactions?limit=50')).items.map(t=>t.amount)
    let paused=false,del=0,reset=false
    await page.route('**/api/transactions',async route=>{
      if(route.request().method()!=='POST')return route.continue()
      paused=true;await release.p
      await route.continue()
    })
    await second.route('**/api/**',async route=>{
      if(route.request().method()==='DELETE'){
        del++
        if(failed && !reset)return route.abort('internetdisconnected')
      }
      if(route.request().method()==='POST' && route.request().url().endsWith('/transactions'))return route.abort('internetdisconnected')
      return route.continue()
    })
    await second.goto(base+'/#/aggiungi')
    await second.getByLabel('Valuta',{exact:true}).waitFor()
    await page.goto(base+'/#/aggiungi')
    await page.getByLabel('Valuta',{exact:true}).selectOption('EUR')
    for(const digit of ['4','2'])await page.locator('.pad').getByRole('button',{name:digit,exact:true}).click()
    await page.getByPlaceholder('Negozio o persona').fill('Cedro')
    await page.locator('.padsheet').getByRole('button',{name:'Salva spesa',exact:true}).click()
    await wait(()=>paused,'invio della spesa')
    const row=(await queue())[0]
    await second.goto(base+'/#/m/attesa-'+row.client_id)
    await second.getByRole('button',{name:'Elimina movimento',exact:true}).click()
    await second.getByRole('button',{name:'Elimina davvero',exact:true}).click()
    await wait(()=>del>0,'tentativo di rimozione')
    if(failed)await second.getByText(/Eliminato sul telefono/).first().waitFor()
    else await wait(async()=>(await queue()).length===0,'eliminazione di controllo')
    const before=(await queue()).map(x=>!!x.drop)
    release.done()
    await wait(async()=>!(await queue()).length || (await count()).length,'risposta alla spesa')
    await pause(1400)
    const after=(await queue()).map(x=>!!x.drop)
    reset=true
    await online(second)
    await online(page)
    await pause(1400)
    const total=(await api('/bootstrap')).accounts.reduce((s,a)=>s+a.balance,0)
    console.log(JSON.stringify({case:'schede',failed,dropBefore:before,dropAfter:after,deletions:del,ledger:await count(),balance:total,queued:(await queue()).length}))
  }finally{release.done();await ctx.close()}
}
;(async()=>{
  const b=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
  try{
    for(const fn of [edits,merchants,tabs])if(!process.argv[2]||process.argv[2]===fn.name)
      for(const delayed of [false,true])await fn(b,delayed)
  }finally{await b.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1})
