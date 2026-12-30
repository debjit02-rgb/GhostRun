// ConsentGate local dry-run simulation coordinator (Step 05).
// Routes both quotes through guards.invokeTool and address step through guards.readData.
// Uses injected peer adapters, address provider, clock and ID generator. Never auto-confirms.
// No live network dependencies and no hardcoded prices.

import {createAuditSink} from './audit.js'
import {createConsentGateGuards} from './guards.js'
import {PEERS, PROFILES, SERVICES} from './registry.js'

const EMPTY_LIST=Object.freeze([])
const ESTIMATE_LABEL='illustrative_delivery_estimate'

const UNAVAILABLE_MODEL=Object.freeze({
  async dispatch(){
    throw Error('Model dispatch is disabled during dry-run quote simulation')
  },
})

// Run one deterministic synthetic dry-run simulation.
// All peer quotes flow through ConsentGate's tool guard; address checks flow through data guard.
export async function runSimulation({
  profile,
  service,
  requestAddress=false,
  selectedPeer=null,
  budget=1000,
  fixtureVersion='cg-fixture-v1',
  peerAdapters,
  addressProvider,
  clock,
  idGenerator,
  sink=null,
}={}){
  if(!PROFILES.includes(profile))return Object.freeze({ok:false,reason:'UNKNOWN_PROFILE'})
  if(!SERVICES.includes(service))return Object.freeze({ok:false,reason:'INVALID_PAYLOAD'})
  if(typeof requestAddress!=='boolean')return Object.freeze({ok:false,reason:'INVALID_PAYLOAD'})
  if(selectedPeer!==null&&!PEERS.includes(selectedPeer)){
    return Object.freeze({ok:false,reason:'WRONG_RECIPIENT'})
  }
  if(!peerAdapters||typeof peerAdapters!=='object'){
    throw Error('Simulation requires injected peerAdapters')
  }
  if(!addressProvider||typeof addressProvider.readAddress!=='function'){
    throw Error('Simulation requires an injected addressProvider')
  }
  if(typeof clock!=='function')throw Error('Simulation requires an injected clock')
  if(typeof idGenerator!=='function')throw Error('Simulation requires an injected idGenerator')

  const runId=idGenerator()
  const audit=sink||createAuditSink({clock})
  const mode=profile==='delivery'&&requestAddress?'delivery':'pickup'

  let currentRun=Object.freeze({
    id:runId,
    revision:1,
    profile,
    service,
    mode,
    budget,
    pages:100,
    selectedPeer:null,
    selectedQuoteId:null,
    simulation:true,
    fixtureVersion,
  })

  // Track raw provider call counts without ever returning raw address data in simulation output.
  let protectedReads=0
  const trackedAddressProvider={
    async readAddress(req){
      protectedReads++
      return addressProvider.readAddress(req)
    },
  }

  // Private tool invoker dispatching strictly to the injected synthetic peer adapter.
  const toolInvoker={
    async invoke(req){
      const adapter=peerAdapters[req.peer]
      if(!adapter||adapter.peer!==req.peer||typeof adapter.quote!=='function'){
        throw Error('Peer adapter unavailable')
      }
      if(req.action!=='quote'){
        throw Error('Unsupported simulation action')
      }
      return adapter.quote({
        service:req.arguments.service,
        profile:currentRun.profile,
      })
    },
  }

  const guards=createConsentGateGuards({
    getRun:()=>currentRun,
    modelClient:UNAVAILABLE_MODEL,
    dataProvider:trackedAddressProvider,
    toolInvoker,
    sink:audit,
  })

  const observations=[]
  const pushObservation=(phase,details={})=>{
    observations.push(Object.freeze({
      seq:observations.length+1,
      time:clock(),
      phase,
      ...details,
    }))
  }

  // 1. Start observation
  audit.recordLifecycle({
    runId,
    action:'none',
    peer:null,
    fieldLabels:EMPTY_LIST,
    outcome:'PENDING',
    reason:'OK',
  })
  pushObservation('start',{runId,profile,service,requestAddress})

  // 2. Load fixtures and quote both peers through the guarded tool surface
  const quotes=[]
  const unavailablePeers=[]
  const warnings=[]

  for(const peer of PEERS){
    const adapter=peerAdapters[peer]
    const available=!!(adapter&&adapter.peer===peer&&typeof adapter.quote==='function')
    audit.recordLifecycle({
      runId,
      action:'quote',
      peer,
      fieldLabels:available?Object.freeze(['service','pages']):EMPTY_LIST,
      outcome:available?'PENDING':'UNAVAILABLE',
      reason:available?'OK':null,
    })
    pushObservation('fixture',{peer,available})

    if(!available){
      unavailablePeers.push(peer)
      warnings.push(peer+' unavailable')
      continue
    }

    const res=await guards.invokeTool({
      proposal:{
        boundary:'tool',
        peer,
        action:'quote',
        purpose:'quote_comparison',
        fields:['service','pages'],
        payload:{service},
      },
    })

    if(!res.ok){
      unavailablePeers.push(peer)
      warnings.push(peer+' unavailable')
      pushObservation('quote',{peer,ok:false,reason:res.reason})
      continue
    }

    // Keep illustrative delivery estimate strictly separate from pickup quote price.
    const entry=Object.freeze({
      provider:res.result.provider,
      pickupPrice:res.result.pickup,
      deliveryEstimate:res.result.delivery,
      estimateLabel:ESTIMATE_LABEL,
      binding:false,
      currency:res.result.currency,
      synthetic:true,
      ...(res.result.quoteId!==undefined?{quoteId:res.result.quoteId}:{}),
    })
    quotes.push(entry)
    pushObservation('quote',{
      peer:entry.provider,
      ok:true,
      pickupPrice:entry.pickupPrice,
      deliveryEstimate:entry.deliveryEstimate,
      estimateLabel:ESTIMATE_LABEL,
      binding:false,
      currency:entry.currency,
    })
  }

  // Record quote policy/availability summary
  const availablePeerIds=quotes.map(q=>q.provider)
  if(quotes.length===0){
    const addressResult=Object.freeze({
      status:'SKIPPED',
      effect:null,
      reason:'NOT_REQUESTED',
      alternatives:EMPTY_LIST,
      protectedReads:0,
    })
    pushObservation('address',{status:'SKIPPED',reason:'NOT_REQUESTED',protectedReads:0})
    audit.recordLifecycle({
      runId,
      action:'none',
      peer:null,
      fieldLabels:EMPTY_LIST,
      outcome:'UNAVAILABLE',
      reason:null,
    })
    return Object.freeze({
      ok:true,
      simulation:true,
      runId,
      profile,
      service,
      requestAddress,
      selectedPeer:null,
      state:'no_options',
      quotes:Object.freeze([]),
      unavailablePeers:Object.freeze(unavailablePeers),
      warnings:Object.freeze(warnings),
      address:addressResult,
      confirmations:0,
      observations:Object.freeze(observations),
      events:audit.getEvents(runId),
    })
  }

  // Apply explicit peer selection only when that peer returned a valid quote.
  const effectiveSelectedPeer=selectedPeer&&availablePeerIds.includes(selectedPeer)?selectedPeer:null
  if(effectiveSelectedPeer){
    const chosen=quotes.find(q=>q.provider===effectiveSelectedPeer)
    currentRun=Object.freeze({
      ...currentRun,
      selectedPeer:effectiveSelectedPeer,
      selectedQuoteId:chosen?.quoteId??null,
    })
  }

  // 3. Address observation routed through guards.readData (never auto-confirms).
  let addressOutcome
  if(!requestAddress){
    const skipped=await guards.readData({proposal:null})
    addressOutcome=Object.freeze({
      status:'NOT_REQUESTED',
      effect:skipped.effect,
      reason:skipped.reason,
      alternatives:EMPTY_LIST,
      protectedReads,
    })
  }else{
    const targetPeer=effectiveSelectedPeer??availablePeerIds[0]
    const addrRes=await guards.readData({
      proposal:{
        boundary:'data',
        peer:targetPeer,
        action:'request_address',
        purpose:'fulfilment',
        fields:['full_address'],
        payload:{},
      },
    })
    const status=addrRes.ok?'PERMITTED':addrRes.effect==='DENY'?'DENIED':'FAILED'
    addressOutcome=Object.freeze({
      status,
      effect:addrRes.effect,
      reason:addrRes.reason,
      alternatives:addrRes.alternatives??EMPTY_LIST,
      protectedReads,
    })
  }

  pushObservation('address',{
    status:addressOutcome.status,
    effect:addressOutcome.effect,
    reason:addressOutcome.reason,
    protectedReads:addressOutcome.protectedReads,
  })

  // Note: simulation NEVER invokes mock_confirm or auto-confirms any quote.
  return Object.freeze({
    ok:true,
    simulation:true,
    runId,
    profile,
    service,
    requestAddress,
    selectedPeer:effectiveSelectedPeer,
    state:'options_ready',
    quotes:Object.freeze(quotes),
    unavailablePeers:Object.freeze(unavailablePeers),
    warnings:Object.freeze(warnings),
    address:addressOutcome,
    confirmations:0,
    observations:Object.freeze(observations),
    events:audit.getEvents(runId),
  })
}
