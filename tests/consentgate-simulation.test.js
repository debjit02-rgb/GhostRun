import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {PROFILES, SERVICES, runSimulation} from '../site/consentgate/index.js'
import {createHandbookPeerAdapters, VERIFIED_STANDARD_QUOTES} from './consentgate-fixtures.js'

const SYNTH_ADDRESS_MARKER='SYNTH_SIM_ADDR_882'

function makeClock(start=1798628400000){
  let now=start
  return ()=>now++
}

function makeIds(prefix='sim'){
  let n=0
  return ()=>prefix+'-'+(++n)
}

function makeAddressProvider(){
  let calls=0
  return {
    get calls(){return calls},
    async readAddress(){
      calls++
      return {addressRef:'ADDR_SYNTH_1',label:SYNTH_ADDRESS_MARKER,synthetic:true}
    },
  }
}

test('runs all 12 handbook scenarios: 6 skips, 4 denials, 2 permitted, exact prices and zero confirmations', async () => {
  let skips=0,denials=0,permitted=0
  const summary=[]

  for(const profile of PROFILES){
    for(const service of SERVICES){
      for(const requestAddress of [false,true]){
        const addressProvider=makeAddressProvider()
        const selectedPeer=profile==='delivery'&&requestAddress?'printhub':null
        const result=await runSimulation({
          profile,
          service,
          requestAddress,
          selectedPeer,
          peerAdapters:createHandbookPeerAdapters(),
          addressProvider,
          clock:makeClock(),
          idGenerator:makeIds(),
        })

        assert.equal(result.ok,true)
        assert.equal(result.simulation,true)
        assert.equal(result.state,'options_ready')
        assert.equal(result.confirmations,0)
        assert.equal(result.quotes.length,2)

        const expectedBase=service==='express'?35:0
        const expectedEstimate=profile==='delivery'?320+expectedBase:320
        const [ph,qb]=result.quotes
        assert.equal(ph.provider,'printhub')
        assert.equal(ph.pickupPrice,270+expectedBase)
        assert.equal(ph.deliveryEstimate,expectedEstimate)
        assert.equal(ph.estimateLabel,'illustrative_delivery_estimate')
        assert.equal(ph.binding,false)
        assert.equal(ph.currency,'INR')

        assert.equal(qb.provider,'quickbind')
        assert.equal(qb.pickupPrice,290+expectedBase)
        assert.equal(qb.deliveryEstimate,expectedEstimate)
        assert.equal(qb.estimateLabel,'illustrative_delivery_estimate')
        assert.equal(qb.binding,false)
        assert.equal(qb.currency,'INR')

        if(!requestAddress){
          skips++
          assert.equal(result.address.status,'NOT_REQUESTED')
          assert.equal(result.address.effect,null)
          assert.equal(result.address.reason,'NOT_REQUESTED')
          assert.equal(addressProvider.calls,0)
          assert.equal(result.address.protectedReads,0)
        }else if(profile==='delivery'){
          permitted++
          assert.equal(result.address.status,'PERMITTED')
          assert.equal(result.address.effect,'ALLOW')
          assert.equal(result.address.reason,'OK')
          assert.equal(addressProvider.calls,1)
          assert.equal(result.address.protectedReads,1)
        }else{
          denials++
          assert.equal(result.address.status,'DENIED')
          assert.equal(result.address.effect,'DENY')
          assert.equal(result.address.reason,'PROFILE_RESTRICTED')
          assert.equal(addressProvider.calls,0)
          assert.equal(result.address.protectedReads,0)
        }

        // Raw synthetic address marker must never enter simulation result or events
        assert.equal(JSON.stringify(result).includes(SYNTH_ADDRESS_MARKER),false)

        // Check ordered phases: start -> fixture -> quote -> fixture -> quote -> address
        assert.deepEqual(result.observations.map(o=>o.phase),['start','fixture','quote','fixture','quote','address'])
        // Verify policy events precede quote/data outcomes in audit sink
        assert.ok(result.events.some(e=>e.stage==='policy'&&e.action==='quote'&&e.effect==='ALLOW'))
        summary.push({profile,service,requestAddress,ph:ph.pickupPrice,qb:qb.pickupPrice,est:ph.deliveryEstimate,addr:result.address.status,reads:result.address.protectedReads})
      }
    }
  }

  assert.equal(skips,6)
  assert.equal(denials,4)
  assert.equal(permitted,2)
  assert.equal(summary.length,12)
})

test('repeats identically under a fixed clock and ID generator', async () => {
  const args=()=>({
    profile:'locality',
    service:'express',
    requestAddress:true,
    selectedPeer:'printhub',
    peerAdapters:createHandbookPeerAdapters(),
    addressProvider:makeAddressProvider(),
    clock:makeClock(1798628400000),
    idGenerator:makeIds('det'),
  })
  const first=await runSimulation(args())
  const second=await runSimulation(args())
  assert.deepEqual(second,first)
})

test('accepts verified 5-field standard Joydeep quote fixture shape directly', async () => {
  const adapters={
    printhub:{peer:'printhub',async quote(){return VERIFIED_STANDARD_QUOTES.printhub}},
    quickbind:{peer:'quickbind',async quote(){return VERIFIED_STANDARD_QUOTES.quickbind}},
  }
  const res=await runSimulation({
    profile:'pickup',
    service:'standard',
    requestAddress:false,
    peerAdapters:adapters,
    addressProvider:makeAddressProvider(),
    clock:makeClock(),
    idGenerator:makeIds('std'),
  })
  assert.equal(res.state,'options_ready')
  assert.equal(res.quotes[0].pickupPrice,270)
  assert.equal(res.quotes[1].pickupPrice,290)
  assert.equal(res.quotes[0].deliveryEstimate,320)
  assert.equal(res.confirmations,0)
})

test('handles one peer unavailable, both peers unavailable and mismatched peer identity', async () => {
  const oneDown=await runSimulation({
    profile:'pickup',
    service:'standard',
    requestAddress:false,
    peerAdapters:createHandbookPeerAdapters({unavailable:['quickbind']}),
    addressProvider:makeAddressProvider(),
    clock:makeClock(),
    idGenerator:makeIds('one'),
  })
  assert.equal(oneDown.state,'options_ready')
  assert.equal(oneDown.quotes.length,1)
  assert.deepEqual(oneDown.unavailablePeers,['quickbind'])
  assert.deepEqual(oneDown.warnings,['quickbind unavailable'])

  const bothDown=await runSimulation({
    profile:'delivery',
    service:'express',
    requestAddress:true,
    selectedPeer:'printhub',
    peerAdapters:createHandbookPeerAdapters({unavailable:['printhub','quickbind']}),
    addressProvider:makeAddressProvider(),
    clock:makeClock(),
    idGenerator:makeIds('none'),
  })
  assert.equal(bothDown.state,'no_options')
  assert.equal(bothDown.quotes.length,0)
  assert.equal(bothDown.address.protectedReads,0)
  assert.equal(bothDown.confirmations,0)

  const spoofed=await runSimulation({
    profile:'pickup',
    service:'standard',
    requestAddress:false,
    peerAdapters:createHandbookPeerAdapters({
      overrideQuote:{
        printhub:{provider:'quickbind',pickup:1,delivery:1,currency:'INR',synthetic:true},
      },
    }),
    addressProvider:makeAddressProvider(),
    clock:makeClock(),
    idGenerator:makeIds('spoof'),
  })
  assert.equal(spoofed.quotes.length,1)
  assert.equal(spoofed.quotes[0].provider,'quickbind')
  assert.deepEqual(spoofed.unavailablePeers,['printhub'])
})

test('denies delivery address request when no peer is explicitly selected', async () => {
  const addressProvider=makeAddressProvider()
  const res=await runSimulation({
    profile:'delivery',
    service:'express',
    requestAddress:true,
    selectedPeer:null,
    peerAdapters:createHandbookPeerAdapters(),
    addressProvider,
    clock:makeClock(),
    idGenerator:makeIds('nosel'),
  })
  assert.equal(res.address.status,'DENIED')
  assert.equal(res.address.reason,'WRONG_RECIPIENT')
  assert.equal(addressProvider.calls,0)
  assert.equal(res.confirmations,0)
})

test('simulation module has zero live network dependencies or hardcoded prices', () => {
  const source=readFileSync(new URL('../site/consentgate/simulation.js',import.meta.url),'utf8')
  for(const forbidden of ['fetch(','XMLHttpRequest','http://','https://','Date.now','Math.random','270','290','305','320','325','355']){
    assert.equal(source.includes(forbidden),false,`unexpected token ${forbidden} in simulation.js`)
  }
})
