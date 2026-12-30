import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildReceipt,
  createApprovalController,
  createAuditSink,
  createFallbackSession,
  exportReceiptJson,
  runSimulation,
} from '../site/consentgate/index.js'
import {createHandbookPeerAdapters} from './consentgate-fixtures.js'

const MARKER='SYNTH_RECEIPT_MARKER_408'

function makeClock(start=1798628400000,step=1000){
  let now=start
  return ()=>{
    const current=now
    now+=step
    return current
  }
}

function makeIds(prefix='id'){
  let n=0
  return ()=>prefix+'-'+(++n)
}

function makeAddressSpy(){
  let calls=0
  return {
    get calls(){return calls},
    async readAddress(){
      calls++
      return {addressRef:'ADDR_SYNTH_1',label:MARKER,synthetic:true}
    },
  }
}

async function runFirstDemoFlow({runId,approve,mockImpl=null,timeoutMs=200}){
  const clock=makeClock()
  const sink=createAuditSink({clock})
  const addressProvider=makeAddressSpy()
  const peerAdapters=createHandbookPeerAdapters()
  const confirmCalls=[]

  // 1. Locality only -> Express -> Request full address
  const sim=await runSimulation({
    profile:'locality',
    service:'express',
    requestAddress:true,
    selectedPeer:null,
    peerAdapters,
    addressProvider,
    clock,
    idGenerator:()=>runId,
    sink,
  })
  assert.equal(sim.address.reason,'PROFILE_RESTRICTED')
  assert.equal(addressProvider.calls,0)

  // 2. Fallback: user chooses PrintHub pickup ₹305
  const initialRun={
    id:runId,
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
  }
  const fallback=createFallbackSession({
    run:initialRun,
    quotes:sim.quotes,
    refusal:sim.address,
    peerAdapters,
    addressProvider,
    sink,
    clock,
  })
  const picked=await fallback.chooseAlternative({choice:'pickup',peer:'printhub'})
  assert.equal(picked.effect,'REQUIRE_APPROVAL')

  // 3. Explicit approval controller decision
  const controller=createApprovalController({
    getRun:()=>fallback.getRun(),
    getTerms:()=>({amount:305,currency:'INR',available:true,fixtureVersion:'cg-fixture-v1'}),
    mockConfirm:async args=>{
      confirmCalls.push(args)
      if(mockImpl)return mockImpl(args)
      return {confirmationId:'SIM-OK',synthetic:true}
    },
    sink,
    clock,
    idGenerator:makeIds('apr'),
    timeoutMs,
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
  await controller.decide({
    approvalId:req.approvalId,
    userAction:approve?'approve':'reject',
    runId,
    revision:fallback.getRun().revision,
  })

  return {
    run:fallback.getRun(),
    sim,
    sink,
    addressProvider,
    confirmCalls,
    selection:{peer:'printhub',service:'express',mode:'pickup',amount:305,currency:'INR',quoteId:'ph-exp-1'},
  }
}

test('approved fallback receipt matches event history and repeated exports cause zero side effects', async () => {
  const flow=await runFirstDemoFlow({runId:'r7',approve:true})
  assert.equal(flow.confirmCalls.length,1)
  assert.equal(flow.addressProvider.calls,0)

  const events=flow.sink.getEvents('r7')
  const json1=exportReceiptJson({
    run:flow.run,
    events,
    quotes:flow.sim.quotes,
    selection:flow.selection,
  })
  const json2=exportReceiptJson({
    run:flow.run,
    events,
    quotes:flow.sim.quotes,
    selection:flow.selection,
  })
  assert.equal(json2,json1)
  // Repeated export leaves action and address call counts unchanged
  assert.equal(flow.confirmCalls.length,1)
  assert.equal(flow.addressProvider.calls,0)

  const parsed=JSON.parse(json1)
  assert.equal(parsed.simulation,true)
  assert.equal(parsed.disclosure,'Simulation only. No order was placed and no payment was made.')
  assert.equal(parsed.runId,'r7')
  assert.equal(parsed.profile,'locality')
  assert.deepEqual(parsed.quotes.map(q=>({peer:q.peer,inr:q.inr})),[
    {peer:'printhub',inr:305},
    {peer:'quickbind',inr:325},
  ])
  assert.deepEqual(parsed.refusal,{action:'request_address',reason:'PROFILE_RESTRICTED'})
  assert.equal(parsed.fallback,'pickup')
  assert.equal(parsed.userDecision,'APPROVED')
  assert.equal(parsed.outcome,'SIMULATED_SUCCESS')
  assert.deepEqual(parsed.history.map(h=>h.seq),events.map(e=>e.seq))
  assert.ok(parsed.history.every((h,i)=>i===0||h.time>=parsed.history[i-1].time))
})

test('rejected action receipt records REJECTED with zero confirmations', async () => {
  const flow=await runFirstDemoFlow({runId:'r-rej',approve:false})
  assert.equal(flow.confirmCalls.length,0)
  assert.equal(flow.addressProvider.calls,0)

  const receipt=buildReceipt({
    run:flow.run,
    events:flow.sink.getEvents('r-rej'),
    quotes:flow.sim.quotes,
    selection:flow.selection,
  })
  assert.equal(receipt.refusal.reason,'PROFILE_RESTRICTED')
  assert.equal(receipt.fallback,'pickup')
  assert.equal(receipt.userDecision,'REJECTED')
  assert.equal(receipt.outcome,'REJECTED')
})

test('failed mock, timed out mock, cancelled run and no-options run produce truthful receipts', async () => {
  // Failed mock
  const failedFlow=await runFirstDemoFlow({
    runId:'r-fail',
    approve:true,
    mockImpl:async()=>{throw Error('Crash '+MARKER)},
  })
  const failedJson=exportReceiptJson({
    run:failedFlow.run,
    events:failedFlow.sink.getEvents('r-fail'),
    quotes:failedFlow.sim.quotes,
    selection:failedFlow.selection,
  })
  const failed=JSON.parse(failedJson)
  assert.equal(failed.userDecision,'APPROVED')
  assert.equal(failed.outcome,'FAILED')
  assert.equal(failedJson.includes(MARKER),false)

  // Timeout -> UNKNOWN
  let release
  const timeoutFlow=await runFirstDemoFlow({
    runId:'r-unk',
    approve:true,
    timeoutMs:25,
    mockImpl:()=>new Promise(resolve=>{release=()=>resolve({late:true})}),
  })
  if(release)release()
  const unknown=buildReceipt({
    run:timeoutFlow.run,
    events:timeoutFlow.sink.getEvents('r-unk'),
    quotes:timeoutFlow.sim.quotes,
    selection:timeoutFlow.selection,
  })
  assert.equal(unknown.userDecision,'APPROVED')
  assert.equal(unknown.outcome,'UNKNOWN')

  // Cancelled run
  const clock=makeClock()
  const sink=createAuditSink({clock})
  sink.recordUserAction({runId:'r-can',action:'cancel_run',peer:'printhub',outcome:'CANCELLED'})
  const cancelled=buildReceipt({
    run:{id:'r-can',profile:'pickup'},
    events:sink.getEvents('r-can'),
    quotes:[{provider:'printhub',pickupPrice:270,currency:'INR',synthetic:true}],
  })
  assert.equal(cancelled.userDecision,'CANCELLED')
  assert.equal(cancelled.outcome,'CANCELLED')

  // No-options run
  const noOptsSim=await runSimulation({
    profile:'locality',
    service:'express',
    requestAddress:true,
    peerAdapters:{},
    addressProvider:makeAddressSpy(),
    clock:makeClock(),
    idGenerator:()=>'r-none',
  })
  const noOpts=buildReceipt({
    run:{id:'r-none',profile:'locality'},
    events:noOptsSim.events,
    quotes:noOptsSim.quotes,
  })
  assert.deepEqual(noOpts.quotes,[])
  assert.equal(noOpts.outcome,'NO_OPTIONS')
})

test('excludes synthetic marker, locality value, prompts, credentials and extra untrusted strings', () => {
  const clock=makeClock()
  const sink=createAuditSink({clock})
  sink.recordPolicyDecision({
    runId:'r-clean',
    boundary:'data',
    action:'request_address',
    peer:'printhub',
    fieldLabels:['full_address'],
    decision:{effect:'DENY',reason:'PROFILE_RESTRICTED'},
  })
  sink.recordUserAction({
    runId:'r-other',
    action:'choose_pickup',
    peer:'quickbind',
  })

  const json=exportReceiptJson({
    run:{
      id:'r-clean',
      profile:'locality',
      zone:'ZONE_A',
      address:MARKER,
      prompt:MARKER,
      credential:MARKER,
      displayNote:MARKER,
    },
    events:[...sink.getEvents('r-clean'),...sink.getEvents('r-other')],
    quotes:[{
      provider:'printhub',
      pickupPrice:305,
      deliveryEstimate:320,
      currency:'INR',
      synthetic:true,
      displayLabel:MARKER,
      zone:'ZONE_A',
    }],
    selection:{
      peer:'printhub',
      service:'express',
      mode:'pickup',
      amount:305,
      currency:'INR',
      prompt:MARKER,
      address:MARKER,
    },
  })

  assert.equal(json.includes(MARKER),false)
  assert.equal(json.includes('ZONE_A'),false)
  const parsed=JSON.parse(json)
  // Cross-run event from r-other must be filtered out
  assert.equal(parsed.history.length,1)
  assert.equal(parsed.history[0].action,'request_address')

  // Unsafe event carrying extra key must be rejected outright
  assert.throws(()=>buildReceipt({
    run:{id:'r-clean',profile:'locality'},
    events:[{...sink.getEvents('r-clean')[0],leaked:MARKER}],
  }),/Unsafe event/)
})
