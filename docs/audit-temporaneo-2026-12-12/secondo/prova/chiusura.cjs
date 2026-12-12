/** Chiusura della scheda dopo la conferma Elimina, con la risposta di creazione ancora in viaggio. */
const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const base=process.env.LEDGY_LOCAL||'http://localhost:21345'
assert(['localhost','127.0.0.1'].includes(new URL(base).hostname))
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function test(browser,closeNow){
  const ctx=await browser.newContext({baseURL:base,serviceWorkers:'block',timezoneId:'Asia/Makassar'})
  ctx.setDefaultTimeout(60000)
  const api=async(path)=>{
    const res=path==='/guest'?await ctx.request.post('/api/guest',{data:{}}):await ctx.request.get('/api'+path)
    assert(res.ok(),path+' '+res.status())
    return res.json()
  }
  let release,stored
  const hold=new Promise(ok=>release=ok)
  const inserted=new Promise(ok=>stored=ok)
  try{
    await api('/guest')
    const page=await ctx.newPage()
    let saving=false
    await page.route('**/api/sync**',route=>saving?route.abort('internetdisconnected'):route.continue())
    await page.route('**/api/transactions',async route=>{
      if(route.request().method()!=='POST')return route.continue()
      saving=true
      const saved=await route.fetch()
      assert(saved.ok())
      stored()
      await hold
      saving=false
      await route.fulfill({response:saved}).catch(()=>{})
    })
    await page.goto(base+'/#/aggiungi')
    await page.getByLabel('Valuta',{exact:true}).selectOption('EUR')
    for(const k of ['4','2'])await page.locator('.pad').getByRole('button',{name:k,exact:true}).click()
    await page.getByPlaceholder('Negozio o persona').fill('Cedro')
    await wait(1900)
    await page.locator('.padsheet').getByRole('button',{name:'Salva spesa',exact:true}).click()
    await page.waitForURL(u=>u.hash.startsWith('#/m/attesa-'))
    await inserted
    const amounts=async()=>(await api('/transactions?limit=50')).items.map(r=>r.amount)
    const queue=p=>p.evaluate(()=>JSON.parse(localStorage.getItem('ledgy-outbox')??'[]').map(x=>!!x.drop))
    await page.getByRole('button',{name:'Elimina movimento',exact:true}).click()
    assert(new URL(page.url()).hash.startsWith('#/m/attesa-'))
    await page.getByRole('button',{name:'Elimina davvero',exact:true}).click()
    await page.waitForURL(u=>!u.hash.startsWith('#/m/'))
    await wait(400)
    const onDelete=await queue(page)
    const snapshot=await amounts()
    if(!closeNow){
      release()
      for(let j=0;j<150 && (await amounts()).length;j++)await wait(150)
    }
    await page.close()
    release()
    const next=await ctx.newPage()
    await next.goto(base+'/#/movimenti')
    await next.waitForFunction(()=>JSON.parse(localStorage.getItem('ledgy-outbox')??'[]').length===0)
    await wait(800)
    const balance=(await api('/bootstrap')).accounts.reduce((x,a)=>x+a.balance,0)
    console.log(JSON.stringify({closeNow,dropWhenBack:onDelete,ledgerBeforeClose:snapshot,ledgerAfter:await amounts(),balance,queue:await queue(next)}))
  }finally{release();await ctx.close()}
}
;(async()=>{
  const browser=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
  try{
    for(const close of [false,true])await test(browser,close)
  }finally{await browser.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1})
