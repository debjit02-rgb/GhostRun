import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage()
  page.on('pageerror',e=>console.error(e.message))
  const peers=[]
  page.on('request',r=>{if(/:831[12]\//.test(r.url()))peers.push(r.url())})
  await page.goto('http://127.0.0.1:8310/')
  await page.waitForSelector('#job:visible',{timeout:8000})
  async function inspect(allow){
    page.once('dialog',d=>allow?d.accept():d.dismiss())
    await page.click('#job button')
    if(allow)await page.waitForFunction(()=>document.querySelector('#result').textContent.includes('·'))
    const result=await page.textContent('#result')
    console.log(result)
    return result
  }
  await inspect(false)
  assert.equal(peers.length,0)
  assert.match(await inspect(true),/printhub ₹270 · quickbind ₹290 · Best within budget · printhub$/)
  await page.selectOption('#profile','delivery')
  assert.match(await inspect(true),/No eligible/)
  await page.fill('#budget','320')
  assert.match(await inspect(true),/printhub \+ quickbind/)
  await page.route('http://127.0.0.1:8312/**',route=>route.abort())
  await page.reload()
  assert.match(await inspect(true),/unavailable.*printhub$/)
}finally{await browser.close()}
