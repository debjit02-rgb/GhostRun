import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createApprovalController,
  createAuditSink,
} from '../site/consentgate/index.js'

const MARKER='SYNTH_APPROVAL_MARKER_553'

function makeClock(start=1798628400000){
  let now=start
  return {
    now:()=>now,
    advance:ms=>{now+=ms},
  }
}

function makeIds(prefix='apr'){
  let n=0
  return ()=>prefix+'-'+(++n)
}

function makeRun(overrides={}){
  return {
    id:'r7',
    revision:1,
    profile:'locality',
    service:'express',
    mode:'pickup',
    budget:350,
    pages:100,
    selectedPeer:'printhub',
    selectedQuoteId:'ph-exp-1',
    simulation:true,
    fixtureVersion:'cg-fixture-v1',
    ...overrides,
  }
}

function makeConfirmProposal(overrides={}){
  return {
    boundary:'tool',
    peer:'printhub',
    action:'mock_confirm',
    purpose:'confirmation',
    fields:['service','mode','quoteId','amount','currency'],
    payload:{
      service:'express',
      mode:'pickup',
      quoteId:'ph-exp-1',
      amount:305,
      currency:'INR',
    },
    ...overrides,
  }
}

function createHarness({runOverrides={},termsOverrides={},ttlMs=10000,timeoutMs=200,mockImpl=null}={}){
  let currentRun=makeRun(runOverrides)
  let currentTerms={amount:305,currency:'INR',available:true,fixtureVersion:'cg-fixture-v1',...termsOverrides}
  const clock=makeClock()
  const sink=createAuditSink({clock:clock.now})
  const calls=[]

  const controller=createApprovalController({
    getRun:()=>currentRun,
    getTerms:()=>currentTerms,
    mockConfirm:async args=>{
      calls.push(args)
      if(mockImpl)return mockImpl(args)
      return {confirmationId:'SIM-OK-1',synthetic:true}
    },
    sink,
    clock:clock.now,
    idGenerator:makeIds(),
    ttlMs,
    timeoutMs,
  })

  return {
    controller,
    sink,
    calls,
    clock,
    setRun:next=>{currentRun=makeRun(next)},
    setTerms:next=>{currentTerms={...currentTerms,...next}},
  }
}

test('no click performs zero calls; valid approval performs exactly one call with safe summary', async () => {
  const {controller,sink,calls}=createHarness()
  const req=controller.requestApproval({proposal:makeConfirmProposal()})
  assert.equal(req.ok,true)
  assert.equal(req.status,'pending')
  assert.equal(req.summary.prompt,'Approve simulated pickup at PrintHub for \u20B9305?')
  assert.equal(controller.getState().status,'pending')
  assert.equal(calls.length,0)
  // Private dispatch handle must never be exposed
  assert.equal(controller.mockConfirm,undefined)

  const approved=await controller.decide({
    approvalId:req.approvalId,
    userAction:'approve',
    runId:'r7',
    revision:1,
  })
  assert.equal(approved.ok,true)
  assert.equal(approved.outcome,'SIMULATED_SUCCESS')
  assert.equal(calls.length,1)
  assert.equal(calls[0].amount,305)
  assert.equal(calls[0].simulation,true)

  const events=sink.getEvents('r7')
  assert.deepEqual(
    events.map(e=>({stage:e.stage,effect:e.effect,outcome:e.outcome})),
    [
      {stage:'policy',effect:'REQUIRE_APPROVAL',outcome:'PENDING'},
      {stage:'user',effect:null,outcome:'APPROVED'},
      {stage:'policy',effect:'ALLOW',outcome:null},
      {stage:'tool',effect:null,outcome:'SIMULATED_SUCCESS'},
    ],
  )
})

test('rejection, wrong run, cancellation and expiry perform zero calls', async () => {
  // Rejection
  const h1=createHarness()
  const r1=h1.controller.requestApproval({proposal:makeConfirmProposal()})
  const rej=await h1.controller.decide({approvalId:r1.approvalId,userAction:'reject',runId:'r7',revision:1})
  assert.equal(rej.status,'rejected')
  assert.equal(h1.calls.length,0)

  // Wrong run
  const h2=createHarness()
  const r2=h2.controller.requestApproval({proposal:makeConfirmProposal()})
  const wrongRun=await h2.controller.decide({approvalId:r2.approvalId,userAction:'approve',runId:'other-run',revision:1})
  assert.equal(wrongRun.ok,false)
  assert.equal(wrongRun.reason,'STALE_SELECTION')
  assert.equal(h2.calls.length,0)

  // Cancellation
  const h3=createHarness()
  const r3=h3.controller.requestApproval({proposal:makeConfirmProposal()})
  const cancelled=h3.controller.cancel({approvalId:r3.approvalId})
  assert.equal(cancelled.status,'cancelled')
  const afterCancel=await h3.controller.decide({approvalId:r3.approvalId,userAction:'approve',runId:'r7',revision:1})
  assert.equal(afterCancel.ok,false)
  assert.equal(h3.calls.length,0)

  // Expiry
  const h4=createHarness({ttlMs:1000})
  const r4=h4.controller.requestApproval({proposal:makeConfirmProposal()})
  h4.clock.advance(1000)
  const expired=await h4.controller.decide({approvalId:r4.approvalId,userAction:'approve',runId:'r7',revision:1})
  assert.equal(expired.status,'expired')
  assert.equal(h4.calls.length,0)
})

test('stale price invalidates old approval and issues a new pending summary with zero calls', async () => {
  const {controller,calls,setTerms}=createHarness()
  const r1=controller.requestApproval({proposal:makeConfirmProposal()})
  setTerms({amount:315})

  const changed=await controller.decide({approvalId:r1.approvalId,userAction:'approve',runId:'r7',revision:1})
  assert.equal(changed.ok,false)
  assert.equal(changed.status,'terms_changed')
  assert.equal(changed.reason,'STALE_SELECTION')
  assert.notEqual(changed.approvalId,r1.approvalId)
  assert.equal(changed.summary.amount,315)
  assert.equal(changed.summary.prompt,'Approve simulated pickup at PrintHub for \u20B9315?')
  assert.equal(calls.length,0)
})

test('profile change invalidates pending request with zero calls', async () => {
  const {controller,calls,setRun}=createHarness({runOverrides:{profile:'delivery',mode:'delivery'}})
  const req=controller.requestApproval({
    proposal:makeConfirmProposal({payload:{service:'express',mode:'delivery',quoteId:'ph-exp-1',amount:355,currency:'INR'}}),
  })
  assert.equal(req.ok,true)

  // Downgrade profile to locality before approval click
  setRun({profile:'locality',mode:'delivery'})
  const res=await controller.decide({approvalId:req.approvalId,userAction:'approve',runId:'r7',revision:1})
  assert.equal(res.ok,false)
  assert.equal(res.status,'invalidated')
  assert.equal(calls.length,0)
})

test('double click with delayed mock consumes once and executes exactly once', async () => {
  let release
  const delayed=new Promise(resolve=>{release=resolve})
  const {controller,calls}=createHarness({
    mockImpl:async()=>{
      await delayed
      return {confirmationId:'SIM-ONCE',synthetic:true}
    },
  })
  const req=controller.requestApproval({proposal:makeConfirmProposal()})

  const p1=controller.decide({approvalId:req.approvalId,userAction:'approve',runId:'r7',revision:1})
  const p2=controller.decide({approvalId:req.approvalId,userAction:'approve',runId:'r7',revision:1})
  release()
  const [res1,res2]=await Promise.all([p1,p2])
  assert.equal(res1.ok,true)
  assert.equal(res1.outcome,'SIMULATED_SUCCESS')
  assert.equal(res2.ok,false)
  assert.equal(res2.status,'already_consumed')
  assert.equal(calls.length,1)
})

test('mock failure and timeout record truthful outcomes with no auto-retry or marker leak', async () => {
  // Mock failure
  const hFail=createHarness({
    mockImpl:async()=>{throw Error('Boom '+MARKER)},
  })
  const rf=hFail.controller.requestApproval({proposal:makeConfirmProposal()})
  const failed=await hFail.controller.decide({approvalId:rf.approvalId,userAction:'approve',runId:'r7',revision:1})
  assert.equal(failed.ok,false)
  assert.equal(failed.status,'failed')
  assert.equal(failed.outcome,'FAILED')
  assert.equal(hFail.calls.length,1)
  assert.equal(JSON.stringify({failed,events:hFail.sink.getEvents('r7')}).includes(MARKER),false)

  // Timeout -> UNKNOWN outcome, no auto-retry
  let releaseLate
  const hTimeout=createHarness({
    timeoutMs:30,
    mockImpl:()=>new Promise(resolve=>{releaseLate=()=>resolve({late:true})}),
  })
  const rt=hTimeout.controller.requestApproval({proposal:makeConfirmProposal()})
  const timedOut=await hTimeout.controller.decide({approvalId:rt.approvalId,userAction:'approve',runId:'r7',revision:1})
  if(releaseLate)releaseLate()
  assert.equal(timedOut.ok,false)
  assert.equal(timedOut.status,'unknown')
  assert.equal(timedOut.outcome,'UNKNOWN')
  assert.equal(hTimeout.calls.length,1)
  const outcomes=hTimeout.sink.getEvents('r7').map(e=>e.outcome)
  assert.deepEqual(outcomes,['PENDING','APPROVED',null,'UNKNOWN'])
})

test('approval cannot override a denied address, caller approval claim or real-effect action', () => {
  const {controller,calls}=createHarness()

  const deniedAddr=controller.requestApproval({
    proposal:{boundary:'data',peer:'printhub',action:'request_address',purpose:'fulfilment',fields:['full_address'],payload:{}},
  })
  assert.equal(deniedAddr.ok,false)
  assert.equal(deniedAddr.effect,'DENY')
  assert.equal(deniedAddr.reason,'PROFILE_RESTRICTED')

  const claimed=controller.requestApproval({
    proposal:makeConfirmProposal({approved:true}),
  })
  assert.equal(claimed.ok,false)
  assert.equal(claimed.reason,'APPROVAL_OVERRIDE_FORBIDDEN')

  const realEffect=controller.requestApproval({
    proposal:{boundary:'tool',peer:'printhub',action:'place_order',purpose:'confirmation',fields:[],payload:{}},
  })
  assert.equal(realEffect.ok,false)
  assert.equal(realEffect.reason,'REAL_EFFECT_FORBIDDEN')

  assert.equal(controller.getState().pending,null)
  assert.equal(calls.length,0)
})
