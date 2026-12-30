// ConsentGate user-chosen denial fallback coordinator (Step 06).
// Preserves the original refusal and surviving valid quotes.
// Never broadens profile, silently picks a peer, retries a refused address,
// infers a final amount from an estimate, or auto-confirms.

import {createAuditSink} from './audit.js'
import {validateQuoteResponse} from './contracts.js'
import {createConsentGateGuards} from './guards.js'
import {computePermittedFields, evaluatePolicy} from './policy.js'
import {PEERS, SYNTHETIC_ZONES} from './registry.js'

const EMPTY_LIST=Object.freeze([])

const UNAVAILABLE_MODEL=Object.freeze({
  async dispatch(){
    throw Error('Model dispatch is disabled during fallback selection')
  },
})

function filterValidQuotes(quotes){
  if(!Array.isArray(quotes))return []
  const valid=[]
  for(const q of quotes){
    const peer=q?.provider
    if(!PEERS.includes(peer))continue
    if(q.currency!=='INR'||q.synthetic!==true)continue
    if(!Number.isSafeInteger(q.pickupPrice)||q.pickupPrice<=0)continue
    valid.push(Object.freeze({
      provider:peer,
      pickupPrice:q.pickupPrice,
      ...(Number.isSafeInteger(q.deliveryEstimate)&&q.deliveryEstimate>0?{deliveryEstimate:q.deliveryEstimate}:{}),
      estimateLabel:'illustrative_delivery_estimate',
      binding:false,
      currency:'INR',
      synthetic:true,
      ...(q.quoteId!==undefined?{quoteId:q.quoteId}:{}),
    }))
  }
  return valid
}

function hasEstimateAdapter(peerAdapters,peer){
  const adapter=peerAdapters?.[peer]
  return !!(adapter&&adapter.peer===peer&&typeof adapter.estimate==='function')
}

export function createFallbackSession({
  run,
  quotes,
  refusal,
  peerAdapters={},
  addressProvider,
  sink=null,
  clock,
}={}){
  if(!run||typeof run!=='object')throw Error('Fallback session requires a trusted run object')
  if(!addressProvider||typeof addressProvider.readAddress!=='function'){
    throw Error('Fallback session requires an injected addressProvider')
  }
  if(typeof clock!=='function')throw Error('Fallback session requires an injected clock')

  const audit=sink||createAuditSink({clock})
  const originalRefusal=refusal?Object.freeze({...refusal}):null
  let currentQuotes=filterValidQuotes(quotes)
  let currentRun=Object.freeze({...run})
  let state=currentQuotes.length===0?'no_options':'awaiting_choice'
  let pendingApproval=null
  let latestEstimate=null
  const attempted=new Set()
  const exhaustedChoices=new Set()

  // Private tool invoker dispatching strictly to injected peer adapters.
  const toolInvoker={
    async invoke(req){
      const adapter=peerAdapters[req.peer]
      if(!adapter||adapter.peer!==req.peer){
        throw Error('Peer adapter unavailable')
      }
      if(req.action==='locality_estimate'){
        if(typeof adapter.estimate!=='function')throw Error('Estimate unavailable')
        return adapter.estimate({
          service:req.arguments.service,
          zone:req.arguments.zone,
        })
      }
      throw Error('Action cannot be executed without approval')
    },
  }

  const guards=createConsentGateGuards({
    getRun:()=>currentRun,
    modelClient:UNAVAILABLE_MODEL,
    dataProvider:addressProvider,
    toolInvoker,
    sink:audit,
  })

  // Compute permitted alternatives filtered by both policy and peer availability.
  function computeAlternatives(){
    if(state==='no_options'||state==='cancelled'||state==='invalidated'||state==='pending_approval'||state==='exhausted'){
      return EMPTY_LIST
    }
    const baseAllowed=originalRefusal&&Array.isArray(originalRefusal.alternatives)&&originalRefusal.alternatives.length>0
      ?originalRefusal.alternatives
      :(currentRun.profile==='pickup'?['pickup']:['pickup','locality_estimate'])

    const options=[]
    for(const choice of ['pickup','locality_estimate']){
      if(!baseAllowed.includes(choice))continue
      if(choice==='pickup'){
        const availablePeers=currentQuotes
          .map(q=>q.provider)
          .filter(p=>!attempted.has('pickup:'+p)&&!exhaustedChoices.has('pickup:'+p))
        if(availablePeers.length>0){
          options.push(Object.freeze({
            choice:'pickup',
            peers:Object.freeze(availablePeers),
            binding:false,
          }))
        }
      }else if(choice==='locality_estimate'){
        const availablePeers=currentQuotes
          .map(q=>q.provider)
          .filter(p=>{
            if(attempted.has('locality_estimate:'+p)||exhaustedChoices.has('locality_estimate:'+p))return false
            if(!hasEstimateAdapter(peerAdapters,p))return false
            const fields=computePermittedFields(currentRun.profile,'locality_estimate','delivery_estimate',p)
            return fields.includes('zone')
          })
        if(availablePeers.length>0){
          options.push(Object.freeze({
            choice:'locality_estimate',
            peers:Object.freeze(availablePeers),
            binding:false,
          }))
        }
      }
    }
    return Object.freeze(options)
  }

  function snapshot(){
    const alternatives=computeAlternatives()
    return Object.freeze({
      runId:currentRun.id,
      revision:currentRun.revision,
      profile:currentRun.profile,
      mode:currentRun.mode,
      selectedPeer:currentRun.selectedPeer,
      state,
      originalRefusal,
      quotes:Object.freeze([...currentQuotes]),
      alternatives,
      pending:pendingApproval,
      estimate:latestEstimate,
      confirmations:0,
    })
  }

  function cancel({revision=currentRun.revision}={}){
    if(revision!==currentRun.revision){
      return Object.freeze({ok:false,reason:'STALE_SELECTION',snapshot:snapshot()})
    }
    if(state==='cancelled'||state==='invalidated'||state==='pending_approval'){
      return Object.freeze({ok:false,reason:'STALE_SELECTION',snapshot:snapshot()})
    }
    state='cancelled'
    audit.recordUserAction({
      runId:currentRun.id,
      action:'cancel_run',
      peer:currentRun.selectedPeer,
      outcome:'CANCELLED',
    })
    return Object.freeze({ok:true,reason:'OK',snapshot:snapshot()})
  }

  function bumpRevision(){
    currentRun=Object.freeze({...currentRun,revision:currentRun.revision+1})
    if(state==='pending_approval')state='invalidated'
    pendingApproval=null
    return snapshot()
  }

  // Reject late quote replies belonging to a superseded runId, revision or cancelled session.
  function applyLateQuoteReply({runId,revision,quote}={}){
    if(runId!==currentRun.id||revision!==currentRun.revision||state==='cancelled'||state==='invalidated'||state==='pending_approval'||state==='exhausted'){
      return Object.freeze({accepted:false,reason:'STALE_SELECTION',snapshot:snapshot()})
    }
    const peer=quote?.provider
    const check=validateQuoteResponse(quote,peer)
    if(!check.ok){
      return Object.freeze({accepted:false,reason:check.reason,snapshot:snapshot()})
    }
    const idx=currentQuotes.findIndex(q=>q.provider===peer)
    const entry=Object.freeze({
      provider:check.value.provider,
      pickupPrice:check.value.pickup,
      deliveryEstimate:check.value.delivery,
      estimateLabel:'illustrative_delivery_estimate',
      binding:false,
      currency:check.value.currency,
      synthetic:true,
      ...(check.value.quoteId!==undefined?{quoteId:check.value.quoteId}:{}),
    })
    if(idx>=0){
      currentQuotes=currentQuotes.map((q,i)=>i===idx?entry:q)
    }else{
      currentQuotes=[...currentQuotes,entry]
    }
    if(state==='no_options')state='awaiting_choice'
    return Object.freeze({accepted:true,reason:'OK',snapshot:snapshot()})
  }

  // Handle explicit user choice of a fallback alternative (never silently picks a peer).
  async function chooseAlternative({choice,peer=null,revision=currentRun.revision,zone='ZONE_A'}={}){
    if(revision!==currentRun.revision){
      return Object.freeze({ok:false,reason:'STALE_SELECTION',snapshot:snapshot()})
    }
    if(state==='no_options'){
      return Object.freeze({ok:false,reason:'NOT_REQUESTED',snapshot:snapshot()})
    }
    if(state==='cancelled'||state==='invalidated'||state==='pending_approval'||state==='exhausted'){
      return Object.freeze({ok:false,reason:'STALE_SELECTION',snapshot:snapshot()})
    }
    if(choice==='decline'||choice==='cancel'){
      return cancel({revision})
    }
    if(choice!=='pickup'&&choice!=='locality_estimate'){
      return Object.freeze({ok:false,reason:'UNKNOWN_ACTION',snapshot:snapshot()})
    }
    // Never silently select a peer.
    if(!PEERS.includes(peer)){
      return Object.freeze({ok:false,reason:'WRONG_RECIPIENT',snapshot:snapshot()})
    }

    const key=choice+':'+peer
    if(attempted.has(key)){
      if(computeAlternatives().length===0)state='exhausted'
      return Object.freeze({ok:false,reason:'STALE_SELECTION',repeated:true,snapshot:snapshot()})
    }

    const alternatives=computeAlternatives()
    const match=alternatives.find(opt=>opt.choice===choice)
    if(!match||!match.peers.includes(peer)){
      // Check whether policy forbids this choice under the unchanged profile.
      if(choice==='locality_estimate'){
        const policyCheck=evaluatePolicy(currentRun,{
          boundary:'tool',
          peer,
          action:'locality_estimate',
          purpose:'delivery_estimate',
          fields:['service','zone'],
          payload:{service:currentRun.service,zone},
        })
        if(policyCheck.effect==='DENY'){
          return Object.freeze({ok:false,reason:policyCheck.reason,snapshot:snapshot()})
        }
      }
      return Object.freeze({ok:false,reason:'WRONG_RECIPIENT',snapshot:snapshot()})
    }

    const startedRevision=currentRun.revision
    attempted.add(key)

    if(choice==='pickup'){
      const chosenQuote=currentQuotes.find(q=>q.provider===peer)
      if(!chosenQuote||!chosenQuote.quoteId){
        exhaustedChoices.add(key)
        if(computeAlternatives().length===0)state='exhausted'
        return Object.freeze({ok:false,reason:'INVALID_PAYLOAD',snapshot:snapshot()})
      }

      // Record explicit user choice separately from policy decision.
      audit.recordUserAction({
        runId:currentRun.id,
        action:'choose_pickup',
        peer,
        outcome:null,
      })

      // Update selection and mode WITHOUT broadening profile.
      currentRun=Object.freeze({
        ...currentRun,
        revision:currentRun.revision+1,
        mode:'pickup',
        selectedPeer:peer,
        selectedQuoteId:chosenQuote.quoteId,
      })

      const pickupRevision=currentRun.revision
      // Reauthorize mock_confirm through tool guard -> REQUIRE_APPROVAL (zero confirmations).
      const guardRes=await guards.invokeTool({
        proposal:{
          boundary:'tool',
          peer,
          action:'mock_confirm',
          purpose:'confirmation',
          fields:['service','mode','quoteId','amount','currency'],
          payload:{
            service:currentRun.service,
            mode:'pickup',
            quoteId:chosenQuote.quoteId,
            amount:chosenQuote.pickupPrice,
            currency:'INR',
          },
        },
      })

      // Discard late guard result if run changed or session was cancelled/invalidated mid-flight.
      if(currentRun.revision!==pickupRevision||state==='cancelled'||state==='invalidated'){
        return Object.freeze({ok:false,reason:'STALE_SELECTION',snapshot:snapshot()})
      }

      if(guardRes.effect==='REQUIRE_APPROVAL'&&guardRes.pending){
        pendingApproval=guardRes.pending
        state='pending_approval'
        return Object.freeze({
          ok:true,
          effect:'REQUIRE_APPROVAL',
          reason:'APPROVAL_REQUIRED',
          pending:pendingApproval,
          snapshot:snapshot(),
        })
      }

      if(computeAlternatives().length===0)state='exhausted'
      return Object.freeze({
        ok:false,
        effect:guardRes.effect,
        reason:guardRes.reason,
        pending:null,
        snapshot:snapshot(),
      })
    }

    // choice === 'locality_estimate'
    if(!SYNTHETIC_ZONES.includes(zone)){
      exhaustedChoices.add(key)
      return Object.freeze({ok:false,reason:'INVALID_PAYLOAD',snapshot:snapshot()})
    }

    audit.recordUserAction({
      runId:currentRun.id,
      action:'choose_locality_estimate',
      peer,
      outcome:null,
    })

    const guardRes=await guards.invokeTool({
      proposal:{
        boundary:'tool',
        peer,
        action:'locality_estimate',
        purpose:'delivery_estimate',
        fields:['service','zone'],
        payload:{service:currentRun.service,zone},
      },
    })

    // Discard late estimate replies if run changed or was cancelled mid-flight.
    if(currentRun.revision!==startedRevision||state==='cancelled'){
      return Object.freeze({ok:false,reason:'STALE_SELECTION',snapshot:snapshot()})
    }

    if(!guardRes.ok){
      exhaustedChoices.add(key)
      if(computeAlternatives().length===0)state='exhausted'
      return Object.freeze({
        ok:false,
        effect:guardRes.effect,
        reason:guardRes.reason,
        estimate:null,
        snapshot:snapshot(),
      })
    }

    // Never infer a final confirmation amount from an estimate.
    latestEstimate=Object.freeze({
      peer,
      zone,
      estimateLabel:'illustrative_delivery_estimate',
      binding:false,
      result:guardRes.result,
    })
    state=computeAlternatives().length===0?'exhausted':'estimate_ready'
    return Object.freeze({
      ok:true,
      effect:'ALLOW',
      reason:'OK',
      estimate:latestEstimate,
      pending:null,
      snapshot:snapshot(),
    })
  }

  return Object.freeze({
    snapshot,
    chooseAlternative,
    cancel,
    bumpRevision,
    applyLateQuoteReply,
    getRun:()=>currentRun,
  })
}
