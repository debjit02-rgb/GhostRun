import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'

const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage()
  await page.goto('http://127.0.0.1:8420/')
  await page.waitForSelector('#job:visible')
  assert.equal(await page.isDisabled('#job button'),true)
  await page.click('#local')
  await page.getByText(/Local Qwen selected/).waitFor()
  await page.fill('#budget','417')
  const answer=await page.evaluate(async()=>{
    const {engine}=window.__nsweb
    if(engine.top.llm.baseUrl!=='http://127.0.0.1:11434/v1')throw Error('Expected local inference')
    return engine.run('Read the current job using website_job with empty arguments. What is the budget in INR?')
  })
  assert.match(answer,/417/)
  console.log('Main orchestrator read the changed budget through the job tool.')
}finally{await browser.close()}
