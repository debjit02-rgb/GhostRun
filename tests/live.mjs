import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage()
  await page.goto('http://127.0.0.1:8410/')
  await page.waitForSelector('#job:visible')

  await page.click('#local')
  await page.getByText(/Local Qwen selected/).waitFor()
  const results=await page.evaluate(async()=>{
    const {engine}=window.__nsweb
    const out=[]
    for(const [i,name] of ['printhub','quickbind'].entries()){
      const ref=engine.top.manifest.allowed_peers[i]+'/'+name
      // Consent is supplied explicitly by the operator running this local fixture test.
      if(ref!=='http://127.0.0.1:'+(8411+i)+'/'+name)throw Error('Unexpected peer')
      const partner=await engine.resolveRemote(ref,[],null,engine.top.manifest)
      if(partner.llm.baseUrl!=='http://127.0.0.1:11434/v1')throw Error('Unexpected model route')
      const response=await partner.invoke({user_message:{text:'Call website_quote and report pickup and delivery INR prices in one sentence.'}})
      out.push(response.result.text)
    }
    return out
  })
  console.log(results)
  assert.match(results[0],/270/)
  assert.match(results[1],/290/)
  for(const result of results)assert.match(result,/320/)
}finally{await browser.close()}
