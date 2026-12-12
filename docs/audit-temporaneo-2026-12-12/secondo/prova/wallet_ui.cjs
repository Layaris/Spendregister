/**
 * Browser locale con le schermate di importazione reali.
 * WALLET_API del Worker deve essere il simulatore wallet_locale.py.
 */
const {chromium}=require('playwright')
const {randomUUID}=require('node:crypto')
const assert=require('node:assert/strict')
const base=process.env.LEDGY_LOCAL||'http://localhost:21345'
assert(['localhost','127.0.0.1'].includes(new URL(base).hostname))
async function scenario(browser,mode,name){
  const ctx=await browser.newContext({baseURL:base,serviceWorkers:'block'})
  ctx.setDefaultTimeout(90000)
  const api=async(path,data)=>{
    const res=await ctx.request.fetch('/api'+path,{method:data?'POST':'GET',data})
    assert.ok(res.ok(),path+' '+res.status())
    return res.json()
  }
  const token=mode+'-'+name+'-'+randomUUID()
  const summaries=[]
  async function inspect(phase){
    const boot=await api('/bootstrap')
    const ledger=await api('/sync/full?table=transactions')
    const raw=ledger.rows.filter(t=>!t.deleted_at)
    const accounts=await api('/sync/full?table=accounts')
    const opening=accounts.rows.reduce((t,a)=>t+a.initial_balance,0)
    const totals=await api('/stats?from=2026-01-01&to=2026-06-01')
    const first=raw.find(t=>t.external_id==='wallet:r0001')
    return {phase,count:raw.length,first:first?.amount??null,opening,spent:totals.spent,balance:boot.accounts.reduce((s,a)=>s+a.balance,0)}
  }
  async function load({breakPage=false,all=false}={}){
    const page=await ctx.newPage()
    const offsets=[]
    const deltas=[]
    page.on('request',req=>{
      if(req.url().endsWith('/api/import/wallet/page')){
        const args=req.postDataJSON()
        offsets.push([args.offset,args.before])
      }
    })
    page.on('response',async res=>{
      if(res.ok() && res.url().endsWith('/api/import/wallet/prune')){
        try{deltas.push((await res.json()).removed)}catch{}
      }
    })
    if(breakPage)await page.route('**/api/import/wallet/page',async route=>{
      if(route.request().postDataJSON().offset===90){
        await route.fulfill({status:503,json:{error:'Interruzione simulata'}})
      }else await route.continue()
    })
    try{
      await page.goto(base+'/#/importa-wallet')
      await page.getByLabel('Chiave di Wallet',{exact:true}).fill(token)
      await page.getByRole('button',{name:'Leggi da Wallet',exact:true}).click()
      const action=page.getByRole('button',{name:/^Importa \d+ movimenti$/})
      await action.waitFor()
      const defaults=await page.locator('button[aria-pressed=true]').allTextContents()
      if(all)await page.getByRole('button',{name:'Tutti',exact:true}).click()
      const actionLabel=await action.innerText()
      await action.click()
      let result
      if(breakPage){
        await page.getByText('Interruzione simulata').first().waitFor()
        result='Interruzione simulata'
      }else{
        await page.getByRole('heading',{name:/^Fatto/}).waitFor()
        result=await page.getByText(/^Importati /).first().innerText()
      }
      summaries.push({defaults,actionLabel,result,offsets,deltas,...await inspect(breakPage?'errore':all?'tutti':'normale')})
    }finally{await page.close()}
  }
  try{
    await api('/guest',{})
    if(name==='interrotta'){
      await load({breakPage:true})
      await load()
      await load({all:true})
    }else await load()
    console.log(JSON.stringify({mode,name,summaries}))
  }finally{await ctx.close()}
}
;(async()=>{
  const b=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
  try{
    const names=process.argv.slice(2)
    for(const name of names.length?names:['interrotta','annullata','prezzo','scambio','sparita']){
      await scenario(b,'variabile',name)
      if(name!=='interrotta')await scenario(b,'stabile',name)
    }
  }finally{await b.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1})
