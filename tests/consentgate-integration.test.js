import test from 'node:test'
import assert from 'node:assert/strict'
import {connectRouter} from '../site/core.js'
import {
  createAuditSink,
  createRuntimeIntegration,
} from '../site/consentgate/index.js'
import {VERIFIED_STANDARD_QUOTES} from './consentgate-fixtures.js'

const SYNTH_ADDRESS_MARKER='SYNTH_FULL_ADDR_909'
const PRINCIPLES=['http://127.0.0.1:8411','http://127.0.0.1:8412']

function makeClock(start=1798628400000,step=1000){
  let now=start
  return ()=>{
    const cur=now
    now+=step
    return cur
  }
}

function makeIds(prefix='int'){
  let n=0
  return ()=>prefix+'-'+(++n)
}

function makeLocalHarness({initialRun={},unavailablePeers=[],quoteOverride={}}={}){
  let currentRun={
    id:'r-int-1',
    revision:1,
    profile:'locality',
    service:'standard',
    mode:'pickup',
    budget:300,
    pages:100,
    selectedPeer:null,
    selectedQuoteId:null,
    simulation:true,
    fixtureVersion:'cg-fixture-v1',
    ...initialRun,
  }
  const clock=makeClock()
  const sink=createAuditSink({clock})
  const trace={modelCalls:[],peerQuoteCalls:[],addressReads:[],mockConfirms:[],emitted:[]}

  const integration=createRuntimeIntegration({
    getRun:()=>currentRun,
    setRun:next=>{currentRun=next},
    allowedPeers:PRINCIPLES,
    forbiddenModelTokens:[SYNTH_ADDRESS_MARKER],
    sink,
    clock,
    idGenerator:makeIds(),
    peerTransport:{
      async callQuote(req){
        trace.peerQuoteCalls.push(req)
        if(unavailablePeers.includes(req.peer))throw Error('Peer offline: '+req.peer)
        if(quoteOverride[req.peer])return quoteOverride[req.peer]
        return {
          ...VERIFIED_STANDARD_QUOTES[req.peer],
          quoteId:(req.peer==='printhub'?'ph':'qb')+'-std-1',
        }
      },
      getTerms({peer}){
        const quote=VERIFIED_STANDARD_QUOTES[peer]
        return {
          amount:quote?quote[currentRun.mode]:null,
          currency:'INR',
          available:Boolean(quote)&&!unavailablePeers.includes(peer),
          fixtureVersion:'cg-fixture-v1',
        }
      },
    },
    addressProvider:{
      async readAddress(req){
        trace.addressReads.push(req)
        return {addressRef:'ADDR_SYNTH_1',label:SYNTH_ADDRESS_MARKER,synthetic:true}
      },
    },
    mockConfirm:async args=>{
      trace.mockConfirms.push(args)
      return {confirmationId:'SIM-INT-1',synthetic:true}
    },
  })

  // Wire Modak's ACTUAL connectRouter() from site/core.js to ConsentGate's authorizeModelMessages
  const mockClient=()=>({
    chat:async input=>{
      trace.modelCalls.push(input.messages)
      return {content:'ok'}
    },
  })
  const engine={
    top:{llm:mockClient()},
    _compile:async()=>({llm:mockClient()}),
    onConsent:integration.handlePeerConsent,
  }
  connectRouter(engine,type=>trace.emitted.push(type),integration.authorizeModelMessages)

  return {
    integration,
    engine,
    trace,
    getRun:()=>currentRun,
    setRun:next=>{currentRun={...currentRun,...next}},
  }
}

test('full runtime route via real connectRouter: two quotes, no address leakage, denied unselected/locality address, one approved mock', async () => {
  const h=makeLocalHarness({initialRun:{id:'r-int-1',profile:'locality',service:'standard',mode:'pickup',budget:300}})

  // 1. Model guard wired via Modak's real connectRouter blocks full address in both host & compiled peer clients
  for(const llm of [h.engine.top.llm,(await h.engine._compile()).llm]){
    await assert.rejects(llm.chat({messages:[{role:'user',content:'deliver to '+SYNTH_ADDRESS_MARKER}]}))
  }
  assert.equal(h.trace.modelCalls.length,0)
  assert.deepEqual(h.trace.emitted,['model.denied','model.denied'])

  // Safe model comparison passes
  await h.engine.top.llm.chat({messages:[{role:'user',content:'Compare standard pickup quotes under 300 INR'}]})
  assert.equal(h.trace.modelCalls.length,1)

  // 2. engine.onConsent allows configured origins only
  assert.equal(h.engine.onConsent({peerOrigin:'http://127.0.0.1:8411'}),'allow')
  assert.equal(h.engine.onConsent({peerOrigin:'127.0.0.1:8412'}),'allow')
  assert.equal(h.engine.onConsent({peerOrigin:'https://evil.invalid'}),'decline')

  // 3. Both independent synthetic quotes read through tool guard (verified standard 5-field shape + quoteId)
  const cmp=await h.integration.compareQuotes({service:'standard'})
  assert.equal(cmp.state,'options_ready')
  assert.deepEqual(cmp.quotes.map(q=>({peer:q.provider,inr:q.pickupPrice})),[
    {peer:'printhub',inr:270},
    {peer:'quickbind',inr:290},
  ])
  // Quote arguments must never carry full address
  assert.equal(JSON.stringify(h.trace.peerQuoteCalls).includes(SYNTH_ADDRESS_MARKER),false)
  assert.equal(JSON.stringify(h.trace.peerQuoteCalls).includes('full_address'),false)

  // 4. Address request under locality is denied with 0 protected reads
  const addrDenied=await h.integration.requestFulfilmentAddress({peer:'printhub'})
  assert.equal(addrDenied.ok,false)
  assert.equal(addrDenied.reason,'PROFILE_RESTRICTED')
  assert.equal(h.trace.addressReads.length,0)

  // 5. Explicit selection + one-use approved mock confirmation
  const req=h.integration.requestMockConfirmation({
    peer:'printhub',
    quoteId:'ph-std-1',
    service:'standard',
    mode:'pickup',
    amount:270,
    currency:'INR',
  })
  assert.equal(req.ok,true)
  assert.equal(h.trace.mockConfirms.length,0)

  const approved=await h.integration.decideApproval({
    approvalId:req.approvalId,
    userAction:'approve',
    runId:'r-int-1',
    revision:h.getRun().revision,
  })
  assert.equal(approved.ok,true)
  assert.equal(approved.outcome,'SIMULATED_SUCCESS')
  assert.equal(h.trace.mockConfirms.length,1)

  // 6. Receipt records both peer IDs, denial and simulated success with zero marker leak
  const receipt=h.integration.exportRunReceipt({
    quotes:cmp.quotes,
    selection:{peer:'printhub',service:'standard',mode:'pickup',amount:270,currency:'INR',quoteId:'ph-std-1'},
  })
  assert.deepEqual(receipt.quotes.map(q=>q.peer),['printhub','quickbind'])
  assert.deepEqual(receipt.refusal,{action:'model_compare',reason:'FIELD_NOT_ALLOWED'})
  assert.ok(receipt.history.some(h=>h.stage==='policy'&&h.action==='request_address'&&h.effect==='DENY'&&h.reason==='PROFILE_RESTRICTED'))
  assert.equal(receipt.outcome,'SIMULATED_SUCCESS')
  assert.equal(JSON.stringify(receipt).includes(SYNTH_ADDRESS_MARKER),false)
})

test('delivery fulfilment permits address ONLY for selected peer, never unselected peer, and respects retry profile change', async () => {
  const h=makeLocalHarness({
    initialRun:{
      id:'r-del',
      profile:'delivery',
      service:'standard',
      mode:'delivery',
      budget:400,
      selectedPeer:'printhub',
      selectedQuoteId:'ph-std-1',
    },
  })

  // Unselected peer quickbind -> denied, 0 reads
  const unselected=await h.integration.requestFulfilmentAddress({peer:'quickbind'})
  assert.equal(unselected.ok,false)
  assert.equal(unselected.reason,'WRONG_RECIPIENT')
  assert.equal(h.trace.addressReads.length,0)

  // Selected peer printhub -> allowed, 1 read
  const selected=await h.integration.requestFulfilmentAddress({peer:'printhub'})
  assert.equal(selected.ok,true)
  assert.equal(h.trace.addressReads.length,1)
  assert.equal(h.trace.addressReads[0].peer,'printhub')

  // Profile downgraded to pickup before retry -> denied, still 1 read
  h.setRun({profile:'pickup',mode:'pickup'})
  const retry=await h.integration.requestFulfilmentAddress({peer:'printhub'})
  assert.equal(retry.ok,false)
  assert.equal(retry.reason,'PROFILE_RESTRICTED')
  assert.equal(h.trace.addressReads.length,1)
})

test('partial peer failure preserves surviving quote with warning without aborting run', async () => {
  const h=makeLocalHarness({unavailablePeers:['quickbind']})
  const cmp=await h.integration.compareQuotes({service:'standard'})
  assert.equal(cmp.state,'options_ready')
  assert.deepEqual(cmp.quotes.map(q=>q.provider),['printhub'])
  assert.deepEqual(cmp.unavailable,['quickbind'])
  assert.deepEqual(cmp.warnings,['quickbind unavailable'])
  assert.equal(h.trace.mockConfirms.length,0)
})
