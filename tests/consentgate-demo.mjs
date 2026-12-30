// Runnable local offline ConsentGate synthetic demo (Step 12).
// Zero network, zero live orders, zero real personal data.
// Run with: node tests/consentgate-demo.mjs

import assert from 'node:assert/strict'
import {
  createAgentLensBridge,
  createAuditSink,
  createRuntimeIntegration,
} from '../site/consentgate/index.js'
import {createHandbookPeerAdapters, VERIFIED_STANDARD_QUOTES} from './consentgate-fixtures.js'

const SYNTH_ADDR_LABEL='SYNTH_DEMO_ADDR_000'

function makeClock(start=1798628400000,step=1000){
  let now=start
  return ()=>{
    const cur=now
    now+=step
    return cur
  }
}

function makeIds(prefix){
  let n=0
  return ()=>prefix+'-'+(++n)
}

function makeDemoBridge(runId,profile,service){
  const stats={addressReads:0,confirmations:0}
  const peerAdapters=createHandbookPeerAdapters()
  const bridge=createAgentLensBridge({
    initialRun:{
      id:runId,
      revision:1,
      profile,
      service,
      mode:'pickup',
      budget:1000,
      pages:100,
      selectedPeer:null,
      selectedQuoteId:null,
      simulation:true,
      fixtureVersion:'cg-fixture-v1',
    },
    peerAdapters,
    addressProvider:{
      async readAddress(){
        stats.addressReads++
        return {addressRef:'ADDR_SYNTH_1',label:SYNTH_ADDR_LABEL,synthetic:true}
      },
    },
    mockConfirm:async()=>{
      stats.confirmations++
      return {confirmationId:'SIM-DEMO-'+runId,synthetic:true}
    },
    clock:makeClock(),
    idGenerator:makeIds(runId),
  })
  return {bridge,stats}
}

// 1. Locality only -> Express -> Request full address -> PrintHub pickup -> REJECT (0 confirmations)
const rej=makeDemoBridge('r-demo-reject','locality','express')
await rej.bridge.runDryRun({requestAddress:true})
const rejLab=rej.bridge.getViews().simulationLab
assert.equal(rejLab.quotes[0].pickupPrice,305)
assert.equal(rejLab.quotes[1].pickupPrice,325)
assert.equal(rejLab.address.isDenial,true)
await rej.bridge.chooseFallback({choice:'pickup',peer:'printhub'})
const rejPending=rej.bridge.getViews().decisionCentre
await rej.bridge.reject({approvalId:rejPending.approvalId})
const rejVault=rej.bridge.getViews().auditVault
assert.equal(rej.stats.addressReads,0)
assert.equal(rej.stats.confirmations,0)
assert.equal(rejVault.outcome,'REJECTED')

// 2. Fresh run: Locality only -> Express -> Request full address -> PrintHub pickup -> APPROVE (1 confirmation) -> JSON export
const ok=makeDemoBridge('r-demo-approve','locality','express')
await ok.bridge.runDryRun({requestAddress:true})
await ok.bridge.chooseFallback({choice:'pickup',peer:'printhub'})
const okPending=ok.bridge.getViews().decisionCentre
await ok.bridge.approve({approvalId:okPending.approvalId})
const okVault=ok.bridge.getViews().auditVault
assert.equal(ok.stats.addressReads,0)
assert.equal(ok.stats.confirmations,1)
assert.equal(okVault.outcome,'SIMULATED_SUCCESS')

// 3. Contrast: Pickup profile (no locality, no address)
const pk=makeDemoBridge('r-demo-pickup','pickup','standard')
await pk.bridge.runDryRun({requestAddress:true})
const pkViews=pk.bridge.getViews()
assert.equal(pkViews.permissionStudio.profiles[0].purposes.deliveryEstimate.length,0)
assert.deepEqual(pkViews.simulationLab.fallbackOptions.map(o=>o.choice),['pickup'])
assert.equal(pk.stats.addressReads,0)
assert.equal(pk.stats.confirmations,0)

// 4. Contrast: Delivery profile (synthetic address ONLY for selected fulfilment peer)
let delRun={
  id:'r-demo-delivery',
  revision:1,
  profile:'delivery',
  service:'express',
  mode:'delivery',
  budget:1000,
  pages:100,
  selectedPeer:'printhub',
  selectedQuoteId:'ph-exp-1',
  simulation:true,
  fixtureVersion:'cg-fixture-v1',
}
const delStats={addressReads:[],confirmations:0}
const delSink=createAuditSink({clock:makeClock()})
const delInt=createRuntimeIntegration({
  getRun:()=>delRun,
  setRun:next=>{delRun=next},
  allowedPeers:['http://127.0.0.1:8411','http://127.0.0.1:8412'],
  sink:delSink,
  clock:makeClock(),
  idGenerator:makeIds('del'),
  peerTransport:{
    async callQuote({peer}){
      return {...VERIFIED_STANDARD_QUOTES[peer],pickup:peer==='printhub'?305:325,delivery:355,service:'express',quoteId:(peer==='printhub'?'ph':'qb')+'-exp-1'}
    },
  },
  addressProvider:{
    async readAddress(req){
      delStats.addressReads.push(req.peer)
      return {addressRef:'ADDR_SYNTH_1',label:SYNTH_ADDR_LABEL,synthetic:true}
    },
  },
  mockConfirm:async()=>{
    delStats.confirmations++
    return {synthetic:true}
  },
})
const unselectedAddr=await delInt.requestFulfilmentAddress({peer:'quickbind'})
const selectedAddr=await delInt.requestFulfilmentAddress({peer:'printhub'})
assert.equal(unselectedAddr.ok,false)
assert.equal(unselectedAddr.reason,'WRONG_RECIPIENT')
assert.equal(selectedAddr.ok,true)
assert.deepEqual(delStats.addressReads,['printhub'])

// Verify zero real personal data or synthetic address marker in emitted receipts
const summary={
  mode:'OFFLINE_SYNTHETIC_FIXTURES_ONLY',
  rejectRun:{
    runId:rejVault.runId,
    quotes:rejLab.quotes.map(q=>({peer:q.peer,pickup:q.pickupPrice,estimate:q.deliveryEstimate})),
    addressStatus:rejLab.address.status,
    addressReason:rejLab.address.reason,
    addressReads:rej.stats.addressReads,
    prompt:rejPending.prompt,
    outcome:rejVault.outcome,
    confirmations:rej.stats.confirmations,
  },
  approveRun:{
    runId:okVault.runId,
    quotes:ok.bridge.getViews().simulationLab.quotes.map(q=>({peer:q.peer,pickup:q.pickupPrice,estimate:q.deliveryEstimate})),
    refusal:okVault.refusal,
    fallback:okVault.fallback,
    userDecision:okVault.userDecision,
    outcome:okVault.outcome,
    addressReads:ok.stats.addressReads,
    confirmations:ok.stats.confirmations,
    receiptEvents:okVault.receipt.history.length,
  },
  pickupContrast:{
    runId:pkViews.auditVault.runId,
    deliveryEstimateFields:pkViews.permissionStudio.profiles[0].purposes.deliveryEstimate,
    fallbackOptions:pkViews.simulationLab.fallbackOptions.map(o=>o.choice),
    addressReads:pk.stats.addressReads,
    confirmations:pk.stats.confirmations,
  },
  deliveryContrast:{
    runId:delRun.id,
    unselectedPeer:'quickbind',
    unselectedResult:unselectedAddr.reason,
    selectedPeer:'printhub',
    selectedResult:selectedAddr.reason,
    addressReads:delStats.addressReads,
    confirmations:delStats.confirmations,
  },
}

const dumped=JSON.stringify({summary,rejectReceipt:rejVault.receiptJson,approveReceipt:okVault.receiptJson})
assert.equal(dumped.includes(SYNTH_ADDR_LABEL),false)
assert.equal(dumped.includes('ZONE_A'),false)
assert.equal(dumped.includes('@'),false)
assert.equal(/\b\d{10}\b/.test(dumped),false)

console.log(JSON.stringify(summary,null,2))
console.log('\n--- EXPORTED RECEIPT (r-demo-approve) ---')
console.log(okVault.receiptJson)
