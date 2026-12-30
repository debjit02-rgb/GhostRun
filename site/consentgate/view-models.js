// ConsentGate view models, event mappings and UI callbacks for Sayan's 4 screens (Step 10).
// Runtime policy/approval controllers remain the sole decision authority.
// Leaves component design and DOM rendering entirely to Sayan.

import {createApprovalController} from './approval.js'
import {createAuditSink} from './audit.js'
import {createFallbackSession} from './fallback.js'
import {computePermittedFields} from './policy.js'
import {buildReceipt, exportReceiptJson} from './receipt.js'
import {MODES, PEERS, PROFILES, SERVICES} from './registry.js'
import {runSimulation} from './simulation.js'

const DISCLOSURE='Simulation only. No order was placed and no payment was made.'
const EMPTY_LIST=Object.freeze([])

const PROFILE_LABELS=Object.freeze({
  pickup:Object.freeze({id:'pickup',label:'Pickup',description:'No location or address shared.'}),
  locality:Object.freeze({id:'locality',label:'Locality only',description:'Synthetic zone allowed when needed; full address blocked.'}),
  delivery:Object.freeze({id:'delivery',label:'Home delivery',description:'Requested synthetic address allowed only for selected fulfilment peer.'}),
})

// Safe fixed badge mapping keeping NOT_REQUESTED visually distinct from DENY.
function deriveBadge(event){
  if(event.outcome==='NOT_REQUESTED'||event.reason==='NOT_REQUESTED')return 'NOT_REQUESTED'
  if(event.effect==='DENY')return 'DENY'
  if(event.effect==='REQUIRE_APPROVAL')return 'APPROVAL_REQUIRED'
  if(event.effect==='ALLOW')return 'ALLOW'
  if(event.outcome)return event.outcome
  if(event.stage==='user')return 'USER_ACTION'
  return 'OBSERVED'
}

export function mapEventForUi(event){
  return Object.freeze({
    seq:event.seq,
    time:event.time,
    stage:event.stage,
    action:event.action,
    peer:event.peer,
    boundary:event.boundary,
    fieldLabels:Object.freeze([...event.fieldLabels]),
    effect:event.effect,
    reason:event.reason,
    outcome:event.outcome,
    badge:deriveBadge(event),
    isDenial:event.effect==='DENY',
    isSkip:event.outcome==='NOT_REQUESTED'||event.reason==='NOT_REQUESTED',
  })
}

export function mapEventsForUi(events){
  if(!Array.isArray(events))return EMPTY_LIST
  return Object.freeze(events.map(mapEventForUi))
}

// 1. Permission Studio view model (3 profiles + runtime-derived purpose field labels).
export function buildPermissionStudioView(run){
  const activeProfile=PROFILES.includes(run?.profile)?run.profile:'pickup'
  const activeService=SERVICES.includes(run?.service)?run.service:'standard'
  const profiles=PROFILES.map(id=>Object.freeze({
    ...PROFILE_LABELS[id],
    selected:id===activeProfile,
    purposes:Object.freeze({
      quoteComparison:computePermittedFields(id,'quote','quote_comparison','printhub'),
      modelComparison:computePermittedFields(id,'model_compare','quote_comparison','ghostrun'),
      deliveryEstimate:computePermittedFields(id,'locality_estimate','delivery_estimate','printhub'),
      fulfilmentAddress:computePermittedFields(id,'request_address','fulfilment','printhub'),
      confirmation:computePermittedFields(id,'mock_confirm','confirmation','printhub'),
    }),
  }))

  return Object.freeze({
    activeProfile,
    activeService,
    profiles:Object.freeze(profiles),
    simulation:true,
    disclosure:DISCLOSURE,
  })
}

// 2. Simulation Lab view model (both quotes, disclosure, denial/skip distinction, fallback, events).
export function buildSimulationLabView({simulation=null,fallbackSnapshot=null,events=[]}={}){
  const addrStatus=simulation?.address?.status??'NOT_REQUESTED'
  const isDenial=addrStatus==='DENIED'
  const isSkip=addrStatus==='NOT_REQUESTED'||addrStatus==='SKIPPED'
  const quotes=simulation?Object.freeze(simulation.quotes.map(q=>Object.freeze({
    peer:q.provider,
    pickupPrice:q.pickupPrice,
    deliveryEstimate:q.deliveryEstimate,
    estimateLabel:q.estimateLabel,
    binding:false,
    currency:q.currency,
  }))):EMPTY_LIST

  return Object.freeze({
    simulation:true,
    disclosure:DISCLOSURE,
    state:fallbackSnapshot?.state??simulation?.state??'idle',
    quotes,
    warnings:simulation?Object.freeze([...simulation.warnings]):EMPTY_LIST,
    unavailablePeers:simulation?Object.freeze([...simulation.unavailablePeers]):EMPTY_LIST,
    address:Object.freeze({
      status:addrStatus,
      reason:simulation?.address?.reason??'NOT_REQUESTED',
      protectedReads:simulation?.address?.protectedReads??0,
      isDenial,
      isSkip,
    }),
    fallbackOptions:fallbackSnapshot?fallbackSnapshot.alternatives:EMPTY_LIST,
    events:mapEventsForUi(events),
  })
}

// 3. Decision Centre view model (exact pending terms, approve/reject enabled only when fresh and unexpired).
export function buildDecisionCentreView({approvalState=null,run=null,termsAvailable=true,clock=null}={}){
  const status=approvalState?.status??'idle'
  const pending=approvalState?.pending??null
  if(!pending||status!=='pending'){
    return Object.freeze({
      status,
      hasPending:false,
      approvalId:null,
      terms:null,
      prompt:null,
      canApprove:false,
      canReject:false,
      disabledReason:status==='idle'?null:'STALE_SELECTION',
      simulation:true,
    })
  }

  let expired=false
  if(typeof clock==='function'){
    const now=clock()
    expired=!Number.isFinite(now)||!Number.isSafeInteger(pending.expiresAt)||now>=pending.expiresAt
  }
  const s=pending.summary
  const matchesRun=Boolean(
    run&&
    run.id===s.runId&&
    run.revision===s.revision&&
    run.profile===s.profile&&
    run.service===s.service&&
    run.mode===s.mode&&
    run.selectedPeer===s.peer&&
    run.selectedQuoteId===s.quoteId&&
    run.fixtureVersion===s.fixtureVersion
  )
  const fresh=!expired&&matchesRun&&termsAvailable
  const disabledReason=expired?'STALE_SELECTION':(!termsAvailable?'UNAVAILABLE':(!matchesRun?'STALE_SELECTION':null))

  return Object.freeze({
    status:expired?'expired':status,
    hasPending:true,
    approvalId:pending.approvalId,
    expiresAt:pending.expiresAt,
    terms:Object.freeze({
      runId:s.runId,
      revision:s.revision,
      profile:s.profile,
      peer:s.peer,
      service:s.service,
      mode:s.mode,
      quoteId:s.quoteId,
      amount:s.amount,
      currency:s.currency,
      fixtureVersion:s.fixtureVersion,
    }),
    prompt:s.prompt,
    canApprove:fresh,
    canReject:fresh,
    disabledReason,
    simulation:true,
  })
}

// 4. Audit Vault view model (matching run history and deterministic receipt JSON).
export function buildAuditVaultView({run,events=[],quotes=[],selection=null}){
  const receipt=buildReceipt({run,events,quotes,selection})
  const receiptJson=exportReceiptJson({run,events,quotes,selection})
  return Object.freeze({
    simulation:true,
    disclosure:DISCLOSURE,
    runId:receipt.runId,
    profile:receipt.profile,
    outcome:receipt.outcome,
    refusal:receipt.refusal,
    fallback:receipt.fallback,
    userDecision:receipt.userDecision,
    selection:receipt.selection,
    eventRows:mapEventsForUi(events.filter(e=>e.runId===receipt.runId)),
    receipt,
    receiptJson,
  })
}

// Cohesive bridge tying all 4 AgentLens screens to ConsentGate runtime authority.
export function createAgentLensBridge({
  initialRun,
  peerAdapters,
  addressProvider,
  mockConfirm,
  sink=null,
  clock,
  idGenerator,
  ttlMs=300000,
  timeoutMs=5000,
}={}){
  if(!initialRun||typeof initialRun!=='object')throw Error('AgentLens bridge requires initialRun')
  if(typeof clock!=='function')throw Error('AgentLens bridge requires an injected clock')
  if(typeof idGenerator!=='function')throw Error('AgentLens bridge requires an injected idGenerator')

  const audit=sink||createAuditSink({clock})
  let currentRun=Object.freeze({...initialRun})
  let lastSimulation=null
  let fallbackSession=null
  let currentSelection=null

  const approval=createApprovalController({
    getRun:()=>currentRun,
    getTerms:({peer,quoteId})=>{
      const q=lastSimulation?.quotes?.find(x=>x.provider===peer&&(quoteId?x.quoteId===quoteId:true))
      if(!q)return {available:false,amount:null,currency:'INR',fixtureVersion:currentRun.fixtureVersion}
      return {
        available:true,
        amount:currentRun.mode==='pickup'?q.pickupPrice:q.deliveryEstimate,
        currency:q.currency,
        fixtureVersion:currentRun.fixtureVersion,
      }
    },
    mockConfirm,
    sink:audit,
    clock,
    idGenerator,
    ttlMs,
    timeoutMs,
  })

  function invalidatePendingOnChange(){
    if(approval.getState().pending){
      approval.invalidate({reason:'STALE_SELECTION'})
    }
    if(fallbackSession){
      fallbackSession.bumpRevision()
    }
  }

  function setProfile(profile){
    if(!PROFILES.includes(profile))return Object.freeze({ok:false,reason:'UNKNOWN_PROFILE'})
    if(profile===currentRun.profile)return Object.freeze({ok:true,views:getViews()})
    invalidatePendingOnChange()
    currentRun=Object.freeze({...currentRun,profile,revision:currentRun.revision+1})
    return Object.freeze({ok:true,views:getViews()})
  }

  function setService(service){
    if(!SERVICES.includes(service))return Object.freeze({ok:false,reason:'INVALID_PAYLOAD'})
    if(service===currentRun.service)return Object.freeze({ok:true,views:getViews()})
    invalidatePendingOnChange()
    currentRun=Object.freeze({...currentRun,service,revision:currentRun.revision+1})
    return Object.freeze({ok:true,views:getViews()})
  }

  function setSelection({peer=null,quoteId=null,mode=currentRun.mode}={}){
    if(peer!==null&&!PEERS.includes(peer))return Object.freeze({ok:false,reason:'WRONG_RECIPIENT'})
    if(!MODES.includes(mode))return Object.freeze({ok:false,reason:'INVALID_PAYLOAD'})
    invalidatePendingOnChange()
    currentRun=Object.freeze({
      ...currentRun,
      selectedPeer:peer,
      selectedQuoteId:quoteId,
      mode,
      revision:currentRun.revision+1,
    })
    currentSelection=null
    return Object.freeze({ok:true,views:getViews()})
  }

  async function runDryRun({requestAddress=false,selectedPeer=null}={}){
    const runId=currentRun.id
    const sim=await runSimulation({
      profile:currentRun.profile,
      service:currentRun.service,
      requestAddress,
      selectedPeer,
      budget:currentRun.budget,
      fixtureVersion:currentRun.fixtureVersion,
      peerAdapters,
      addressProvider,
      clock,
      idGenerator:()=>runId,
      sink:audit,
    })
    if(!sim.ok){
      return Object.freeze({ok:false,reason:sim.reason,views:getViews()})
    }
    invalidatePendingOnChange()
    lastSimulation=sim
    currentRun=Object.freeze({
      ...currentRun,
      mode:currentRun.profile==='delivery'&&requestAddress?'delivery':'pickup',
      selectedPeer:lastSimulation.selectedPeer,
      selectedQuoteId:null,
      revision:currentRun.revision+1,
    })
    currentSelection=null
    fallbackSession=createFallbackSession({
      run:currentRun,
      quotes:lastSimulation.quotes,
      refusal:lastSimulation.address,
      peerAdapters,
      addressProvider,
      sink:audit,
      clock,
    })
    return Object.freeze({ok:true,simulation:lastSimulation,views:getViews()})
  }

  async function chooseFallback({choice,peer=null,zone='ZONE_A'}={}){
    if(!fallbackSession){
      return Object.freeze({ok:false,reason:'NOT_REQUESTED',views:getViews()})
    }
    const activeSession=fallbackSession
    const res=await activeSession.chooseAlternative({choice,peer,zone})
    if(fallbackSession!==activeSession){
      return Object.freeze({ok:false,reason:'STALE_SELECTION',views:getViews()})
    }
    if(res.ok&&choice==='pickup'){
      currentRun=Object.freeze({...activeSession.getRun()})
      const quote=lastSimulation?.quotes?.find(q=>q.provider===peer)
      if(quote?.quoteId){
        const reqRes=approval.requestApproval({
          emitPolicy:false,
          proposal:{
            boundary:'tool',
            peer,
            action:'mock_confirm',
            purpose:'confirmation',
            fields:['service','mode','quoteId','amount','currency'],
            payload:{
              service:currentRun.service,
              mode:'pickup',
              quoteId:quote.quoteId,
              amount:quote.pickupPrice,
              currency:'INR',
            },
          },
        })
        if(!reqRes.ok){
          return Object.freeze({...res,ok:false,reason:reqRes.reason,pending:null,views:getViews()})
        }
        currentSelection=Object.freeze({
          peer,
          service:currentRun.service,
          mode:'pickup',
          amount:quote.pickupPrice,
          currency:'INR',
          quoteId:quote.quoteId,
        })
      }
    }
    return Object.freeze({...res,views:getViews()})
  }

  async function approve({approvalId,runId=currentRun.id,revision=currentRun.revision}={}){
    const res=await approval.decide({approvalId,userAction:'approve',runId,revision})
    return Object.freeze({...res,views:getViews()})
  }

  async function reject({approvalId,runId=currentRun.id,revision=currentRun.revision}={}){
    const res=await approval.decide({approvalId,userAction:'reject',runId,revision})
    return Object.freeze({...res,views:getViews()})
  }

  function getViews({clock:viewClock=null}={}){
    const events=audit.getEvents(currentRun.id)
    const fallbackSnapshot=fallbackSession?fallbackSession.snapshot():null
    const termsAvailable=Boolean(
      !currentSelection||lastSimulation?.quotes?.some(q=>q.provider===currentSelection.peer),
    )
    return Object.freeze({
      permissionStudio:buildPermissionStudioView(currentRun),
      simulationLab:buildSimulationLabView({simulation:lastSimulation,fallbackSnapshot,events}),
      decisionCentre:buildDecisionCentreView({approvalState:approval.getState(),run:currentRun,termsAvailable,clock:viewClock}),
      auditVault:buildAuditVaultView({
        run:currentRun,
        events,
        quotes:lastSimulation?.quotes??[],
        selection:currentSelection,
      }),
    })
  }

  return Object.freeze({
    setProfile,
    setService,
    setSelection,
    runDryRun,
    chooseFallback,
    approve,
    reject,
    getViews,
    getRun:()=>currentRun,
  })
}
