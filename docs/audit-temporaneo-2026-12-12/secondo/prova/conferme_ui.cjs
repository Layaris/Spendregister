/** Conferme con schermate vere per legami Wallet e limite delle modifiche in coda. */
const {chromium}=require('playwright')
const {randomUUID}=require('node:crypto')
const assert=require('node:assert/strict')
const base=process.env.LEDGY_LOCAL||'http://localhost:21345'
assert(['localhost','127.0.0.1'].includes(new URL(base).hostname))
async function profile(browser) {
  const ctx=await browser.newContext({baseURL:base,serviceWorkers:'block',timezoneId:'Asia/Makassar'})
  ctx.setDefaultTimeout(50000)
  const api=async(path,data)=>{
    const r=await ctx.request.fetch('/api'+path,{method:data?'POST':'GET',data})
    assert(r.ok(),path+' '+r.status())
    return r.json()
  }
  await api('/guest',{})
  const cash=(await api('/bootstrap')).accounts[0].id
  const account=(await api('/accounts',{name:'Viaggio',currency:'EUR',initial_balance:0,client_id:randomUUID()})).id
  return {api,ctx,account,cash}
}
async function wallet(browser,choice) {
  const a=await profile(browser),g=await profile(browser)
  const login={email:'profilo-'+randomUUID()+'@example.invalid',password:randomUUID()}
  const token='stabile-unione-'+randomUUID()
  const ledger=async()=>{
    const acc=(await g.api('/bootstrap')).accounts
    return {balances:acc.map(a=>[a.name,a.balance]).sort(),sum:acc.reduce((s,a)=>s+a.balance,0),count:(await g.api('/transactions?limit=50')).items.length}
  }
  async function load(first){
    const page=await g.ctx.newPage()
    try {
      await page.goto(base+'/#/importa-wallet')
      await page.getByLabel('Chiave di Wallet',{exact:true}).fill(token)
      await page.getByRole('button',{name:'Leggi da Wallet',exact:true}).click()
      const target=page.getByLabel('Dove mettere Banca Cedro',{exact:true})
      await target.waitFor()
      const suggested=await target.locator('option:checked').textContent()
      if(first)await target.selectOption({label:'In Viaggio'})
      const selected=await target.locator('option:checked').textContent()
      await page.getByRole('button',{name:/^Importa \d+ movimenti$/}).click()
      await page.getByRole('heading',{name:/^Fatto/}).waitFor()
      return {suggested,selected,...await ledger()}
    }finally{await page.close()}
  }
  try {
    await a.api('/register',{...login,choice:'keep'})
    const first=await load(true)
    await g.api('/login',{...login,choice})
    const merged=await ledger()
    const second=await load(false)
    console.log(JSON.stringify({case:'wallet',choice,first,merged,second}))
  }finally{await g.ctx.close();await a.ctx.close()}
}
async function testField(browser,field) {
  const p=await profile(browser)
  try{
    const id=(await p.api('/transactions',{merchant:'Cedro',account_id:p.cash,amount:45,currency:'EUR',type:'expense'})).id
    const page=await p.ctx.newPage()
    await page.goto(base+'/#/m/'+id)
    const amount=page.getByLabel('Importo in EUR',{exact:true})
    await amount.waitFor()
    await page.waitForTimeout(1200)
    let interrupted=0
    await page.route('**/api/transactions/*',async route=>{
      if(route.request().method()!=='PUT')return route.continue()
      interrupted++
      return route.abort('internetdisconnected')
    })
    if(field==='amount'){
      await amount.fill('69')
      await amount.press('Tab')
    }else{
      await page.getByLabel('Conto',{exact:true}).selectOption(p.account)
    }
    await page.getByText(/Server non raggiungibile/).first().waitFor()
    await page.waitForTimeout(500)
    const queue=await page.evaluate(()=>JSON.parse(localStorage.getItem('ledgy-edits')??'[]').length)
    await page.unroute('**/api/transactions/*')
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await page.waitForTimeout(1100)
    const row=await p.api('/transactions/'+id)
    console.log(JSON.stringify({case:'campo',field,interrupted,queue,amount:row.amount,originalAccount:row.account_id===p.cash}))
  }finally{await p.ctx.close()}
}
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
 try{
   for(const field of ['amount','account'])await testField(b,field)
   for(const choice of ['replace','merge'])await wallet(b,choice)
 }finally{await b.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1})
