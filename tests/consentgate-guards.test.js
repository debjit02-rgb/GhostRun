import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createAuditSink,
  createConsentGateGuards,
} from '../site/consentgate/index.js'
import {FIXTURE_VERSION, VERIFIED_STANDARD_QUOTES} from './consentgate-fixtures.js'

const MARKER='SYNTH_GUARD_MARKER_774'

function makeClock(start=1798628400000){
  let now=start
  return ()=>now++
}

function makeRun(overrides={}){
  return {
    id:'r-guard',
    revision:1,
    profile:'locality',
    service:'express',
    mode:'pickup',
    budget:350,
    pages:100,
    selectedPeer:'printhub',
    selectedQuoteId:'ph-exp-1',
    simulation:true,
    fixtureVersion:FIXTURE_VERSION,
    ...overrides,
  }
}

function createHarness(initialRun,opts={}){
  let currentRun=makeRun(initialRun)
  const sink=createAuditSink({clock:makeClock()})
  const captured={model:[],data:[],tool:[]}

  const modelClient={
    async dispatch(payload){
      captured.model.push(payload)
      if(opts.failModel)throw Error('Model failed: '+MARKER)
      return {summary:'printhub cheaper',synthetic:true}
    },
  }
  const dataProvider={
    async readAddress(req){
      captured.data.push(req)
      if(opts.failData)throw Error('Address failed: '+MARKER)
      return {addressRef:'ADDR_SYNTH_1',label:MARKER,synthetic:true}
    },
  }
  const toolInvoker={
    async invoke(req){
      captured.tool.push(req)
      if(opts.failTool)throw Error('Tool failed: '+MARKER)
      if(opts.toolResponse!==undefined)return opts.toolResponse
      if(req.action==='quote')return VERIFIED_STANDARD_QUOTES[req.peer]
      return {provider:req.peer,synthetic:true}
    },
  }

  const guards=createConsentGateGuards({
    getRun:()=>currentRun,
    modelClient,
    dataProvider,
    toolInvoker,
    sink,
  })

  return {
    guards,
    sink,
    captured,
    setRun:next=>{currentRun=makeRun(next)},
  }
}

test('returned guards object keeps injected providers private', () => {
  const {guards}=createHarness()
  assert.deepEqual(Object.keys(guards).sort(),['dispatchModel','invokeTool','readData'])
  assert.equal(guards.modelClient,undefined)
  assert.equal(guards.dataProvider,undefined)
  assert.equal(guards.toolInvoker,undefined)
})

test('model guard denies forbidden/nested/raw context with 0 calls and dispatches approved typed keys once', async () => {
  const {guards,captured,sink}=createHarness({profile:'locality'})

  // Denied: full_address in proposal
  const d1=await guards.dispatchModel({
    proposal:{boundary:'model',peer:'ghostrun',action:'model_compare',purpose:'quote_comparison',fields:['service','budget','full_address'],payload:{service:'express',budget:350}},
  })
  assert.equal(d1.ok,false)
  assert.equal(d1.reason,'FIELD_NOT_ALLOWED')

  // Denied: raw prompt / history / toolReplies in context
  for(const badContext of [
    {prompt:'hi '+MARKER},
    {messages:[{role:'user',content:MARKER}]},
    {history:[MARKER]},
    {toolReplies:[MARKER]},
    {full_address:MARKER},
    {quote_summaries:[{provider:'printhub',pickup:270,currency:'INR',synthetic:true,extra:MARKER}]},
  ]){
    const r=await guards.dispatchModel({
      proposal:{boundary:'model',peer:'ghostrun',action:'model_compare',purpose:'quote_comparison',fields:['service','budget','quote_summaries'],payload:{service:'express',budget:350}},
      context:badContext,
    })
    assert.equal(r.ok,false,JSON.stringify(badContext))
  }

  // Denied: invalid recipient (model_compare sent to printhub)
  const wrongPeer=await guards.dispatchModel({
    proposal:{boundary:'model',peer:'printhub',action:'model_compare',purpose:'quote_comparison',fields:['service','budget'],payload:{service:'express',budget:350}},
  })
  assert.equal(wrongPeer.reason,'WRONG_RECIPIENT')

  assert.equal(captured.model.length,0)

  // Valid control: exactly 1 dispatch with exact typed outbound keys
  const ok=await guards.dispatchModel({
    proposal:{boundary:'model',peer:'ghostrun',action:'model_compare',purpose:'quote_comparison',fields:['service','budget','zone','quote_summaries'],payload:{service:'express',budget:350,zone:'ZONE_A'}},
    context:{quote_summaries:[{provider:'printhub',pickup:305,currency:'INR',synthetic:true}]},
  })
  assert.equal(ok.ok,true)
  assert.equal(captured.model.length,1)
  assert.deepEqual(Object.keys(captured.model[0]).sort(),['budget','quote_summaries','service','zone'])
  assert.deepEqual(Object.keys(captured.model[0].quote_summaries[0]).sort(),['currency','pickup','provider','synthetic'])
  assert.equal(JSON.stringify(sink.getEvents('r-guard')).includes(MARKER),false)
})

test('data guard denies wrong recipient / restricted profile with 0 calls and reads once on valid delivery', async () => {
  const {guards,captured,sink}=createHarness({profile:'delivery',mode:'delivery',selectedPeer:'quickbind'})

  const wrongRecipient=await guards.readData({
    proposal:{boundary:'data',peer:'printhub',action:'request_address',purpose:'fulfilment',fields:['full_address'],payload:{}},
  })
  assert.equal(wrongRecipient.ok,false)
  assert.equal(wrongRecipient.reason,'WRONG_RECIPIENT')
  assert.equal(captured.data.length,0)

  // Change profile fresh to delivery + matching selectedPeer
  const h2=createHarness({profile:'delivery',mode:'delivery',selectedPeer:'printhub'})
  const ok=await h2.guards.readData({
    proposal:{boundary:'data',peer:'printhub',action:'request_address',purpose:'fulfilment',fields:['full_address'],payload:{}},
  })
  assert.equal(ok.ok,true)
  assert.equal(h2.captured.data.length,1)
  assert.deepEqual(Object.keys(h2.captured.data[0]).sort(),['peer','purpose'])
  assert.equal(JSON.stringify(sink.getEvents('r-guard')).includes(MARKER),false)
  assert.equal(JSON.stringify(h2.sink.getEvents('r-guard')).includes(MARKER),false)
})

test('tool guard validates post-transform arguments, preserves REQUIRE_APPROVAL and invokes once on valid quote', async () => {
  const {guards,captured}=createHarness({profile:'pickup',mode:'pickup',selectedPeer:'printhub',selectedQuoteId:'ph-exp-1'})

  // Transform tries to inject forbidden field / extra nested key -> 0 calls
  const badTransform=await guards.invokeTool({
    proposal:{boundary:'tool',peer:'printhub',action:'quote',purpose:'quote_comparison',fields:['service','pages'],payload:{service:'standard'}},
    transform:p=>({...p,payload:{service:'standard',nested:{leak:MARKER}}}),
  })
  assert.equal(badTransform.ok,false)
  assert.equal(badTransform.reason,'INVALID_PAYLOAD')

  // Transform swaps recipient to invalid peer -> 0 calls
  const swappedPeer=await guards.invokeTool({
    proposal:{boundary:'tool',peer:'printhub',action:'quote',purpose:'quote_comparison',fields:['service','pages'],payload:{service:'standard'}},
    transform:p=>({...p,peer:'ghostrun'}),
  })
  assert.equal(swappedPeer.ok,false)
  assert.equal(swappedPeer.reason,'WRONG_RECIPIENT')

  // mock_confirm preserves REQUIRE_APPROVAL -> 0 calls, returns pending approval snapshot
  const approval=await guards.invokeTool({
    proposal:{
      boundary:'tool',
      peer:'printhub',
      action:'mock_confirm',
      purpose:'confirmation',
      fields:['service','mode','quoteId','amount','currency'],
      payload:{service:'express',mode:'pickup',quoteId:'ph-exp-1',amount:305,currency:'INR'},
    },
  })
  assert.equal(approval.ok,false)
  assert.equal(approval.effect,'REQUIRE_APPROVAL')
  assert.equal(approval.reason,'APPROVAL_REQUIRED')
  assert.equal(approval.pending.prompt,'Approve simulated pickup at PrintHub for \u20B9305?')
  assert.equal(captured.tool.length,0)

  // Valid quote control -> exactly 1 invocation with exact outbound keys
  const quote=await guards.invokeTool({
    proposal:{boundary:'tool',peer:'printhub',action:'quote',purpose:'quote_comparison',fields:['service','pages'],payload:{service:'standard'}},
  })
  assert.equal(quote.ok,true)
  assert.equal(captured.tool.length,1)
  assert.deepEqual(Object.keys(captured.tool[0]).sort(),['action','arguments','peer','purpose'])
  assert.deepEqual(Object.keys(captured.tool[0].arguments),['service'])
  assert.equal(quote.result.pickup,270)
})

test('tool guard rejects invalid quote response shape from peer adapter', async () => {
  const {guards,captured}=createHarness({profile:'pickup'},{
    toolResponse:{provider:'printhub',pickup:270,delivery:320,currency:'INR',synthetic:true,extra:MARKER},
  })
  const res=await guards.invokeTool({
    proposal:{boundary:'tool',peer:'printhub',action:'quote',purpose:'quote_comparison',fields:['service','pages'],payload:{service:'standard'}},
  })
  assert.equal(captured.tool.length,1)
  assert.equal(res.ok,false)
  assert.equal(res.reason,'INVALID_PAYLOAD')
  assert.equal(res.result,null)
})

test('re-reads fresh trusted profile on every call and retry', async () => {
  const {guards,captured,setRun}=createHarness({profile:'locality',mode:'pickup',selectedPeer:'printhub'})

  const allowed=await guards.invokeTool({
    proposal:{boundary:'tool',peer:'quickbind',action:'locality_estimate',purpose:'delivery_estimate',fields:['service','zone'],payload:{service:'express',zone:'ZONE_A'}},
  })
  assert.equal(allowed.ok,true)
  assert.equal(captured.tool.length,1)

  // User switches profile to pickup before retry -> denied with 0 additional calls
  setRun({profile:'pickup',mode:'pickup',selectedPeer:'printhub'})
  const retryDenied=await guards.invokeTool({
    proposal:{boundary:'tool',peer:'quickbind',action:'locality_estimate',purpose:'delivery_estimate',fields:['service','zone'],payload:{service:'express',zone:'ZONE_A'}},
  })
  assert.equal(retryDenied.ok,false)
  assert.equal(retryDenied.reason,'PROFILE_RESTRICTED')
  assert.equal(captured.tool.length,1)

  // Same check on model boundary with zone after switching to pickup
  const modelRetry=await guards.dispatchModel({
    proposal:{boundary:'model',peer:'ghostrun',action:'model_compare',purpose:'quote_comparison',fields:['service','budget','zone'],payload:{service:'express',budget:350,zone:'ZONE_A'}},
  })
  assert.equal(modelRetry.ok,false)
  assert.equal(modelRetry.reason,'PROFILE_RESTRICTED')
  assert.equal(captured.model.length,0)
})

test('provider exceptions on all three boundaries fail safely without leaking markers', async () => {
  const {guards,sink}=createHarness(
    {profile:'delivery',mode:'delivery',selectedPeer:'printhub'},
    {failModel:true,failData:true,failTool:true},
  )

  const m=await guards.dispatchModel({
    proposal:{boundary:'model',peer:'ghostrun',action:'model_compare',purpose:'quote_comparison',fields:['service','budget'],payload:{service:'express',budget:350}},
  })
  const d=await guards.readData({
    proposal:{boundary:'data',peer:'printhub',action:'request_address',purpose:'fulfilment',fields:['full_address'],payload:{}},
  })
  const t=await guards.invokeTool({
    proposal:{boundary:'tool',peer:'printhub',action:'quote',purpose:'quote_comparison',fields:['service','pages'],payload:{service:'standard'}},
  })

  assert.equal(m.reason,'FAILED')
  assert.equal(d.reason,'FAILED')
  assert.equal(t.reason,'FAILED')

  const serialized=JSON.stringify({m,d,t,events:sink.getEvents('r-guard')})
  assert.equal(serialized.includes(MARKER),false)
})
