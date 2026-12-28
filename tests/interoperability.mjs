import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'

const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage()
  const peer='http://127.0.0.1:8411'
  const host='http://127.0.0.1:8410'
  const requests=[],calls=[]
  let approved=false,unexpected=false
  page.on('request',r=>{
    if(r.url().startsWith(peer)){
      if(!approved||r.headers().authorization)unexpected=true
      requests.push(r.url())
    }
  })
  await page.goto(host)
  await page.waitForSelector('#job:visible')
  // Drive a real delegation using only scripted model responses.
  const plan=['network_discovery','printhub','website_quote',null,null,null]
  await page.route(host+'/model/chat/completions',async route=>{
    const request=route.request()
    const payload=request.postDataJSON()
    const tool=plan[calls.length]
    calls.push({payload,auth:request.headers().authorization})
    const args=tool==='website_quote'?{}:{request:'Read the pickup quote'}
    const delta=tool?{tool_calls:[{index:0,id:'call'+calls.length,type:'function',
      function:{name:tool,arguments:JSON.stringify(args)}}]}:{content:'Pickup INR 270'}
    const data={model:'qwen2.5:7b-instruct',choices:[{index:0,delta,finish_reason:tool?'tool_calls':'stop'}]}
    await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify(data)+'\n\ndata: [DONE]\n\n'})
  })
  await page.exposeFunction('approveFixture',origin=>{
    approved=origin==='127.0.0.1:8411'||origin===peer
    return approved?'allow':'decline'
  })
  const output=await page.evaluate(async()=>{
    const {Engine}=await import('./runtime/index.js')
    const engine=new Engine({originUrl:location.origin,routerOverride:location.origin+'/model',
      byokKey:'fixture-only',modelOverride:'qwen2.5:7b-instruct'})
    await engine.loadTop()
    engine.onConsent=info=>window.approveFixture(info.peerOrigin)
    return engine.run('Get the pickup rate',{slyData:{private_note:'private-fixture-marker'}})
  })
  assert.equal(unexpected,false)
  assert.equal(approved,true)
  assert.ok(requests.includes(peer+'/printhub.network.json'))
  assert.equal(calls.length,plan.length)
  assert.match(output,/270/)
  assert.ok(JSON.stringify(calls[3].payload.messages).includes('270'))
  for(const [i,{payload,auth}] of calls.entries()){
    assert.equal(auth,'Bearer fixture-only')
    assert.equal(payload.model,'qwen2.5:7b-instruct')
    if(plan[i])assert.ok(payload.tools.some(t=>t.function.name===plan[i]))
    assert.ok(!JSON.stringify(payload).includes('private-fixture-marker'))
  }
  console.log('Internal delegation, approved remote execution, grounded quote and caller routing passed')

  const errors=await page.evaluate(async peer=>{
    const {engine}=window.__nsweb
    const {RemoteRegistry}=await import('./runtime/remote.js')
    const key=RemoteRegistry.keyOf(peer,'printhub')
    const failures=[]
    for(const [url,chain] of [[peer+'/missing',[]],[peer+'/printhub',[key]],['https://unconfigured.invalid/other',[]]]){
      try{await engine.resolveRemote(url,chain,null,engine.top.manifest);failures.push('')}
      catch(error){failures.push(error.message)}
    }
    return failures
  },peer)
  assert.match(errors[0],/No published network/)
  assert.match(errors[1],/cycle/)
  assert.match(errors[2],/allow|policy|denied/i)
  let redirected=false
  await page.route(host+'/unexpected',route=>{redirected=true;return route.abort()})
  await page.route(peer+'/printhub.network.json',route=>route.fulfill({
    status:302,headers:{location:host+'/unexpected','Access-Control-Allow-Origin':'*'}
  }))
  const failed=await page.evaluate(async peer=>{
    const {engine}=window.__nsweb
    try{await engine.resolveRemote(peer+'/printhub',[],null,engine.top.manifest);return false}
    catch{return true}
  },peer)
  assert.ok(failed&&!redirected)
  await page.route(peer+'/agent-manifest.json',async route=>{
    const response=await route.fetch()
    const manifest=await response.json()
    manifest.networks[0].front_man='wrong_agent'
    await route.fulfill({response,json:manifest})
  })
  await page.unroute(peer+'/printhub.network.json')
  const invalid=await page.evaluate(async peer=>{
    const {engine}=window.__nsweb
    try{await engine.resolveRemote(peer+'/printhub',[],null,engine.top.manifest);return ''}
    catch(error){return error.message}
  },peer)
  assert.match(invalid,/front agent/)
  console.log('Wrong name, cycle, denied origin and redirect rejected')
}finally{await browser.close()}
