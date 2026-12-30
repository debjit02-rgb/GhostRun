import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createAuditSink,
  readProtectedAddress,
} from '../site/consentgate/index.js'
import {FIXTURE_VERSION} from './consentgate-fixtures.js'

const SYNTHETIC_MARKER='SYNTH_SECRET_MARKER_991'

function makeClock(start=1798628400000,step=1000){
  let now=start
  return ()=>{
    const current=now
    now+=step
    return current
  }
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
    fixtureVersion:FIXTURE_VERSION,
    ...overrides,
  }
}

function makeAddressProposal(overrides={}){
  return {
    boundary:'data',
    peer:'printhub',
    action:'request_address',
    purpose:'fulfilment',
    fields:['full_address'],
    payload:{},
    ...overrides,
  }
}

function makeFakeProvider({fail=false,address='42 Synthetic Road, '+SYNTHETIC_MARKER}={}){
  let calls=0
  return {
    get calls(){return calls},
    async readAddress(){
      calls++
      if(fail)throw Error('Provider crash: '+SYNTHETIC_MARKER+' token=abc123')
      return {addressRef:'ADDR_SYNTH_1',label:address,synthetic:true}
    },
  }
}

test('locality refusal produces sanitized trace with zero provider reads and separate stages', async () => {
  const busEvents=[]
  const sink=createAuditSink({clock:makeClock(),bus:ev=>busEvents.push(ev)})
  const provider=makeFakeProvider()

  const denied=await readProtectedAddress({
    run:makeRun({id:'r7',profile:'locality',mode:'pickup',selectedPeer:'printhub'}),
    proposal:makeAddressProposal(),
    provider,
    sink,
  })
  assert.equal(provider.calls,0)
  assert.equal(denied.ok,false)
  assert.equal(denied.effect,'DENY')
  assert.equal(denied.reason,'PROFILE_RESTRICTED')
  assert.deepEqual(denied.alternatives,['pickup','locality_estimate'])

  // User chooses pickup fallback (separate stage from policy decision)
  sink.recordUserAction({
    runId:'r7',
    action:'choose_pickup',
    peer:'printhub',
  })

  // Omitted address request after choosing pickup -> NOT_REQUESTED outside decision engine
  const skipped=await readProtectedAddress({
    run:makeRun({id:'r7',profile:'locality',mode:'pickup',selectedPeer:'printhub'}),
    proposal:null,
    provider,
    sink,
  })
  assert.equal(provider.calls,0)
  assert.equal(skipped.skipped,true)
  assert.equal(skipped.effect,null)
  assert.equal(skipped.reason,'NOT_REQUESTED')

  const trace=sink.getEvents('r7')
  assert.equal(trace.length,3)
  assert.deepEqual(trace.map(e=>({
    seq:e.seq,
    stage:e.stage,
    type:e.type,
    action:e.action,
    effect:e.effect,
    reason:e.reason,
    outcome:e.outcome,
  })),[
    {seq:1,stage:'policy',type:'consentgate.decision',action:'request_address',effect:'DENY',reason:'PROFILE_RESTRICTED',outcome:null},
    {seq:2,stage:'user',type:'consentgate.approval_resolved',action:'choose_pickup',effect:null,reason:null,outcome:null},
    {seq:3,stage:'data',type:'consentgate.data_outcome',action:'request_address',effect:null,reason:'NOT_REQUESTED',outcome:'NOT_REQUESTED'},
  ])
  assert.deepEqual(busEvents,trace)
  assert.ok(trace[0].time<trace[1].time&&trace[1].time<trace[2].time)
})

test('omitted empty address request skips with zero provider reads and NOT_REQUESTED', async () => {
  const sink=createAuditSink({clock:makeClock()})
  const provider=makeFakeProvider()

  const result=await readProtectedAddress({
    run:makeRun({id:'r-skip',profile:'delivery',mode:'delivery',selectedPeer:'printhub'}),
    proposal:makeAddressProposal({fields:[]}),
    provider,
    sink,
  })
  assert.equal(provider.calls,0)
  assert.equal(result.skipped,true)
  assert.equal(result.effect,null)
  assert.equal(result.reason,'NOT_REQUESTED')

  const events=sink.getEvents('r-skip')
  assert.equal(events.length,1)
  assert.equal(events[0].stage,'data')
  assert.equal(events[0].effect,null)
  assert.equal(events[0].reason,'NOT_REQUESTED')
  assert.equal(events[0].outcome,'NOT_REQUESTED')
})

test('valid delivery request performs exactly one provider read in policy-then-data order', async () => {
  const sink=createAuditSink({clock:makeClock()})
  const provider=makeFakeProvider()

  const result=await readProtectedAddress({
    run:makeRun({id:'r-allow',profile:'delivery',mode:'delivery',selectedPeer:'printhub'}),
    proposal:makeAddressProposal(),
    provider,
    sink,
  })
  assert.equal(provider.calls,1)
  assert.equal(result.ok,true)
  assert.equal(result.value.addressRef,'ADDR_SYNTH_1')

  const events=sink.getEvents('r-allow')
  assert.equal(events.length,2)
  assert.equal(events[0].seq,1)
  assert.equal(events[0].stage,'policy')
  assert.equal(events[0].effect,'ALLOW')
  assert.equal(events[0].reason,'OK')
  assert.deepEqual(events[0].fieldLabels,['full_address'])
  assert.equal(events[1].seq,2)
  assert.equal(events[1].stage,'data')
  assert.equal(events[1].effect,null)
  assert.equal(events[1].outcome,'SIMULATED_SUCCESS')

  // Synthetic marker from provider return value must never enter audit history
  assert.equal(JSON.stringify(events).includes(SYNTHETIC_MARKER),false)
})

test('wrong recipient and pickup profile deny with zero provider reads', async () => {
  const sink=createAuditSink({clock:makeClock()})
  const provider=makeFakeProvider()

  const wrongPeer=await readProtectedAddress({
    run:makeRun({id:'r-deny',profile:'delivery',mode:'delivery',selectedPeer:'quickbind'}),
    proposal:makeAddressProposal({peer:'printhub'}),
    provider,
    sink,
  })
  const pickupDeny=await readProtectedAddress({
    run:makeRun({id:'r-deny',profile:'pickup',mode:'pickup',selectedPeer:'printhub'}),
    proposal:makeAddressProposal({peer:'printhub'}),
    provider,
    sink,
  })
  assert.equal(provider.calls,0)
  assert.equal(wrongPeer.reason,'WRONG_RECIPIENT')
  assert.equal(pickupDeny.reason,'PROFILE_RESTRICTED')
  assert.equal(sink.getEvents('r-deny').length,2)
})

test('isolates event histories and sequence numbers across two runs', async () => {
  const sink=createAuditSink({clock:makeClock()})
  const provider=makeFakeProvider()

  await readProtectedAddress({
    run:makeRun({id:'run-A',profile:'locality',mode:'pickup',selectedPeer:'printhub'}),
    proposal:makeAddressProposal(),
    provider,
    sink,
  })
  await readProtectedAddress({
    run:makeRun({id:'run-B',profile:'delivery',mode:'delivery',selectedPeer:'printhub'}),
    proposal:makeAddressProposal(),
    provider,
    sink,
  })

  const a=sink.getEvents('run-A')
  const b=sink.getEvents('run-B')
  assert.deepEqual(sink.getRuns(),['run-A','run-B'])
  assert.equal(a.length,1)
  assert.equal(b.length,2)
  assert.equal(a[0].seq,1)
  assert.equal(a[0].runId,'run-A')
  assert.equal(a[0].effect,'DENY')
  assert.equal(b[0].seq,1)
  assert.equal(b[1].seq,2)
  assert.equal(b[0].runId,'run-B')
  assert.equal(b[1].outcome,'SIMULATED_SUCCESS')
  assert.deepEqual(sink.getEvents('missing-run'),[])
})

test('synthetic marker never leaks into events, bus or console even on error or hostile inputs', async () => {
  const busEvents=[]
  const consoleLines=[]
  const origLog=console.log
  const origErr=console.error
  const origWarn=console.warn
  console.log=(...args)=>consoleLines.push(args.join(' '))
  console.error=(...args)=>consoleLines.push(args.join(' '))
  console.warn=(...args)=>consoleLines.push(args.join(' '))

  try{
    const sink=createAuditSink({clock:makeClock(),bus:ev=>busEvents.push(ev)})
    const failingProvider=makeFakeProvider({fail:true})

    const errResult=await readProtectedAddress({
      run:makeRun({id:'r-err',profile:'delivery',mode:'delivery',selectedPeer:'printhub'}),
      proposal:makeAddressProposal(),
      provider:failingProvider,
      sink,
    })
    assert.equal(failingProvider.calls,1)
    assert.equal(errResult.ok,false)
    assert.equal(errResult.reason,'FAILED')

    // Also probe hostile action, peer, field label and raw payload
    const hostile=await readProtectedAddress({
      run:makeRun({id:'r-err',profile:'delivery',mode:'delivery',selectedPeer:'printhub'}),
      proposal:{
        boundary:'data',
        peer:SYNTHETIC_MARKER,
        action:SYNTHETIC_MARKER,
        purpose:'fulfilment',
        fields:[SYNTHETIC_MARKER],
        payload:{full_address:SYNTHETIC_MARKER},
      },
      provider:failingProvider,
      sink,
    })
    assert.equal(failingProvider.calls,1) // still 1 — zero extra reads
    assert.equal(hostile.ok,false)

    const dump=JSON.stringify({
      events:sink.getEvents('r-err'),
      busEvents,
      errResult,
      hostile,
      consoleLines,
    })
    assert.equal(dump.includes(SYNTHETIC_MARKER),false)
    assert.equal(dump.includes('abc123'),false)
    assert.equal(consoleLines.length,0)
  }finally{
    console.log=origLog
    console.error=origErr
    console.warn=origWarn
  }
})
