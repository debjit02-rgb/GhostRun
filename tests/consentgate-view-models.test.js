import test from 'node:test'
import assert from 'node:assert/strict'
import {createAgentLensBridge} from '../site/consentgate/index.js'
import {createHandbookPeerAdapters} from './consentgate-fixtures.js'

function makeClock(start=1798628400000,step=1000){
  let now=start
  return ()=>{
    const cur=now
    now+=step
    return cur
  }
}

function makeIds(prefix='ui'){
  let n=0
  return ()=>prefix+'-'+(++n)
}

function createBridge(runId='r-ui-1'){
  const addressCalls=[]
  const confirmCalls=[]
  const peerAdapters=createHandbookPeerAdapters()
  for(const peer of ['printhub','quickbind']){
    peerAdapters[peer].estimate=async({service,zone})=>({
      provider:peer,
      service,
      zone,
      deliveryEstimate:service==='express'?355:320,
      currency:'INR',
      synthetic:true,
      binding:false,
    })
  }
  const bridge=createAgentLensBridge({
    initialRun:{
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
    },
    peerAdapters,
    addressProvider:{
      async readAddress(req){
        addressCalls.push(req)
        return {addressRef:'ADDR_SYNTH_1',synthetic:true}
      },
    },
    mockConfirm:async args=>{
      confirmCalls.push(args)
      return {confirmationId:'SIM-UI-1',synthetic:true}
    },
    clock:makeClock(),
    idGenerator:makeIds(),
  })
  return {bridge,addressCalls,confirmCalls}
}

test('Permission Studio exposes all three profiles and runtime-derived purpose field labels', () => {
  const {bridge}=createBridge()
  const ps=bridge.getViews().permissionStudio
  assert.deepEqual(ps.profiles.map(p=>p.id),['pickup','locality','delivery'])

  const [pickup,locality,delivery]=ps.profiles
  assert.equal(pickup.purposes.deliveryEstimate.length,0)
  assert.equal(pickup.purposes.fulfilmentAddress.length,0)
  assert.deepEqual(locality.purposes.deliveryEstimate,['service','zone'])
  assert.equal(locality.purposes.fulfilmentAddress.length,0)
  assert.deepEqual(delivery.purposes.fulfilmentAddress,['full_address'])
  assert.equal(delivery.purposes.modelComparison.includes('full_address'),false)
})

test('full 4-screen flow: locality express refusal -> pickup choice -> reject -> fresh approve -> matching receipt', async () => {
  // Run 1: reject
  const r1=createBridge('r-ui-rej')
  await r1.bridge.runDryRun({requestAddress:true})
  let v=r1.bridge.getViews()
  assert.equal(v.simulationLab.quotes.length,2)
  assert.equal(v.simulationLab.quotes[0].pickupPrice,305)
  assert.equal(v.simulationLab.quotes[1].pickupPrice,325)
  assert.equal(v.simulationLab.address.isDenial,true)
  assert.equal(v.simulationLab.address.isSkip,false)
  assert.deepEqual(v.simulationLab.fallbackOptions.map(o=>o.choice),['pickup','locality_estimate'])

  const picked=await r1.bridge.chooseFallback({choice:'pickup',peer:'printhub'})
  assert.equal(picked.ok,true)
  v=r1.bridge.getViews()
  assert.equal(v.decisionCentre.hasPending,true)
  assert.equal(v.decisionCentre.canApprove,true)
  assert.equal(v.decisionCentre.canReject,true)
  assert.equal(v.decisionCentre.terms.amount,305)
  assert.equal(v.decisionCentre.prompt,'Approve simulated pickup at PrintHub for \u20B9305?')
  assert.equal(r1.confirmCalls.length,0)

  await r1.bridge.reject({approvalId:v.decisionCentre.approvalId})
  v=r1.bridge.getViews()
  assert.equal(v.decisionCentre.canApprove,false)
  assert.equal(r1.confirmCalls.length,0)
  assert.equal(r1.addressCalls.length,0)
  assert.equal(v.auditVault.outcome,'REJECTED')
  assert.deepEqual(
    v.auditVault.receipt.history.map(h=>h.seq),
    v.auditVault.eventRows.map(e=>e.seq),
  )

  // Run 2: fresh run -> approve -> export JSON matches events
  const r2=createBridge('r-ui-ok')
  await r2.bridge.runDryRun({requestAddress:true})
  await r2.bridge.chooseFallback({choice:'pickup',peer:'printhub'})
  const pending=r2.bridge.getViews().decisionCentre
  await r2.bridge.approve({approvalId:pending.approvalId})
  const finalViews=r2.bridge.getViews()
  assert.equal(r2.confirmCalls.length,1)
  assert.equal(r2.addressCalls.length,0)
  assert.equal(finalViews.auditVault.outcome,'SIMULATED_SUCCESS')
  const parsed=JSON.parse(finalViews.auditVault.receiptJson)
  assert.equal(parsed.runId,'r-ui-ok')
  assert.equal(parsed.refusal.reason,'PROFILE_RESTRICTED')
  assert.equal(parsed.fallback,'pickup')
  assert.equal(parsed.userDecision,'APPROVED')
  assert.equal(parsed.outcome,'SIMULATED_SUCCESS')
  assert.deepEqual(
    parsed.history.map(h=>h.seq),
    finalViews.auditVault.eventRows.map(e=>e.seq),
  )
})

test('NOT_REQUESTED renders distinctly from DENY when address request is omitted', async () => {
  const {bridge,addressCalls}=createBridge('r-ui-skip')
  await bridge.runDryRun({requestAddress:false})
  const lab=bridge.getViews().simulationLab
  assert.equal(lab.address.status,'NOT_REQUESTED')
  assert.equal(lab.address.isSkip,true)
  assert.equal(lab.address.isDenial,false)
  assert.ok(lab.events.some(e=>e.badge==='NOT_REQUESTED'&&e.isSkip===true&&e.isDenial===false))
  assert.equal(addressCalls.length,0)
})

test('mid-run profile or selection change invalidates stale pending UI and blocks stale approve', async () => {
  const {bridge,confirmCalls}=createBridge('r-ui-stale')
  await bridge.runDryRun({requestAddress:true})
  await bridge.chooseFallback({choice:'pickup',peer:'printhub'})
  const oldApproval=bridge.getViews().decisionCentre
  assert.equal(oldApproval.canApprove,true)

  // Switch profile mid-run -> stale pending UI immediately invalidated
  bridge.setProfile('pickup')
  const afterProfile=bridge.getViews().decisionCentre
  assert.equal(afterProfile.hasPending,false)
  assert.equal(afterProfile.canApprove,false)
  assert.equal(afterProfile.canReject,false)

  // Attempt stale approve -> 0 mock executions
  const staleRes=await bridge.approve({approvalId:oldApproval.approvalId})
  assert.equal(staleRes.ok,false)
  assert.equal(confirmCalls.length,0)

  // Repeat check for selection change mid-run
  const h2=createBridge('r-ui-sel')
  await h2.bridge.runDryRun({requestAddress:true})
  await h2.bridge.chooseFallback({choice:'pickup',peer:'printhub'})
  const old2=h2.bridge.getViews().decisionCentre
  h2.bridge.setSelection({peer:'quickbind',quoteId:'qb-exp-1',mode:'pickup'})
  assert.equal(h2.bridge.getViews().decisionCentre.canApprove,false)
  const stale2=await h2.bridge.approve({approvalId:old2.approvalId})
  assert.equal(stale2.ok,false)
  assert.equal(h2.confirmCalls.length,0)
})
