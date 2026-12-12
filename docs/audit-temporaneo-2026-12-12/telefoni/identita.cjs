const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const {readFile}=require('node:fs/promises')
const base=process.env.LEDGY_LOCAL||'http://localhost:19482'
assert(['localhost','127.0.0.1'].includes(new URL(base).hostname))
async function main(){
 const browser=await chromium.launch({executablePath:process.env.E2E_CHROMIUM||'/usr/bin/chromium'})
 try{
  const page=await browser.newPage()
  await page.goto(base+'/#/cattura')
  await page.getByRole('button',{name:/Android: MacroDroid/}).click()
  await page.getByRole('button',{name:/Crea l.indirizzo privato/}).click()
  const all=[]
  for(const name of [/Scarica «Invia coda»/,/Scarica «Salva spese»/]){
   const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name}).click()])
   const src=await readFile(await file.path(),'utf8')
   const ids=Array.from(src.matchAll(/"(m_GUID|m_SIGUID|actionBlockId)"\s*:\s*"?(-?\d+)/g),m=>m[2])
   console.log(JSON.stringify({file:file.suggestedFilename(),ids}))
   all.push(...ids)
  }
  console.log(JSON.stringify({occurrences:all.length,distinct:new Set(all).size}))
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
