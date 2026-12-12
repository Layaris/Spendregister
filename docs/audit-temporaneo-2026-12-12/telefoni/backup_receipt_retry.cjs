/* Same profile, real export, wipe, restore, and a later bank receipt. */
const {chromium}=require('playwright')
const {readFile}=require('node:fs/promises')
const assert=require('node:assert/strict')
const base=process.env.LEDGY_LOCAL||'http://localhost:19335'
assert(['localhost','127.0.0.1'].includes(new URL(base).hostname))
const minutes=Number(process.argv[2]||31)
async function main(){
 const browser=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
 try{
  const cases=[]
  for(const restore of [false,true]){
   const ctx=await browser.newContext({baseURL:base,serviceWorkers:'block'})
   const data=async(method,path,body)=>{const r=await ctx.request.fetch(path,{method,data:body});assert.ok(r.ok(),path.replace(/capture\/.+$/,'capture/[prova]')+' '+r.status());return r.json()}
   await data('POST','/api/guest',{})
   const device=await data('POST','/api/capture/devices',{name:'Telefono di prova',platform:'android',method:'macrodroid'})
   const path=new URL(device.url).pathname;const receipts=[]
   for(const i of [1,2]){
    const obj={title:'Banca di prova',app:'test.banca',text:'Hai pagato '+(10*i)+',00 EUR presso Libreria '+i+'. RRN 19120033000'+i,posted_at:new Date().toISOString(),...(i===2?{ref:'chiave-fissa'}:{})}
    receipts.push(obj);const first=await data('POST',path,obj);assert.ok(['created','review'].includes(first.status))
   }
   const page=await ctx.newPage();await page.goto(base+'/#/altro')
   const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Esporta backup',exact:true}).click()])
   const file=await readFile(await download.path())
   assert.equal(JSON.parse(file).tables.captures.length,2)
   if(restore){
    await page.getByRole('button',{name:'Svuota il bilancio',exact:true}).click()
    await page.getByRole('button',{name:'Sì, svuota',exact:true}).click()
    await page.getByText(/Bilancio svuotato:/).first().waitFor()
    await page.locator('input[type=file]').setInputFiles({name:'prova.json',mimeType:'application/json',buffer:file})
    await page.getByRole('button',{name:/Sostituisci i dati attuali/}).click()
    await page.getByRole('button',{name:'Sì, sostituisci tutto',exact:true}).click()
    await page.getByText('Backup ripristinato',{exact:false}).first().waitFor()
   }
   const total=async()=>(await data('GET','/api/bootstrap')).accounts.reduce((s,v)=>s+v.balance,0)
   assert.equal(await total(),-30000)
   cases.push({restore,data,total,path,receipts})
  }
  console.log(JSON.stringify({started:cases.length,minutes}))
  await new Promise(r=>setTimeout(r,60000*minutes))
  for(const {restore,data,total,path,receipts} of cases){
   const statuses=[]
   for(const obj of receipts)statuses.push((await data('POST',path,{...obj,posted_at:new Date().toISOString()})).status)
   console.log(JSON.stringify({restore,statusWithoutRef:statuses[0],statusWithRef:statuses[1],rows:(await data('GET','/api/transactions?limit=20')).items.length,balance:await total()}))
  }
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
