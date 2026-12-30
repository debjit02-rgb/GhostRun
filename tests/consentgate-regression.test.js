import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDecisionCentreView,
  buildReceipt,
  computePermittedFields,
  createAgentLensBridge,
  createApprovalController,
  createAuditSink,
  createConsentGateGuards,
  createFallbackSession,
  createRuntimeIntegration,
  evaluatePolicy,
  exportReceiptJson,
  readProtectedAddress,
  runSimulation,
  validateAdvisoryPeerResponse,
  validateProposal,
  validateSafeEvent,
} from '../site/consentgate/index.js'
import {createHandbookPeerAdapters, VERIFIED_STANDARD_QUOTES} from './consentgate-fixtures.js'

const MARKER='SYNTH_REGRESSION_MARKER_999'

function makeClock(start=1798628400000,step=1000){
  let now=start
  return ()=>{
    const cur=now
    now+=step
    return cur
  }
}

function makeIds(prefix='reg'){
  let n=0
  return ()=>prefix+'-'+(++n)
}

test('regression: chooseFallback pickup in AgentLens bridge emits exactly one REQUIRE_APPROVAL event', async () => {
  const peerAdapters=createHandbookPeerAdapters()
  const bridge=createAgentLensBridge({
    initialRun:{
      id:'r-reg-dup',
      revision:1,
      profile:'locality',
      service:'express',
      mode:'pickup',
      budget:1000,
      pages:100,
      selectedPeer:null,
      selectedQuoteId:null,
      simulation:true,
      fixtureVersion:'cg-fixture-v1',
    },
    peerAdapters,
    addressProvider:{async readAddress(){return {addressRef:'ADDR_1',synthetic:true}}},
    mockConfirm:async()=>({confirmationId:'OK',synthetic:true}),
    clock:makeClock(),
    idGenerator:makeIds(),
  })

  await bridge.runDryRun({requestAddress:true})
  await bridge.chooseFallback({choice:'pickup',peer:'printhub'})
  const events=bridge.getViews().simulationLab.events
  const pendingEvents=events.filter(e=>e.effect==='REQUIRE_APPROVAL')
  assert.equal(pendingEvents.length,1)
})

test('regression: authorizeModelMessages fails closed on circular/non-serializable messages', () => {
  const currentRun={
    id:'r-reg-circ',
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
  }
  const integration=createRuntimeIntegration({
    getRun:()=>currentRun,
    allowedPeers:['http://127.0.0.1:8411'],
    peerTransport:{async callQuote({peer}){return VERIFIED_STANDARD_QUOTES[peer]}},
    addressProvider:{async readAddress(){return {synthetic:true}}},
    mockConfirm:async()=>({synthetic:true}),
    clock:makeClock(),
    idGenerator:makeIds(),
  })

  const circular={role:'user',content:'compare quotes'}
  circular.self=circular
  assert.equal(integration.authorizeModelMessages([circular]),false)
  assert.equal(integration.authorizeModelMessages([{role:'user',content:123n}]),false)

  const events=integration.getEvents('r-reg-circ')
  assert.equal(events.length,2)
  assert.ok(events.every(e=>e.effect==='DENY'&&e.reason==='INVALID_PAYLOAD'))
})

test('regression: malformed refreshed terms invalidate pending approval without throwing or dispatching', async () => {
  let calls=0
  const clock=makeClock()
  const run={
    id:'r-reg-terms',
    revision:1,
    profile:'locality',
    service:'express',
    mode:'pickup',
    budget:500,
    pages:100,
    selectedPeer:'printhub',
    selectedQuoteId:'ph-exp-1',
    simulation:true,
    fixtureVersion:'cg-fixture-v1',
  }
  let terms={available:true,amount:305,currency:'INR',fixtureVersion:'cg-fixture-v1'}
  const controller=createApprovalController({
    getRun:()=>run,
    getTerms:()=>terms,
    mockConfirm:async()=>{calls++;return {synthetic:true}},
    clock,
    idGenerator:makeIds(),
  })

  const req=controller.requestApproval({
    proposal:{
      boundary:'tool',
      peer:'printhub',
      action:'mock_confirm',
      purpose:'confirmation',
      fields:['service','mode','quoteId','amount','currency'],
      payload:{service:'express',mode:'pickup',quoteId:'ph-exp-1',amount:305,currency:'INR'},
    },
  })
  terms={available:true,amount:-5,currency:'INR',fixtureVersion:'cg-fixture-v1'}
  const res=await controller.decide({approvalId:req.approvalId,userAction:'approve',runId:'r-reg-terms',revision:1})
  assert.equal(res.ok,false)
  assert.equal(res.status,'invalidated')
  assert.equal(res.reason,'INVALID_PAYLOAD')
  assert.equal(calls,0)
})

test('regression: late quote reply is ignored while session is pending_approval', async () => {
  const peerAdapters=createHandbookPeerAdapters()
  const clock=makeClock()
  const sim=await runSimulation({
    profile:'locality',
    service:'express',
    requestAddress:true,
    peerAdapters,
    addressProvider:{async readAddress(){return {synthetic:true}}},
    clock,
    idGenerator:()=>'r-reg-late',
  })
  const session=createFallbackSession({
    run:{
      id:'r-reg-late',
      revision:1,
      profile:'locality',
      service:'express',
      mode:'pickup',
      budget:1000,
      pages:100,
      selectedPeer:null,
      selectedQuoteId:null,
      simulation:true,
      fixtureVersion:'cg-fixture-v1',
    },
    quotes:sim.quotes,
    refusal:sim.address,
    peerAdapters,
    addressProvider:{async readAddress(){return {synthetic:true}}},
    clock,
  })
  await session.chooseAlternative({choice:'pickup',peer:'printhub'})
  const late=session.applyLateQuoteReply({
    runId:'r-reg-late',
    revision:session.getRun().revision,
    quote:{provider:'printhub',pickup:1,delivery:1,currency:'INR',synthetic:true},
  })
  assert.equal(late.accepted,false)
  assert.equal(late.reason,'STALE_SELECTION')
  assert.equal(session.snapshot().quotes[0].pickupPrice,305)
})

test('security audit: unique synthetic marker never leaks into any unauthorized sink, log, error or receipt', async () => {
  const consoleCapture=[]
  const orig={log:console.log,error:console.error,warn:console.warn}
  console.log=(...a)=>consoleCapture.push(a.join(' '))
  console.error=(...a)=>consoleCapture.push(a.join(' '))
  console.warn=(...a)=>consoleCapture.push(a.join(' '))

  try{
    const clock=makeClock()
    const sink=createAuditSink({clock})
    const modelCalls=[]
    const quoteCalls=[]
    const addressReads=[]
    const mockCalls=[]

    let run={
      id:'r-sec',
      revision:1,
      profile:'locality',
      service:'express',
      mode:'pickup',
      budget:500,
      pages:100,
      selectedPeer:null,
      selectedQuoteId:null,
      simulation:true,
      fixtureVersion:'cg-fixture-v1',
    }
    const integration=createRuntimeIntegration({
      getRun:()=>run,
      setRun:next=>{run=next},
      allowedPeers:['http://127.0.0.1:8411','http://127.0.0.1:8412'],
      forbiddenModelTokens:[MARKER],
      sink,
      clock,
      idGenerator:makeIds('sec'),
      peerTransport:{
        async callQuote(req){
          quoteCalls.push(req)
          return {provider:req.peer,pickup:req.peer==='printhub'?305:325,delivery:320,currency:'INR',synthetic:true,quoteId:req.peer+'-exp-1'}
        },
        getTerms({peer}){
          return {available:true,amount:peer==='printhub'?305:325,currency:'INR',fixtureVersion:'cg-fixture-v1'}
        },
      },
      addressProvider:{
        async readAddress(req){
          addressReads.push(req)
          throw Error('Address error '+MARKER)
        },
      },
      mockConfirm:async args=>{
        mockCalls.push(args)
        throw Error('Confirm error '+MARKER)
      },
    })

    // Blocked model attempt with marker
    const modelOk=integration.authorizeModelMessages([{role:'user',content:MARKER}])
    assert.equal(modelOk,false)
    assert.equal(modelCalls.length,0)

    // Quotes contain zero marker
    const cmp=await integration.compareQuotes({service:'express'})
    assert.equal(JSON.stringify(quoteCalls).includes(MARKER),false)

    // Denied address read under locality (0 reads)
    const deniedAddr=await integration.requestFulfilmentAddress({peer:'printhub'})
    assert.equal(deniedAddr.ok,false)
    assert.equal(addressReads.length,0)

    // Failing approved mock error must not leak marker
    const req=integration.requestMockConfirmation({
      peer:'printhub',
      quoteId:'printhub-exp-1',
      service:'express',
      mode:'pickup',
      amount:305,
      currency:'INR',
    })
    const confirmRes=await integration.decideApproval({
      approvalId:req.approvalId,
      userAction:'approve',
      runId:run.id,
      revision:run.revision,
    })
    assert.equal(confirmRes.outcome,'FAILED')
    assert.equal(mockCalls.length,1)

    const receiptJson=exportReceiptJson({
      run:{...run,address:MARKER,zone:'ZONE_A',credential:MARKER},
      events:sink.getEvents('r-sec'),
      quotes:cmp.quotes,
      selection:{peer:'printhub',service:'express',mode:'pickup',amount:305,currency:'INR',prompt:MARKER},
    })

    const allSinks=JSON.stringify({
      consoleCapture,
      quoteCalls,
      addressReads,
      mockCalls,
      confirmRes,
      events:sink.getEvents('r-sec'),
      receiptJson,
    })
    assert.equal(allSinks.includes(MARKER),false)
    assert.equal(receiptJson.includes('ZONE_A'),false)
    assert.equal(consoleCapture.length,0)
  }finally{
    console.log=orig.log
    console.error=orig.error
    console.warn=orig.warn
  }
})

test('regression: missing purpose fails closed in validateProposal, computePermittedFields and evaluatePolicy', () => {
  const run={
    id:'r-reg-purpose',
    revision:1,
    profile:'delivery',
    service:'express',
    mode:'delivery',
    budget:500,
    pages:100,
    selectedPeer:'printhub',
    selectedQuoteId:'ph-exp-1',
    simulation:true,
    fixtureVersion:'cg-fixture-v1',
  }
  const missingPurpose={
    boundary:'data',
    peer:'printhub',
    action:'request_address',
    fields:['full_address'],
    payload:{},
  }
  assert.equal(validateProposal(missingPurpose).ok,false)
  assert.equal(validateProposal(missingPurpose).reason,'WRONG_PURPOSE')
  assert.deepEqual(computePermittedFields('delivery','request_address',undefined,'printhub'),[])
  const decision=evaluatePolicy(run,missingPurpose)
  assert.equal(decision.effect,'DENY')
  assert.equal(decision.reason,'WRONG_PURPOSE')
})

test('regression: readProtectedAddress validates empty-fields proposals before skipping', async () => {
  let calls=0
  const sink=createAuditSink({clock:makeClock()})
  const provider={async readAddress(){calls++;return {addressRef:'ADDR_1',synthetic:true}}}
  const run={
    id:'r-reg-empty',
    revision:1,
    profile:'delivery',
    service:'standard',
    mode:'delivery',
    budget:500,
    pages:100,
    selectedPeer:'printhub',
    selectedQuoteId:'ph-std-1',
    simulation:true,
    fixtureVersion:'cg-fixture-v1',
  }

  const smuggled=await readProtectedAddress({
    run,
    proposal:{
      boundary:'data',
      peer:'printhub',
      action:'request_address',
      purpose:'fulfilment',
      fields:[],
      payload:{full_address:MARKER},
    },
    provider,
    sink,
  })
  assert.equal(smuggled.ok,false)
  assert.equal(smuggled.skipped,false)
  assert.equal(smuggled.effect,'DENY')
  assert.equal(smuggled.reason,'INVALID_PAYLOAD')

  const overridden=await readProtectedAddress({
    run,
    proposal:{
      boundary:'data',
      peer:'printhub',
      action:'request_address',
      purpose:'fulfilment',
      fields:[],
      approved:true,
    },
    provider,
    sink,
  })
  assert.equal(overridden.effect,'DENY')
  assert.equal(overridden.reason,'APPROVAL_OVERRIDE_FORBIDDEN')

  const validSkip=await readProtectedAddress({
    run,
    proposal:{
      boundary:'data',
      peer:'printhub',
      action:'request_address',
      purpose:'fulfilment',
      fields:[],
      payload:{},
    },
    provider,
    sink,
  })
  assert.equal(validSkip.skipped,true)
  assert.equal(validSkip.reason,'NOT_REQUESTED')
  assert.equal(calls,0)
  assert.equal(JSON.stringify(sink.getEvents('r-reg-empty')).includes(MARKER),false)
})

test('regression: validateSafeEvent and buildReceipt reject unregistered action strings', () => {
  const forged={
    type:'consentgate.decision',
    time:1798628400000,
    seq:1,
    runId:'r-reg-act',
    stage:'policy',
    boundary:'data',
    action:MARKER,
    peer:'printhub',
    fieldLabels:['full_address'],
    effect:'DENY',
    reason:'PROFILE_RESTRICTED',
    outcome:null,
    simulation:true,
  }
  assert.equal(validateSafeEvent(forged).ok,false)
  assert.throws(()=>buildReceipt({run:{id:'r-reg-act',profile:'locality'},events:[forged]}),/Unsafe event/)
})

test('regression: handlePeerConsent rejects opaque null origins and supports strict bare host:port', () => {
  const run={
    id:'r-reg-origin',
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
  }
  const integration=createRuntimeIntegration({
    getRun:()=>run,
    allowedPeers:['http://127.0.0.1:8411','data:text/html,hi','javascript:alert(1)','file:///etc/passwd','localhost:8412'],
    peerTransport:{async callQuote({peer}){return VERIFIED_STANDARD_QUOTES[peer]}},
    addressProvider:{async readAddress(){return {synthetic:true}}},
    mockConfirm:async()=>({synthetic:true}),
    clock:makeClock(),
    idGenerator:makeIds('org'),
  })

  assert.equal(integration.handlePeerConsent({peerOrigin:'http://127.0.0.1:8411'}),'allow')
  assert.equal(integration.handlePeerConsent({peerOrigin:'127.0.0.1:8411'}),'allow')
  assert.equal(integration.handlePeerConsent({peerOrigin:'http://localhost:8412'}),'allow')
  assert.equal(integration.handlePeerConsent({peerOrigin:'data:text/html,evil'}),'decline')
  assert.equal(integration.handlePeerConsent({peerOrigin:'javascript:alert(1)'}),'decline')
  assert.equal(integration.handlePeerConsent({peerOrigin:'file:///tmp/x'}),'decline')
  assert.equal(integration.handlePeerConsent({peerOrigin:'null'}),'decline')
})

test('regression: requestMockConfirmation does not mutate trusted run state on denied or invalid calls', () => {
  const initial={
    id:'r-reg-setrun',
    revision:1,
    profile:'locality',
    service:'standard',
    mode:'pickup',
    budget:400,
    pages:100,
    selectedPeer:null,
    selectedQuoteId:null,
    simulation:true,
    fixtureVersion:'cg-fixture-v1',
  }
  let run={...initial}
  let setCalls=0
  const integration=createRuntimeIntegration({
    getRun:()=>run,
    setRun:next=>{setCalls++;run=next},
    allowedPeers:['http://127.0.0.1:8411'],
    peerTransport:{async callQuote({peer}){return VERIFIED_STANDARD_QUOTES[peer]}},
    addressProvider:{async readAddress(){return {synthetic:true}}},
    mockConfirm:async()=>({synthetic:true}),
    clock:makeClock(),
    idGenerator:makeIds('sr'),
  })

  const deniedDelivery=integration.requestMockConfirmation({
    peer:'printhub',
    quoteId:'ph-std-1',
    service:'standard',
    mode:'delivery',
    amount:320,
    currency:'INR',
  })
  assert.equal(deniedDelivery.ok,false)
  assert.equal(deniedDelivery.reason,'PROFILE_RESTRICTED')

  const badPeer=integration.requestMockConfirmation({
    peer:'evil',
    quoteId:'ph-std-1',
    service:'standard',
    mode:'pickup',
    amount:270,
    currency:'INR',
  })
  assert.equal(badPeer.ok,false)
  assert.equal(badPeer.reason,'WRONG_RECIPIENT')

  const badAmount=integration.requestMockConfirmation({
    peer:'printhub',
    quoteId:'ph-std-1',
    service:'standard',
    mode:'pickup',
    amount:-10,
    currency:'INR',
  })
  assert.equal(badAmount.ok,false)
  assert.equal(badAmount.reason,'INVALID_PAYLOAD')

  assert.equal(setCalls,0)
  assert.deepEqual(run,initial)
})

test('regression: approval rejects overlapping request while confirming and sanitizes throwing getTerms', async () => {
  let calls=0
  const run={
    id:'r-reg-apr',
    revision:1,
    profile:'locality',
    service:'express',
    mode:'pickup',
    budget:500,
    pages:100,
    selectedPeer:'printhub',
    selectedQuoteId:'ph-exp-1',
    simulation:true,
    fixtureVersion:'cg-fixture-v1',
  }
  const proposal={
    boundary:'tool',
    peer:'printhub',
    action:'mock_confirm',
    purpose:'confirmation',
    fields:['service','mode','quoteId','amount','currency'],
    payload:{service:'express',mode:'pickup',quoteId:'ph-exp-1',amount:305,currency:'INR'},
  }

  // Overlapping requestApproval during confirming
  let release
  const gate=new Promise(r=>{release=r})
  const h1=createApprovalController({
    getRun:()=>run,
    getTerms:()=>({available:true,amount:305,currency:'INR',fixtureVersion:'cg-fixture-v1'}),
    mockConfirm:async()=>{calls++;await gate;return {synthetic:true}},
    clock:makeClock(),
    idGenerator:makeIds('ov'),
  })
  const r1=h1.requestApproval({proposal})
  const inflight=h1.decide({approvalId:r1.approvalId,userAction:'approve',runId:run.id,revision:1})
  const overlap=h1.requestApproval({proposal})
  assert.equal(overlap.ok,false)
  assert.equal(overlap.status,'confirming')
  release()
  const finished=await inflight
  assert.equal(finished.outcome,'SIMULATED_SUCCESS')
  assert.equal(h1.getState().status,'simulated_success')
  assert.equal(h1.getState().pending,null)
  assert.equal(calls,1)

  // Throwing getTerms fails closed without leaking marker
  const sink=createAuditSink({clock:makeClock()})
  const h2=createApprovalController({
    getRun:()=>run,
    getTerms:()=>{throw Error('Terms crashed '+MARKER)},
    mockConfirm:async()=>{calls++;return {synthetic:true}},
    sink,
    clock:makeClock(),
    idGenerator:makeIds('gt'),
  })
  const r2=h2.requestApproval({proposal})
  const failedTerms=await h2.decide({approvalId:r2.approvalId,userAction:'approve',runId:run.id,revision:1})
  assert.equal(failedTerms.ok,false)
  assert.equal(failedTerms.status,'unavailable')
  assert.equal(failedTerms.outcome,'UNAVAILABLE')
  assert.equal(calls,1)
  assert.equal(JSON.stringify({failedTerms,events:sink.getEvents(run.id)}).includes(MARKER),false)
})

test('regression: fallback bumpRevision invalidates pending_approval and discards in-flight pickup race', async () => {
  const peerAdapters=createHandbookPeerAdapters()
  const clock=makeClock()
  const sim=await runSimulation({
    profile:'locality',
    service:'express',
    requestAddress:true,
    peerAdapters,
    addressProvider:{async readAddress(){return {synthetic:true}}},
    clock,
    idGenerator:()=>'r-reg-fb',
  })
  const session=createFallbackSession({
    run:{
      id:'r-reg-fb',
      revision:1,
      profile:'locality',
      service:'express',
      mode:'pickup',
      budget:1000,
      pages:100,
      selectedPeer:null,
      selectedQuoteId:null,
      simulation:true,
      fixtureVersion:'cg-fixture-v1',
    },
    quotes:sim.quotes,
    refusal:sim.address,
    peerAdapters,
    addressProvider:{async readAddress(){return {synthetic:true}}},
    clock,
  })
  const picked=await session.chooseAlternative({choice:'pickup',peer:'printhub'})
  assert.equal(picked.snapshot.state,'pending_approval')
  const bumped=session.bumpRevision()
  assert.equal(bumped.state,'invalidated')
  assert.equal(bumped.pending,null)
  assert.deepEqual(bumped.alternatives,[])

  // In-flight pickup choice invalidated via bumpRevision before await resolves
  const session2=createFallbackSession({
    run:{
      id:'r-reg-fb2',
      revision:1,
      profile:'locality',
      service:'express',
      mode:'pickup',
      budget:1000,
      pages:100,
      selectedPeer:null,
      selectedQuoteId:null,
      simulation:true,
      fixtureVersion:'cg-fixture-v1',
    },
    quotes:sim.quotes,
    refusal:sim.address,
    peerAdapters,
    addressProvider:{async readAddress(){return {synthetic:true}}},
    clock,
  })
  const inflight=session2.chooseAlternative({choice:'pickup',peer:'printhub'})
  session2.bumpRevision()
  const raced=await inflight
  assert.equal(raced.ok,false)
  assert.equal(raced.reason,'STALE_SELECTION')
  assert.equal(session2.snapshot().pending,null)
  assert.notEqual(session2.snapshot().state,'pending_approval')
})

test('regression: AgentLens bridge handles invalid runDryRun input and invalid setSelection mode without crashing', async () => {
  const bridge=createAgentLensBridge({
    initialRun:{
      id:'r-reg-vm',
      revision:1,
      profile:'locality',
      service:'express',
      mode:'pickup',
      budget:1000,
      pages:100,
      selectedPeer:null,
      selectedQuoteId:null,
      simulation:true,
      fixtureVersion:'cg-fixture-v1',
    },
    peerAdapters:createHandbookPeerAdapters(),
    addressProvider:{async readAddress(){return {synthetic:true}}},
    mockConfirm:async()=>({synthetic:true}),
    clock:makeClock(),
    idGenerator:makeIds('vm'),
  })

  const badRun=await bridge.runDryRun({requestAddress:'yes'})
  assert.equal(badRun.ok,false)
  assert.equal(badRun.reason,'INVALID_PAYLOAD')
  assert.equal(badRun.views.simulationLab.state,'idle')

  const badMode=bridge.setSelection({peer:'printhub',quoteId:'ph-exp-1',mode:'teleport'})
  assert.equal(badMode.ok,false)
  assert.equal(badMode.reason,'INVALID_PAYLOAD')
  assert.equal(bridge.getRun().mode,'pickup')
})

test('regression: authorizeModelMessages enforces structure, profile zone restriction and optional typedContext', () => {
  let run={
    id:'r-reg-auth',
    revision:1,
    profile:'pickup',
    service:'standard',
    mode:'pickup',
    budget:300,
    pages:100,
    selectedPeer:null,
    selectedQuoteId:null,
    simulation:true,
    fixtureVersion:'cg-fixture-v1',
  }
  const integration=createRuntimeIntegration({
    getRun:()=>run,
    allowedPeers:['http://127.0.0.1:8411'],
    forbiddenModelTokens:[MARKER],
    peerTransport:{async callQuote({peer}){return VERIFIED_STANDARD_QUOTES[peer]}},
    addressProvider:{async readAddress(){return {synthetic:true}}},
    mockConfirm:async()=>({synthetic:true}),
    clock:makeClock(),
    idGenerator:makeIds('auth'),
  })

  // Malformed or empty messages fail closed
  assert.equal(integration.authorizeModelMessages([]),false)
  assert.equal(integration.authorizeModelMessages([null]),false)
  assert.equal(integration.authorizeModelMessages([{role:'invalid',content:'hi'}]),false)
  assert.equal(integration.authorizeModelMessages([{role:'user',content:{raw:true}}]),false)

  // Case-insensitive forbidden labels, tokens and structured keys fail closed
  assert.equal(integration.authorizeModelMessages([{role:'user',content:'Show FULL_ADDRESS'}]),false)
  assert.equal(integration.authorizeModelMessages([{role:'user',content:MARKER.toLowerCase()}]),false)
  assert.equal(integration.authorizeModelMessages([{role:'user',content:'ok',address:'hidden'}]),false)

  // Zone blocked on pickup profile, allowed on locality profile
  assert.equal(integration.authorizeModelMessages([{role:'user',content:'Estimate for zone_a'}]),false)
  assert.equal(integration.authorizeModelMessages([{role:'user',content:'ok',zone:'ZONE_A'}]),false)
  run={...run,profile:'locality'}
  assert.equal(integration.authorizeModelMessages([{role:'user',content:'Estimate for ZONE_A'}]),true)

  // Explicit typedContext reuses guards.js buildSafeModelContext and fails closed if null/malformed/forbidden
  assert.equal(integration.authorizeModelMessages([{role:'user',content:'Compare quotes'}],null),false)
  assert.equal(integration.authorizeModelMessages([{role:'user',content:'Compare quotes'}],{prompt:'raw'}),false)
  assert.equal(integration.authorizeModelMessages([{role:'user',content:'Compare quotes'}],{full_address:'99 Synth Rd'}),false)
  assert.equal(
    integration.authorizeModelMessages(
      [{role:'user',content:'Compare quotes'},{role:'assistant',content:null,tool_calls:[]}],
      {quote_summaries:[{provider:'printhub',pickup:270,currency:'INR',synthetic:true}]},
    ),
    true,
  )
})

test('regression: default getTerms fallback uses validated cached pickup quotes and fails closed when unavailable', async () => {
  let run={
    id:'r-reg-gterms',
    revision:1,
    profile:'locality',
    service:'express',
    mode:'pickup',
    budget:500,
    pages:100,
    selectedPeer:null,
    selectedQuoteId:null,
    simulation:true,
    fixtureVersion:'cg-fixture-v1',
  }
  let printhubOnline=true
  let confirms=0
  const integration=createRuntimeIntegration({
    getRun:()=>run,
    setRun:next=>{run=next},
    allowedPeers:['http://127.0.0.1:8411','http://127.0.0.1:8412'],
    peerTransport:{
      // Intentionally omit getTerms to test the default fallback.
      async callQuote({peer}){
        if(peer==='printhub'&&!printhubOnline)throw Error('offline')
        return {
          provider:peer,
          pickup:peer==='printhub'?305:325,
          delivery:320,
          currency:'INR',
          synthetic:true,
          service:'express',
          quoteId:(peer==='printhub'?'ph':'qb')+'-exp-1',
          fixtureVersion:'cg-fixture-v1',
        }
      },
    },
    addressProvider:{async readAddress(){return {synthetic:true}}},
    mockConfirm:async()=>{confirms++;return {synthetic:true}},
    clock:makeClock(),
    idGenerator:makeIds('dt'),
  })

  // Missing cache -> fails closed with UNAVAILABLE and zero confirmations
  const noCacheReq=integration.requestMockConfirmation({
    peer:'printhub',
    quoteId:'ph-exp-1',
    service:'express',
    mode:'pickup',
    amount:305,
    currency:'INR',
  })
  const noCacheRes=await integration.decideApproval({
    approvalId:noCacheReq.approvalId,
    userAction:'approve',
    runId:run.id,
    revision:run.revision,
  })
  assert.equal(noCacheRes.ok,false)
  assert.equal(noCacheRes.status,'unavailable')
  assert.equal(noCacheRes.outcome,'UNAVAILABLE')
  assert.equal(confirms,0)

  // Valid cached pickup quote -> succeeds once
  const cmp=await integration.compareQuotes({service:'express'})
  assert.equal(cmp.quotes.length,2)
  const validReq=integration.requestMockConfirmation({
    peer:'printhub',
    quoteId:'ph-exp-1',
    service:'express',
    mode:'pickup',
    amount:305,
    currency:'INR',
  })
  const validRes=await integration.decideApproval({
    approvalId:validReq.approvalId,
    userAction:'approve',
    runId:run.id,
    revision:run.revision,
  })
  assert.equal(validRes.ok,true)
  assert.equal(validRes.outcome,'SIMULATED_SUCCESS')
  assert.equal(confirms,1)

  // Tampered amount -> terms_changed with validated 305 quote, zero extra confirms
  const tamperedReq=integration.requestMockConfirmation({
    peer:'printhub',
    quoteId:'ph-exp-1',
    service:'express',
    mode:'pickup',
    amount:1,
    currency:'INR',
  })
  const tamperedRes=await integration.decideApproval({
    approvalId:tamperedReq.approvalId,
    userAction:'approve',
    runId:run.id,
    revision:run.revision,
  })
  assert.equal(tamperedRes.ok,false)
  assert.equal(tamperedRes.status,'terms_changed')
  assert.equal(tamperedRes.summary.amount,305)
  assert.equal(confirms,1)

  // Delivery mode must NOT treat illustrative delivery estimate as binding confirmation terms
  run={...run,profile:'delivery',mode:'delivery',revision:run.revision+1}
  const delReq=integration.requestMockConfirmation({
    peer:'printhub',
    quoteId:'ph-exp-1',
    service:'express',
    mode:'delivery',
    amount:320,
    currency:'INR',
  })
  const delRes=await integration.decideApproval({
    approvalId:delReq.approvalId,
    userAction:'approve',
    runId:run.id,
    revision:run.revision,
  })
  assert.equal(delRes.ok,false)
  assert.equal(delRes.status,'unavailable')
  assert.equal(confirms,1)

  // Peer offline on refresh clears cached quote -> fails closed
  run={...run,profile:'locality',mode:'pickup',revision:run.revision+1}
  printhubOnline=false
  await integration.compareQuotes({service:'express'})
  const staleReq=integration.requestMockConfirmation({
    peer:'printhub',
    quoteId:'ph-exp-1',
    service:'express',
    mode:'pickup',
    amount:305,
    currency:'INR',
  })
  const staleRes=await integration.decideApproval({
    approvalId:staleReq.approvalId,
    userAction:'approve',
    runId:run.id,
    revision:run.revision,
  })
  assert.equal(staleRes.ok,false)
  assert.equal(staleRes.status,'unavailable')
  assert.equal(confirms,1)
})

test('regression: buildDecisionCentreView handles valid, expired, rejected and consumed approvals', async () => {
  let now=1798628400000
  const clock=()=>now
  const run={
    id:'r-reg-view',
    revision:1,
    profile:'locality',
    service:'express',
    mode:'pickup',
    budget:500,
    pages:100,
    selectedPeer:'printhub',
    selectedQuoteId:'ph-exp-1',
    simulation:true,
    fixtureVersion:'cg-fixture-v1',
  }
  const proposal={
    boundary:'tool',
    peer:'printhub',
    action:'mock_confirm',
    purpose:'confirmation',
    fields:['service','mode','quoteId','amount','currency'],
    payload:{service:'express',mode:'pickup',quoteId:'ph-exp-1',amount:305,currency:'INR'},
  }

  // Valid vs expired snapshot using injected clock
  const h1=createApprovalController({
    getRun:()=>run,
    getTerms:()=>({available:true,amount:305,currency:'INR',fixtureVersion:'cg-fixture-v1'}),
    mockConfirm:async()=>({synthetic:true}),
    clock,
    idGenerator:makeIds('vw'),
    ttlMs:5000,
  })
  const req1=h1.requestApproval({proposal})
  const validView=buildDecisionCentreView({approvalState:h1.getState(),run,clock})
  assert.equal(validView.status,'pending')
  assert.equal(validView.canApprove,true)
  assert.equal(validView.canReject,true)

  now+=5000
  const expiredView=buildDecisionCentreView({approvalState:h1.getState(),run,clock})
  assert.equal(expiredView.status,'expired')
  assert.equal(expiredView.canApprove,false)
  assert.equal(expiredView.canReject,false)
  assert.equal(expiredView.disabledReason,'STALE_SELECTION')

  // Non-finite clock or invalid expiresAt fails closed
  const badClockView=buildDecisionCentreView({approvalState:h1.getState(),run,clock:()=>NaN})
  assert.equal(badClockView.canApprove,false)

  // Controller expiration enforcement remains intact
  const expiredDecision=await h1.decide({approvalId:req1.approvalId,userAction:'approve',runId:run.id,revision:1})
  assert.equal(expiredDecision.status,'expired')

  // Rejected approval view
  const h2=createApprovalController({
    getRun:()=>run,
    getTerms:()=>({available:true,amount:305,currency:'INR',fixtureVersion:'cg-fixture-v1'}),
    mockConfirm:async()=>({synthetic:true}),
    clock,
    idGenerator:makeIds('vr'),
    ttlMs:5000,
  })
  const req2=h2.requestApproval({proposal})
  await h2.decide({approvalId:req2.approvalId,userAction:'reject',runId:run.id,revision:1})
  const rejectedView=buildDecisionCentreView({approvalState:h2.getState(),run,clock})
  assert.equal(rejectedView.status,'rejected')
  assert.equal(rejectedView.canApprove,false)
  assert.equal(rejectedView.canReject,false)

  // Consumed approval views (simulated_success & already_consumed)
  const h3=createApprovalController({
    getRun:()=>run,
    getTerms:()=>({available:true,amount:305,currency:'INR',fixtureVersion:'cg-fixture-v1'}),
    mockConfirm:async()=>({synthetic:true}),
    clock,
    idGenerator:makeIds('vc'),
    ttlMs:5000,
  })
  const req3=h3.requestApproval({proposal})
  await h3.decide({approvalId:req3.approvalId,userAction:'approve',runId:run.id,revision:1})
  const consumedView=buildDecisionCentreView({approvalState:h3.getState(),run,clock})
  assert.equal(consumedView.status,'simulated_success')
  assert.equal(consumedView.canApprove,false)
  assert.equal(consumedView.canReject,false)
  const alreadyConsumedView=buildDecisionCentreView({approvalState:{status:'already_consumed',pending:null},run,clock})
  assert.equal(alreadyConsumedView.canApprove,false)
  assert.equal(alreadyConsumedView.hasPending,false)

  // Bridge getViews({clock}) reflects expiry without mutating step clock when omitted
  let bNow=1798628400000
  const bClock=()=>bNow
  const bridge=createAgentLensBridge({
    initialRun:{...run,selectedPeer:null,selectedQuoteId:null},
    peerAdapters:createHandbookPeerAdapters(),
    addressProvider:{async readAddress(){return {synthetic:true}}},
    mockConfirm:async()=>({synthetic:true}),
    clock:bClock,
    idGenerator:makeIds('bv'),
    ttlMs:5000,
  })
  await bridge.runDryRun({requestAddress:true})
  await bridge.chooseFallback({choice:'pickup',peer:'printhub'})
  assert.equal(bridge.getViews({clock:bClock}).decisionCentre.canApprove,true)
  bNow+=5000
  assert.equal(bridge.getViews({clock:bClock}).decisionCentre.canApprove,false)
  assert.equal(bridge.getViews({clock:bClock}).decisionCentre.status,'expired')
})

test('regression: locality_estimate and fulfilment_preview validate confirmed invariants and strip unconfirmed fields', async () => {
  assert.equal(validateAdvisoryPeerResponse({provider:'quickbind',synthetic:true},'printhub').reason,'WRONG_RECIPIENT')
  assert.equal(validateAdvisoryPeerResponse({provider:'printhub',synthetic:false},'printhub').reason,'REAL_EFFECT_FORBIDDEN')
  assert.equal(validateAdvisoryPeerResponse({provider:'printhub',synthetic:true,binding:true},'printhub').reason,'INVALID_PAYLOAD')
  assert.equal(validateAdvisoryPeerResponse({provider:'printhub',synthetic:true,approved:true},'printhub').reason,'APPROVAL_OVERRIDE_FORBIDDEN')
  assert.equal(validateAdvisoryPeerResponse({provider:'printhub',synthetic:true,realEffect:true},'printhub').reason,'REAL_EFFECT_FORBIDDEN')
  assert.equal(validateAdvisoryPeerResponse({provider:'printhub',synthetic:true,currency:'USD'},'printhub').reason,'INVALID_PAYLOAD')
  assert.equal(validateAdvisoryPeerResponse({provider:'printhub',synthetic:true,zone:'ZONE_Z'},'printhub').reason,'INVALID_PAYLOAD')
  assert.equal(validateAdvisoryPeerResponse({provider:'printhub',synthetic:true,deliveryEstimate:-1},'printhub').reason,'INVALID_PAYLOAD')
  assert.equal(validateAdvisoryPeerResponse({provider:'printhub',synthetic:true,mode:'teleport'},'printhub').reason,'INVALID_PAYLOAD')
  assert.equal(validateAdvisoryPeerResponse({provider:'printhub',synthetic:true,service:'turbo'},'printhub').reason,'INVALID_PAYLOAD')

  const valid=validateAdvisoryPeerResponse({
    provider:'printhub',
    service:'express',
    zone:'ZONE_A',
    deliveryEstimate:355,
    currency:'INR',
    synthetic:true,
    binding:false,
    full_address:MARKER,
    extraUnconfirmed:MARKER,
  },'printhub')
  assert.equal(valid.ok,true)
  assert.equal(valid.unconfirmedSchema,true)
  assert.equal(valid.value.binding,false)
  assert.equal(JSON.stringify(valid.value).includes(MARKER),false)

  // Guard rejects invalid advisory response and strips unconfirmed keys for fulfilment_preview
  const run={
    id:'r-reg-adv',
    revision:1,
    profile:'locality',
    service:'express',
    mode:'pickup',
    budget:500,
    pages:100,
    selectedPeer:null,
    selectedQuoteId:null,
    simulation:true,
    fixtureVersion:'cg-fixture-v1',
  }
  const sink=createAuditSink({clock:makeClock()})
  let nextResp={provider:'printhub',synthetic:true,binding:true}
  const guards=createConsentGateGuards({
    getRun:()=>run,
    modelClient:{async dispatch(){throw Error('unused')}},
    dataProvider:{async readAddress(){throw Error('unused')}},
    toolInvoker:{async invoke(){return nextResp}},
    sink,
  })

  const badPreview=await guards.invokeTool({
    proposal:{
      boundary:'tool',
      peer:'printhub',
      action:'fulfilment_preview',
      purpose:'fulfilment',
      fields:['service','mode','zone'],
      payload:{service:'express',mode:'pickup',zone:'ZONE_A'},
    },
  })
  assert.equal(badPreview.ok,false)
  assert.equal(badPreview.reason,'INVALID_PAYLOAD')

  nextResp={provider:'printhub',synthetic:true,service:'express',mode:'pickup',zone:'ZONE_A',full_address:MARKER}
  const strippedPreview=await guards.invokeTool({
    proposal:{
      boundary:'tool',
      peer:'printhub',
      action:'fulfilment_preview',
      purpose:'fulfilment',
      fields:['service','mode','zone'],
      payload:{service:'express',mode:'pickup',zone:'ZONE_A'},
    },
  })
  assert.equal(strippedPreview.ok,true)
  assert.equal(strippedPreview.unconfirmedSchema,true)
  assert.equal(strippedPreview.result.binding,false)
  assert.equal(JSON.stringify(strippedPreview.result).includes(MARKER),false)
})

test('regression: receipt returns NO_OPTIONS for empty quotes with or without UNAVAILABLE lifecycle event', () => {
  const sink=createAuditSink({clock:makeClock()})
  sink.recordLifecycle({runId:'r-no1',action:'none',outcome:'UNAVAILABLE',reason:null})
  const withUnavailable=buildReceipt({run:{id:'r-no1',profile:'locality'},events:sink.getEvents('r-no1'),quotes:[]})
  const withoutUnavailable=buildReceipt({run:{id:'r-no2',profile:'pickup'},events:[],quotes:[]})
  assert.equal(withUnavailable.outcome,'NO_OPTIONS')
  assert.equal(withoutUnavailable.outcome,'NO_OPTIONS')
})
