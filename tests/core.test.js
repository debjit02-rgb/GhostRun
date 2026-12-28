import {consumeAgentBudget,consumeRemoteBudget} from '../out/ghostrun/runtime/runner.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import {context,compare,connectRouter} from '../site/core.js'
import {readFileSync} from 'node:fs'
import {AgentNetwork,validateNetwork} from '../out/ghostrun/runtime/kernel.js'
import {selectPeerRouter} from '../out/ghostrun/runtime/engine.js'
test('job input is limited to comparison constraints',()=>{
  assert.deepEqual(context('delivery',320),{mode:'delivery',budget:320,pages:100})
  for(const bad of [0,-1,NaN,3.1,Infinity])assert.throws(()=>context('pickup',bad))
  assert.throws(()=>context('unknown',300))
})
test('missing and invalid offers cannot win',()=>{
  const p=context('pickup',270)
  assert.deepEqual(compare(p,{printhub:{pickup:270},quickbind:{pickup:-1}}).best,['printhub'])
  assert.deepEqual(compare(p,{}).best,[])
  assert.deepEqual(compare(p,{quickbind:{pickup:290}}).best,[])
})
test('model guard covers initial and subsequent peer clients',async()=>{
  let calls=0
  const client=()=>({chat:()=>++calls})
  const engine={top:{llm:client()},_compile:async()=>({llm:client()})}
  connectRouter(engine,()=>{},messages=>messages[0].content==='pickup')
  for(const llm of [engine.top.llm,(await engine._compile()).llm]){
    await assert.rejects(llm.chat({messages:[{content:'person@example.com'}]}))
    await llm.chat({messages:[{content:'pickup'}]})
  }
  assert.equal(calls,2)

})
test('peer routing requires a caller-selected destination',()=>{
  assert.throws(()=>selectPeerRouter(null))
  const baseUrl='https://router.example'
  assert.equal(selectPeerRouter({baseUrl}).baseUrl,baseUrl)
})
for(const name of ['ghostrun']){
  test(name+' resolves to its published front agent',()=>{
    const read=file=>JSON.parse(readFileSync('out/'+name+'/'+file))
    const manifest=read('agent-manifest.json')
    const entry=manifest.networks[0]
    const config=read(entry.hocon)
    const network=new AgentNetwork(config,name)
    assert.deepEqual(validateNetwork(network).errors,[])
    assert.equal(network.findFrontMan(),entry.front_man)
    assert.equal(manifest.llm_router.mock,false)
    assert.equal(manifest.peer_policy.mode,'closed')
  })
}

test('composition stops at the agent, peer and elapsed-time limits',()=>{
  const budget={deadline:100,maxAgentCalls:1,agentCalls:0,remoteCalls:0,maxRemoteCalls:2,maxCallsPerPeer:1,peerCalls:new Map()}
  assert.equal(consumeAgentBudget(budget,1),null)
  assert.match(consumeAgentBudget(budget,2),/limit/)
  assert.equal(consumeRemoteBudget(budget,'one',3),null)
  assert.match(consumeRemoteBudget(budget,'one',4),/already consulted/)
  assert.equal(consumeRemoteBudget(budget,'two',5),null)
  assert.match(consumeRemoteBudget(budget,'three',6),/limit/)
  assert.match(consumeRemoteBudget(budget,'four',100),/deadline/)
  assert.equal(budget.remoteCalls,2)
})
test('the default host publishes the required data and no test services',()=>{
  const read=name=>JSON.parse(readFileSync('out/ghostrun/'+name))
  const manifest=read('agent-manifest.json')
  assert.deepEqual(read('links.json').networks.ghostrun,{})
  assert.deepEqual(manifest.actions.agentTools,['job','list_partners','compare_quotes'])
  assert.ok(manifest.allowed_peers.every(origin=>origin.startsWith('https://')))
  assert.equal(manifest.deployment.browser_mock,false)
})
