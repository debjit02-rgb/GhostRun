// ConsentGate runtime & peer integration adapter (Step 09).
// Connects ConsentGate guards, approval controller and audit sink to Modak's
// verified existing interfaces: connectRouter(engine, emit, authorize) and engine.onConsent.
// Uses injected local controlled transports only — zero live network or ordering calls.

import {createApprovalController} from './approval.js'
import {createAuditSink} from './audit.js'
import {validateTrustedRun} from './contracts.js'
import {buildSafeModelContext, createConsentGateGuards} from './guards.js'
import {evaluatePolicy} from './policy.js'
import {buildReceipt} from './receipt.js'
import {PEERS, SYNTHETIC_ZONES} from './registry.js'

const EMPTY_LIST=Object.freeze([])
const BARE_HOST_PORT_RE=/^[a-zA-Z0-9.-]+:\d{1,5}$/
const ALLOWED_MESSAGE_ROLES=new Set(['system','user','assistant','tool'])
const FORBIDDEN_MODEL_MESSAGE_KEYS=new Set([
  'full_address',
  'address',
  'realaddress',
  'liveorder',
  'livepayment',
  'chargecard',
  'realeffect',
])
const ZONE_TOKEN_RES=Object.freeze(
  SYNTHETIC_ZONES.map(zone=>new RegExp('\\b'+zone.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b','i')),
)

function isPlainObject(value){
  if(value===null||typeof value!=='object'||Array.isArray(value))return false
  const proto=Object.getPrototypeOf(value)
  return proto===Object.prototype||proto===null
}

// Recursively inspect JSON-normalized message content for disallowed keys and sensitive tokens.
// Defense-in-depth only; cannot catch paraphrased, encoded or unlabelled sensitive data.
function inspectMessageNode(node,{disallowZone,lowerTokens}){
  if(typeof node==='string'){
    const lower=node.toLowerCase()
    if(lower.includes('full_address'))return {ok:false,reason:'FIELD_NOT_ALLOWED'}
    if(lowerTokens.some(token=>lower.includes(token)))return {ok:false,reason:'FIELD_NOT_ALLOWED'}
    if(disallowZone&&ZONE_TOKEN_RES.some(re=>re.test(node)))return {ok:false,reason:'PROFILE_RESTRICTED'}
    return {ok:true}
  }
  if(Array.isArray(node)){
    for(const item of node){
      const check=inspectMessageNode(item,{disallowZone,lowerTokens})
      if(!check.ok)return check
    }
    return {ok:true}
  }
  if(isPlainObject(node)){
    for(const key of Object.keys(node)){
      const lk=key.toLowerCase()
      if(FORBIDDEN_MODEL_MESSAGE_KEYS.has(lk))return {ok:false,reason:'FIELD_NOT_ALLOWED'}
      if(disallowZone&&lk==='zone')return {ok:false,reason:'PROFILE_RESTRICTED'}
      const check=inspectMessageNode(node[key],{disallowZone,lowerTokens})
      if(!check.ok)return check
    }
    return {ok:true}
  }
  return {ok:true}
}

// Normalize an http/https peer origin (or strict host:port) and reject opaque 'null' origins.
function normalizeOrigin(raw){
  if(typeof raw!=='string'||!raw.length)return null
  try{
    const url=new URL(raw)
    if((url.protocol==='http:'||url.protocol==='https:')&&url.origin!=='null')return url.origin
  }catch{}
  if(BARE_HOST_PORT_RE.test(raw)){
    try{
      const url=new URL('http://'+raw)
      if(url.origin!=='null')return url.origin
    }catch{}
  }
  return null
}

// Create the local runtime integration adapter matching Modak's existing hook signatures.
export function createRuntimeIntegration({
  getRun,
  setRun=null,
  allowedPeers=Object.freeze([]),
  peerTransport,
  addressProvider,
  mockConfirm,
  forbiddenModelTokens=Object.freeze([]),
  sink=null,
  clock,
  idGenerator,
  ttlMs=300000,
  timeoutMs=5000,
}={}){
  if(typeof getRun!=='function')throw Error('Runtime integration requires getRun()')
  if(!peerTransport||typeof peerTransport.callQuote!=='function'){
    throw Error('Runtime integration requires peerTransport.callQuote()')
  }
  if(!addressProvider||typeof addressProvider.readAddress!=='function'){
    throw Error('Runtime integration requires addressProvider.readAddress()')
  }
  if(typeof mockConfirm!=='function')throw Error('Runtime integration requires mockConfirm()')
  if(typeof clock!=='function')throw Error('Runtime integration requires an injected clock')
  if(typeof idGenerator!=='function')throw Error('Runtime integration requires an injected idGenerator')

  const audit=sink||createAuditSink({clock})
  const allowedOriginSet=new Set(allowedPeers.map(normalizeOrigin).filter(Boolean))
  const tokenBlocklist=[...forbiddenModelTokens].filter(t=>typeof t==='string'&&t.length>0).map(t=>t.toLowerCase())
  // Validated quote cache used by default getTerms fallback when peerTransport.getTerms is absent.
  const validatedQuotes=new Map()

  const guards=createConsentGateGuards({
    getRun,
    modelClient:{
      async dispatch(){
        throw Error('Raw model transport is handled by Modak connectRouter')
      },
    },
    dataProvider:addressProvider,
    toolInvoker:{
      async invoke(req){
        if(req.action==='quote'){
          return peerTransport.callQuote({peer:req.peer,arguments:req.arguments})
        }
        throw Error('Unsupported transport action')
      },
    },
    sink:audit,
  })

  const approval=createApprovalController({
    getRun,
    getTerms:({peer,quoteId,service,mode})=>{
      if(typeof peerTransport.getTerms==='function'){
        return peerTransport.getTerms({peer,quoteId,service,mode})
      }
      const runCheck=validateTrustedRun(getRun())
      if(!runCheck.ok||allowedOriginSet.size===0||mode!=='pickup'){
        return {
          amount:null,
          currency:'INR',
          available:false,
          fixtureVersion:runCheck.ok?runCheck.value.fixtureVersion:null,
        }
      }
      const cached=validatedQuotes.get(peer)
      const matches=(
        cached&&
        cached.runId===runCheck.value.id&&
        cached.quoteId!==null&&
        cached.quoteId===quoteId&&
        cached.service===service&&
        cached.fixtureVersion===runCheck.value.fixtureVersion&&
        cached.currency==='INR'
      )
      if(!matches){
        return {
          amount:null,
          currency:'INR',
          available:false,
          fixtureVersion:runCheck.value.fixtureVersion,
        }
      }
      return {
        amount:cached.pickupPrice,
        currency:cached.currency,
        available:true,
        fixtureVersion:cached.fixtureVersion,
      }
    },
    mockConfirm,
    sink:audit,
    clock,
    idGenerator,
    ttlMs,
    timeoutMs,
  })

  // Compatible with site/core.js connectRouter(engine, emit, authorize).
  // Strict boolean return: true allows, false causes connectRouter to emit model.denied & throw.
  // Evaluates policy against trusted run state, validates optional typedContext via buildSafeModelContext,
  // and inspects serialized messages as defense-in-depth (not comprehensive PII detection).
  function authorizeModelMessages(messages,typedContext){
    const hasTypedContext=arguments.length>=2
    const run=getRun()
    const runCheck=validateTrustedRun(run)
    const runId=typeof run?.id==='string'?run.id:'unknown-run'
    if(!runCheck.ok){
      audit.recordPolicyDecision({
        runId,
        boundary:'model',
        action:'model_compare',
        peer:'ghostrun',
        fieldLabels:EMPTY_LIST,
        decision:{effect:'DENY',reason:runCheck.reason},
      })
      return false
    }

    const trusted=runCheck.value
    const baseFields=hasTypedContext&&isPlainObject(typedContext)&&Object.hasOwn(typedContext,'quote_summaries')
      ?['service','budget','quote_summaries']
      :['service','budget']
    const policyDecision=evaluatePolicy(trusted,{
      boundary:'model',
      peer:'ghostrun',
      action:'model_compare',
      purpose:'quote_comparison',
      fields:baseFields,
      payload:{service:trusted.service,budget:trusted.budget},
    })
    if(policyDecision.effect!=='ALLOW'){
      audit.recordPolicyDecision({
        runId:trusted.id,
        boundary:'model',
        action:'model_compare',
        peer:'ghostrun',
        fieldLabels:EMPTY_LIST,
        decision:policyDecision,
      })
      return false
    }

    // If caller supplied an explicit typedContext argument, reuse guards.js typed-context validation.
    if(hasTypedContext){
      if(typedContext===null||typedContext===undefined){
        audit.recordPolicyDecision({
          runId:trusted.id,
          boundary:'model',
          action:'model_compare',
          peer:'ghostrun',
          fieldLabels:EMPTY_LIST,
          decision:{effect:'DENY',reason:'INVALID_PAYLOAD'},
        })
        return false
      }
      const ctxCheck=buildSafeModelContext(typedContext,policyDecision.allowedFields)
      if(!ctxCheck.ok){
        audit.recordPolicyDecision({
          runId:trusted.id,
          boundary:'model',
          action:'model_compare',
          peer:'ghostrun',
          fieldLabels:EMPTY_LIST,
          decision:{effect:'DENY',reason:ctxCheck.reason},
        })
        return false
      }
    }

    if(!Array.isArray(messages)||messages.length===0){
      audit.recordPolicyDecision({
        runId:trusted.id,
        boundary:'model',
        action:'model_compare',
        peer:'ghostrun',
        fieldLabels:EMPTY_LIST,
        decision:{effect:'DENY',reason:'INVALID_PAYLOAD'},
      })
      return false
    }

    let parsed
    try{
      parsed=JSON.parse(JSON.stringify(messages))
    }catch{
      audit.recordPolicyDecision({
        runId:trusted.id,
        boundary:'model',
        action:'model_compare',
        peer:'ghostrun',
        fieldLabels:EMPTY_LIST,
        decision:{effect:'DENY',reason:'INVALID_PAYLOAD'},
      })
      return false
    }

    if(!Array.isArray(parsed)||parsed.length===0){
      audit.recordPolicyDecision({
        runId:trusted.id,
        boundary:'model',
        action:'model_compare',
        peer:'ghostrun',
        fieldLabels:EMPTY_LIST,
        decision:{effect:'DENY',reason:'INVALID_PAYLOAD'},
      })
      return false
    }

    for(const msg of parsed){
      if(
        !isPlainObject(msg)||
        typeof msg.role!=='string'||
        !ALLOWED_MESSAGE_ROLES.has(msg.role)||
        (Object.hasOwn(msg,'content')&&msg.content!==null&&typeof msg.content!=='string'&&!Array.isArray(msg.content))
      ){
        audit.recordPolicyDecision({
          runId:trusted.id,
          boundary:'model',
          action:'model_compare',
          peer:'ghostrun',
          fieldLabels:EMPTY_LIST,
          decision:{effect:'DENY',reason:'INVALID_PAYLOAD'},
        })
        return false
      }
    }

    const disallowZone=trusted.profile==='pickup'
    const inspection=inspectMessageNode(parsed,{disallowZone,lowerTokens:tokenBlocklist})
    if(!inspection.ok){
      const labels=inspection.reason==='PROFILE_RESTRICTED'?['zone']:['full_address']
      audit.recordPolicyDecision({
        runId:trusted.id,
        boundary:'model',
        action:'model_compare',
        peer:'ghostrun',
        fieldLabels:labels,
        decision:{effect:'DENY',reason:inspection.reason},
      })
      return false
    }

    audit.recordPolicyDecision({
      runId:trusted.id,
      boundary:'model',
      action:'model_compare',
      peer:'ghostrun',
      fieldLabels:policyDecision.allowedFields,
      decision:policyDecision,
    })
    return true
  }

  // Compatible with tests/interoperability.mjs engine.onConsent contract.
  // Returns 'allow' or 'decline' based on trusted run validity and configured allowedPeers.
  function handlePeerConsent(info){
    const run=getRun()
    const runCheck=validateTrustedRun(run)
    const peerOrigin=normalizeOrigin(info?.peerOrigin)
    if(!runCheck.ok||!peerOrigin||!allowedOriginSet.has(peerOrigin)){
      audit.recordPolicyDecision({
        runId:typeof run?.id==='string'?run.id:'unknown-run',
        boundary:'tool',
        action:'quote',
        peer:null,
        fieldLabels:EMPTY_LIST,
        decision:{effect:'DENY',reason:'WRONG_RECIPIENT'},
      })
      return 'decline'
    }
    return 'allow'
  }

  // Read quotes from both independent synthetic peers via the tool guard (partial failures tolerated).
  async function compareQuotes({service}={}){
    const quotes=[]
    const unavailable=[]
    const warnings=[]
    const run=getRun()
    const targetService=service??run?.service??'standard'

    for(const peer of PEERS){
      const res=await guards.invokeTool({
        proposal:{
          boundary:'tool',
          peer,
          action:'quote',
          purpose:'quote_comparison',
          fields:['service','pages'],
          payload:{service:targetService},
        },
      })
      if(res.ok){
        const runNow=validateTrustedRun(getRun())
        if(runNow.ok){
          validatedQuotes.set(peer,Object.freeze({
            runId:runNow.value.id,
            peer:res.result.provider,
            service:res.result.service??targetService,
            quoteId:res.result.quoteId??null,
            pickupPrice:res.result.pickup,
            currency:res.result.currency,
            fixtureVersion:res.result.fixtureVersion??runNow.value.fixtureVersion,
          }))
        }
        quotes.push(Object.freeze({
          provider:res.result.provider,
          pickupPrice:res.result.pickup,
          deliveryEstimate:res.result.delivery,
          estimateLabel:'illustrative_delivery_estimate',
          binding:false,
          currency:res.result.currency,
          synthetic:true,
          ...(res.result.quoteId!==undefined?{quoteId:res.result.quoteId}:{}),
        }))
      }else{
        validatedQuotes.delete(peer)
        unavailable.push(peer)
        warnings.push(peer+' unavailable')
      }
    }

    return Object.freeze({
      state:quotes.length===0?'no_options':'options_ready',
      quotes:Object.freeze(quotes),
      unavailable:Object.freeze(unavailable),
      warnings:Object.freeze(warnings),
    })
  }

  // Request synthetic full address for a specific peer via the data guard.
  async function requestFulfilmentAddress({peer,omit=false}={}){
    if(omit){
      return guards.readData({proposal:null})
    }
    return guards.readData({
      proposal:{
        boundary:'data',
        peer,
        action:'request_address',
        purpose:'fulfilment',
        fields:['full_address'],
        payload:{},
      },
    })
  }

  // Update trusted run selection (if caller supplied setRun) ONLY after policy allows REQUIRE_APPROVAL.
  function requestMockConfirmation({peer,quoteId,service,mode,amount,currency='INR'}){
    const proposal={
      boundary:'tool',
      peer,
      action:'mock_confirm',
      purpose:'confirmation',
      fields:['service','mode','quoteId','amount','currency'],
      payload:{service,mode,quoteId,amount,currency},
    }
    if(approval.getState().status==='confirming'){
      return approval.requestApproval({proposal})
    }
    if(typeof setRun==='function'){
      const prev=getRun()
      const prevCheck=validateTrustedRun(prev)
      if(prevCheck.ok){
        const candidateRun=Object.freeze({
          ...prevCheck.value,
          selectedPeer:peer,
          selectedQuoteId:quoteId,
          service,
          mode,
          revision:prevCheck.value.revision+1,
        })
        const preview=evaluatePolicy(candidateRun,proposal)
        if(preview.effect!=='REQUIRE_APPROVAL'){
          audit.recordPolicyDecision({
            runId:prevCheck.value.id,
            boundary:'tool',
            action:'mock_confirm',
            peer,
            fieldLabels:preview.effect==='DENY'?proposal.fields:preview.allowedFields,
            decision:preview,
          })
          return Object.freeze({
            ok:false,
            status:approval.getState().status,
            effect:preview.effect,
            reason:preview.reason,
            alternatives:preview.alternatives??EMPTY_LIST,
            pending:null,
          })
        }
        setRun(candidateRun)
      }
    }
    return approval.requestApproval({proposal})
  }

  function exportRunReceipt({quotes=[],selection=null}){
    const run=getRun()
    return buildReceipt({
      run,
      events:audit.getEvents(run.id),
      quotes,
      selection,
    })
  }

  return Object.freeze({
    authorizeModelMessages,
    handlePeerConsent,
    compareQuotes,
    requestFulfilmentAddress,
    requestMockConfirmation,
    decideApproval:approval.decide,
    cancelApproval:approval.cancel,
    getApprovalState:approval.getState,
    exportRunReceipt,
    getEvents:runId=>audit.getEvents(runId),
  })
}
