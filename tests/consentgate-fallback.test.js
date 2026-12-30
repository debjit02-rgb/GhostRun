import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createAuditSink,
  createFallbackSession,
  runSimulation,
} from '../site/consentgate/index.js'
import {createHandbookPeerAdapters} from './consentgate-fixtures.js'

function makeClock(start=1798628400000){
  let now=start
  return ()=>now++
}

function makeIds(prefix='fb'){
  let n=0
  return ()=>prefix+'-'+(++n)
}

function makeAddressSpy(){
  let calls=0
  return {
    get calls(){return calls},
    async readAddress(){
      calls++
      return {addressRef:'ADDR_SYNTH_1',synthetic:true}
    },
  }
}

function attachEstimate(adapters,{peers=['printhub','quickbind'],delay=null}={}){
  for(const peer of peers){
    if(!adapters[peer])continue
    adapters[peer].estimate=async({service,zone})=>{
      if(delay)await delay
      return {
        provider:peer,
        service,
        zone,
        deliveryEstimate:service==='express'?355:320,
        currency:'INR',
        synthetic:true,
        binding:false,
      }
    }
  }
  return adapters
}

test('locality express -> denied address -> user picks PrintHub pickup ₹305 -> pending approval, zero confirmations, zero extra address reads', async () => {
  const clock=makeClock()
  const sink=createAuditSink({clock})
  const addressProvider=makeAddressSpy()
  const peerAdapters=attachEstimate(createHandbookPeerAdapters())

  const sim=await runSimulation({
    profile:'locality',
    service:'express',
    requestAddress:true,
    selectedPeer:null,
    peerAdapters,
    addressProvider,
    clock,
    idGenerator:makeIds(),
    sink,
  })
  assert.equal(sim.address.status,'DENIED')
  assert.equal(sim.address.reason,'PROFILE_RESTRICTED')
  assert.equal(addressProvider.calls,0)

  const session=createFallbackSession({
    run:{
      id:sim.runId,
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
    addressProvider,
    sink,
    clock,
  })

  // Offers both pickup and locality_estimate under locality profile
  const initial=session.snapshot()
  assert.deepEqual(initial.alternatives.map(a=>a.choice),['pickup','locality_estimate'])

  // Never silently picks a peer when peer is omitted
  const noPeer=await session.chooseAlternative({choice:'pickup',peer:null})
  assert.equal(noPeer.ok,false)
  assert.equal(noPeer.reason,'WRONG_RECIPIENT')

  // User explicitly chooses PrintHub pickup ₹305
  const chosen=await session.chooseAlternative({choice:'pickup',peer:'printhub'})
  assert.equal(chosen.ok,true)
  assert.equal(chosen.effect,'REQUIRE_APPROVAL')
  assert.equal(chosen.reason,'APPROVAL_REQUIRED')
  assert.equal(chosen.pending.prompt,'Approve simulated pickup at PrintHub for \u20B9305?')
  assert.equal(chosen.snapshot.state,'pending_approval')
  assert.equal(chosen.snapshot.confirmations,0)
  // Profile must NEVER broaden
  assert.equal(chosen.snapshot.profile,'locality')
  assert.equal(session.getRun().profile,'locality')
  // Original refusal & both good quotes preserved
  assert.equal(chosen.snapshot.originalRefusal.reason,'PROFILE_RESTRICTED')
  assert.equal(chosen.snapshot.quotes.length,2)
  // Zero additional address reads
  assert.equal(addressProvider.calls,0)
})

test('rejected alternative cancels cleanly with zero confirmations and zero address reads', async () => {
  const clock=makeClock()
  const addressProvider=makeAddressSpy()
  const peerAdapters=attachEstimate(createHandbookPeerAdapters())
  const sim=await runSimulation({
    profile:'pickup',
    service:'standard',
    requestAddress:true,
    peerAdapters,
    addressProvider,
    clock,
    idGenerator:makeIds('rej'),
  })
  const session=createFallbackSession({
    run:{id:sim.runId,revision:1,profile:'pickup',service:'standard',mode:'pickup',budget:1000,pages:100,selectedPeer:null,selectedQuoteId:null,simulation:true,fixtureVersion:'cg-fixture-v1'},
    quotes:sim.quotes,
    refusal:sim.address,
    peerAdapters,
    addressProvider,
    clock,
  })
  // Pickup profile must NOT offer locality_estimate
  assert.deepEqual(session.snapshot().alternatives.map(a=>a.choice),['pickup'])

  const declined=await session.chooseAlternative({choice:'decline'})
  assert.equal(declined.ok,true)
  assert.equal(declined.snapshot.state,'cancelled')
  assert.equal(declined.snapshot.confirmations,0)
  assert.equal(addressProvider.calls,0)

  // Further choice after cancellation is rejected
  const after=await session.chooseAlternative({choice:'pickup',peer:'printhub'})
  assert.equal(after.ok,false)
  assert.equal(after.reason,'STALE_SELECTION')
})

test('repeated fallback and unavailable choice are stopped without inferring final price', async () => {
  const clock=makeClock()
  const addressProvider=makeAddressSpy()
  // Only printhub has estimate; quickbind is down
  const peerAdapters=attachEstimate(createHandbookPeerAdapters({unavailable:['quickbind']}),{peers:['printhub']})
  const sim=await runSimulation({
    profile:'locality',
    service:'express',
    requestAddress:true,
    peerAdapters,
    addressProvider,
    clock,
    idGenerator:makeIds('rep'),
  })
  assert.equal(sim.quotes.length,1)

  const session=createFallbackSession({
    run:{id:sim.runId,revision:1,profile:'locality',service:'express',mode:'pickup',budget:1000,pages:100,selectedPeer:null,selectedQuoteId:null,simulation:true,fixtureVersion:'cg-fixture-v1'},
    quotes:sim.quotes,
    refusal:sim.address,
    peerAdapters,
    addressProvider,
    clock,
  })

  // Unavailable peer quickbind refused
  const unavail=await session.chooseAlternative({choice:'pickup',peer:'quickbind'})
  assert.equal(unavail.ok,false)
  assert.equal(unavail.reason,'WRONG_RECIPIENT')

  // Estimate succeeds as non-binding (never infers final amount or creates pending approval)
  const est=await session.chooseAlternative({choice:'locality_estimate',peer:'printhub',zone:'ZONE_A'})
  assert.equal(est.ok,true)
  assert.equal(est.estimate.binding,false)
  assert.equal(est.pending,null)
  assert.equal(est.snapshot.confirmations,0)

  // Repeating same estimate fallback is blocked
  const repeated=await session.chooseAlternative({choice:'locality_estimate',peer:'printhub',zone:'ZONE_A'})
  assert.equal(repeated.ok,false)
  assert.equal(repeated.repeated,true)
  assert.equal(addressProvider.calls,0)
})

test('no surviving options produces no_options and refuses all choices', async () => {
  const clock=makeClock()
  const addressProvider=makeAddressSpy()
  const session=createFallbackSession({
    run:{id:'r-none',revision:1,profile:'locality',service:'express',mode:'pickup',budget:1000,pages:100,selectedPeer:null,selectedQuoteId:null,simulation:true,fixtureVersion:'cg-fixture-v1'},
    quotes:[],
    refusal:{status:'DENIED',reason:'PROFILE_RESTRICTED',alternatives:['pickup','locality_estimate']},
    peerAdapters:{},
    addressProvider,
    clock,
  })
  assert.equal(session.snapshot().state,'no_options')
  assert.deepEqual(session.snapshot().alternatives,[])
  const res=await session.chooseAlternative({choice:'pickup',peer:'printhub'})
  assert.equal(res.ok,false)
  assert.equal(addressProvider.calls,0)
})

test('ignores late quote replies and in-flight estimate replies after run change or cancellation', async () => {
  const clock=makeClock()
  const addressProvider=makeAddressSpy()
  let releaseEstimate
  const delay=new Promise(resolve=>{releaseEstimate=resolve})
  const peerAdapters=attachEstimate(createHandbookPeerAdapters(),{peers:['printhub'],delay})

  const sim=await runSimulation({
    profile:'locality',
    service:'express',
    requestAddress:true,
    peerAdapters,
    addressProvider,
    clock,
    idGenerator:makeIds('late'),
  })
  const session=createFallbackSession({
    run:{id:sim.runId,revision:1,profile:'locality',service:'express',mode:'pickup',budget:1000,pages:100,selectedPeer:null,selectedQuoteId:null,simulation:true,fixtureVersion:'cg-fixture-v1'},
    quotes:sim.quotes,
    refusal:sim.address,
    peerAdapters,
    addressProvider,
    clock,
  })

  // Late quote reply with wrong runId or old revision is rejected
  const wrongRun=session.applyLateQuoteReply({
    runId:'other-run',
    revision:1,
    quote:{provider:'printhub',pickup:100,delivery:100,currency:'INR',synthetic:true},
  })
  assert.equal(wrongRun.accepted,false)
  assert.equal(wrongRun.reason,'STALE_SELECTION')
  assert.equal(session.snapshot().quotes[0].pickupPrice,305)

  // Start in-flight estimate, then bump revision before it finishes
  const inflight=session.chooseAlternative({choice:'locality_estimate',peer:'printhub',zone:'ZONE_A'})
  session.bumpRevision()
  releaseEstimate()
  const settled=await inflight
  assert.equal(settled.ok,false)
  assert.equal(settled.reason,'STALE_SELECTION')
  assert.equal(session.snapshot().estimate,null)
  assert.equal(addressProvider.calls,0)
})
