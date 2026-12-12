const assert = require('node:assert/strict')
const {readFile} = require('node:fs/promises')
const {chromium} = require('playwright')
const base = process.env.LEDGY_LOCAL || 'http://localhost:21101'
assert(['localhost','127.0.0.1'].includes(new URL(base).hostname))

async function openProfile(browser) {
  const session = await browser.newContext({baseURL: base, serviceWorkers:'block'})
  session.setDefaultTimeout(180000)
  const api = async (path, data) => {
    const response = data === undefined ? await session.request.get('/api'+path)
      : await session.request.post('/api'+path,{data})
    assert(response.ok(), 'API '+response.status())
    return response.json()
  }
  await api('/guest',{})
  const page = await session.newPage()
  page.setDefaultTimeout(180000)
  await page.goto(base+'/#/altro')
  const snapshot = async () => {
    const boot = await api('/bootstrap')
    const items = (await api('/transactions?limit=30')).items
    return {balances:boot.accounts.map(x=>x.balance), rows:items.map(x=>[x.amount,x.status,Boolean(x.duplicate_of)])}
  }
  const save = async () => {
    const dl = page.waitForEvent('download')
    await page.getByRole('button',{name:'Esporta backup',exact:true}).click()
    return readFile(await(await dl).path())
  }
  const load = async (file, replace=false) => {
    await page.locator('input[type=file]').setInputFiles({name:'prova.json',mimeType:'application/json',buffer:file})
    if (replace) {
      await page.getByRole('button',{name:/Sostituisci i dati attuali/}).click()
      await page.getByRole('button',{name:'Sì, sostituisci tutto',exact:true}).click()
      await page.getByText(/Backup ripristinato:/).first().waitFor()
    } else {
      await page.getByRole('button',{name:'Aggiungi ai dati attuali',exact:true}).click()
      await page.getByText(/Aggiunti \d+ elementi/).first().waitFor()
    }
    await page.reload()
    await page.getByRole('button',{name:'Esporta backup',exact:true}).waitFor()
  }
  const split = async id => {
    const cats = (await api('/bootstrap')).categories.filter(x=>x.kind==='expense' && x.parent_id)
    await api('/transactions/'+id+'/split',{parts:[60,20].map((amount,i)=>({amount,category_id:cats[i].id}))})
  }
  const capture = async (text, day='02') => {
    const device = await api('/capture/devices',{name:'Prova',platform:'android',method:'macrodroid'})
    const path = new URL(device.url).pathname.slice(4)
    const response = await api(path,{app:'app.banca'+day,title:'Banca demo',text,posted_at:'2026-12-'+day+'T12:00:00+08:00'})
    assert.ok(response.transaction_id)
    return response.transaction_id
  }
  return {api,session,save,load,snapshot,split,capture}
}

async function sameProfile(browser, method) {
  const p = await openProfile(browser)
  try {
    const id = method === 'capture' ? await p.capture('Hai pagato 80,00 EUR presso Cartoleria Riva. RRN 900100200300') :
      (await p.api('/transactions',{type:'expense',currency:'EUR',amount:80,merchant:'Cartoleria Riva',...(method==='client'?{client_id:'movimento-sintetico-001'}:{})})).id
    const original = await p.save()
    await p.split(id)
    const parts = await p.save()
    const divided = await p.snapshot()
    await p.load(original,true)
    const restored = await p.snapshot()
    await p.load(parts)
    console.log(JSON.stringify({method,divided,restored,merged:await p.snapshot()}))
  } finally {await p.session.close()}
}

async function differentProfiles(browser, mode) {
  const dest = await openProfile(browser)
  const src = await openProfile(browser)
  try {
    const first='Hai pagato 80,00 EUR presso Cartoleria Riva. RRN 900100200300'
    const other='Hai pagato 12,00 EUR presso Farmacia Lago. RRN 900100200300'
    const a=await dest.capture(first)
    const b=mode.startsWith('other') ? await src.capture(mode==='other' ? other : other.replace('300','301'),'09') : await src.capture(first)
    if(mode==='first')await dest.split(a)
    if(mode==='last')await src.split(b)
    const original = await src.save()
    await dest.load(original)
    console.log(JSON.stringify({mode,merged:await dest.snapshot()}))
  }finally {await src.session.close();await dest.session.close()}
}

module.exports={openProfile,base}
if(require.main===module)(async()=>{
 const b=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
 try {
   for(const mode of ['client','capture','legacy'])await sameProfile(b,mode)
   for(const mode of ['same','last','first','other','other_control'])await differentProfiles(b,mode)
 }finally {await b.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1})
