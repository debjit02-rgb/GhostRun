import test from 'node:test'
import assert from 'node:assert/strict'
import {context,compare,guard,protect} from '../site/core.js'
import {readFileSync} from 'node:fs'
import {AgentNetwork,validateNetwork} from '../dist/ghostrun/runtime/kernel.js'
import {selectPeerRouter} from '../dist/ghostrun/runtime/engine.js'
test('only permitted fields leave the structured job',()=>{
  assert.equal(context('pickup',300).locality,undefined)
  for(const profile of ['locality','delivery']){
    const p=context(profile,300)
    assert.equal(p.locality,'Demo District')
    assert.equal(p.fullAddress,'denied')
  }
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
  protect(engine,()=>{})
  for(const llm of [engine.top.llm,(await engine._compile()).llm]){
    await assert.rejects(llm.chat({messages:[{content:'person@example.com'}]}))
    await llm.chat({messages:[{content:'pickup'}]})
  }
  assert.equal(calls,2)
  assert.throws(()=>guard(['1234567890123456']))
})
test('peer routing requires a caller-selected destination',()=>{
  assert.throws(()=>selectPeerRouter(null))
  const baseUrl='https://router.example'
  assert.equal(selectPeerRouter({baseUrl}).baseUrl,baseUrl)
})
for(const name of ['ghostrun','printhub','quickbind']){
  test(name+' resolves to its published front agent',()=>{
    const read=file=>JSON.parse(readFileSync('dist/'+name+'/'+file))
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
