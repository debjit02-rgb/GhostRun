// ConsentGate sanitized event constructor and run-scoped in-memory audit sink (Step 03).
// Separates policy decisions, user actions, observations and boundary outcomes.
// Drops arbitrary strings, raw values, thrown error messages and tokens.

import {buildSafeEvent} from './contracts.js'
import {
  ACTORS,
  ALLOWED_EVENT_ACTIONS,
  BOUNDARIES,
  EFFECTS,
  EVENT_TYPES,
  FIELD_NAMES,
  OUTCOMES,
  REASONS,
} from './registry.js'

const SAFE_ID_RE=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/
const ALLOWED_FIELD_SET=new Set(FIELD_NAMES)
const REGISTERED_ACTION_SET=new Set(ALLOWED_EVENT_ACTIONS)

const EMPTY_FIELDS=Object.freeze([])

function sanitizeRunId(runId){
  return typeof runId==='string'&&SAFE_ID_RE.test(runId)?runId:'unknown-run'
}

function sanitizeAction(action){
  if(typeof action==='string'&&REGISTERED_ACTION_SET.has(action))return action
  return 'unknown_action'
}

function sanitizePeer(peer){
  if(typeof peer==='string'&&ACTORS.includes(peer))return peer
  return null
}

function sanitizeBoundary(boundary){
  if(typeof boundary==='string'&&BOUNDARIES.includes(boundary))return boundary
  return null
}

function sanitizeFieldLabels(fields){
  if(!Array.isArray(fields))return EMPTY_FIELDS
  const seen=new Set()
  const safe=[]
  for(const label of fields){
    if(typeof label==='string'&&ALLOWED_FIELD_SET.has(label)&&!seen.has(label)){
      seen.add(label)
      safe.push(label)
    }
  }
  return Object.freeze(safe)
}

function sanitizeEffect(effect){
  return typeof effect==='string'&&EFFECTS.includes(effect)?effect:null
}

function sanitizeReason(reason){
  return typeof reason==='string'&&REASONS.includes(reason)?reason:null
}

function sanitizeOutcome(outcome){
  return typeof outcome==='string'&&OUTCOMES.includes(outcome)?outcome:null
}

function sanitizeEventType(type){
  return typeof type==='string'&&EVENT_TYPES.includes(type)?type:'consentgate.decision'
}

// Construct a single allowlisted, frozen safe event from canonical metadata only.
export function createSafeEvent({
  type,
  time,
  seq,
  runId,
  stage,
  boundary=null,
  action,
  peer=null,
  fieldLabels=EMPTY_FIELDS,
  effect=null,
  reason=null,
  outcome=null,
}){
  return buildSafeEvent({
    type:sanitizeEventType(type),
    time,
    seq,
    runId:sanitizeRunId(runId),
    stage,
    boundary:sanitizeBoundary(boundary),
    action:sanitizeAction(action),
    peer:sanitizePeer(peer),
    fieldLabels:sanitizeFieldLabels(fieldLabels),
    effect:sanitizeEffect(effect),
    reason:sanitizeReason(reason),
    outcome:sanitizeOutcome(outcome),
    simulation:true,
  })
}

// Optional bus adapter compatible with window.dispatchEvent(new CustomEvent('ghostrun:event', {detail})).
export function createEventBusAdapter(target,eventName='ghostrun:event'){
  if(!target||typeof target.dispatchEvent!=='function'||typeof CustomEvent!=='function'){
    throw Error('Event target must support dispatchEvent with CustomEvent')
  }
  return event=>{
    target.dispatchEvent(new CustomEvent(eventName,{detail:event}))
  }
}

// Run-scoped in-memory sink. Keeps separate sequences and histories per runId.
export function createAuditSink({clock,bus=null}={}){
  if(typeof clock!=='function'){
    throw Error('Audit sink requires an injected clock function')
  }
  if(bus!==null&&typeof bus!=='function'){
    throw Error('Audit sink bus must be a function or null')
  }
  const histories=new Map()
  const counters=new Map()

  function nextSeq(runId){
    const current=counters.get(runId)||0
    const next=current+1
    counters.set(runId,next)
    return next
  }

  function append(entry){
    const runId=sanitizeRunId(entry.runId)
    const seq=nextSeq(runId)
    const time=clock()
    const event=createSafeEvent({...entry,runId,seq,time})
    let list=histories.get(runId)
    if(!list){
      list=[]
      histories.set(runId,list)
    }
    list.push(event)
    if(bus)bus(event)
    return event
  }

  // Record a policy authorization decision (ALLOW, DENY or REQUIRE_APPROVAL).
  function recordPolicyDecision({runId,boundary,action,peer,fieldLabels,decision}){
    const effect=sanitizeEffect(decision?.effect)
    const type=effect==='REQUIRE_APPROVAL'?'consentgate.approval_required':'consentgate.decision'
    const outcome=effect==='REQUIRE_APPROVAL'?'PENDING':null
    return append({
      type,
      runId,
      stage:'policy',
      boundary,
      action,
      peer,
      fieldLabels,
      effect,
      reason:decision?.reason??null,
      outcome,
    })
  }

  // Record an explicit user interaction separately from policy and tool outcomes.
  function recordUserAction({runId,action,peer=null,fieldLabels=EMPTY_FIELDS,outcome=null}){
    return append({
      type:'consentgate.approval_resolved',
      runId,
      stage:'user',
      boundary:null,
      action,
      peer,
      fieldLabels,
      effect:null,
      reason:null,
      outcome,
    })
  }

  // Record an omitted request (NOT_REQUESTED) outside the policy decision engine.
  function recordObservation({runId,boundary='data',action='request_address',peer=null,fieldLabels=EMPTY_FIELDS,reason='NOT_REQUESTED',outcome='NOT_REQUESTED'}){
    const type=boundary==='model'?'consentgate.model_outcome':boundary==='tool'?'consentgate.tool_outcome':'consentgate.data_outcome'
    return append({
      type,
      runId,
      stage:boundary==='model'?'model':boundary==='tool'?'tool':'data',
      boundary,
      action,
      peer,
      fieldLabels,
      effect:null,
      reason,
      outcome,
    })
  }

  // Record a model, data or tool execution outcome separately from policy decisions.
  function recordBoundaryOutcome({runId,boundary,action,peer=null,fieldLabels=EMPTY_FIELDS,outcome,reason=null}){
    const safeBoundary=sanitizeBoundary(boundary)||'tool'
    const type=safeBoundary==='model'?'consentgate.model_outcome':safeBoundary==='data'?'consentgate.data_outcome':'consentgate.tool_outcome'
    return append({
      type,
      runId,
      stage:safeBoundary,
      boundary:safeBoundary,
      action,
      peer,
      fieldLabels,
      effect:null,
      reason,
      outcome,
    })
  }

  // Record a run-level lifecycle observation (e.g. start or fixture load) using consentgate.run_outcome.
  function recordLifecycle({runId,action='none',peer=null,fieldLabels=EMPTY_FIELDS,outcome='PENDING',reason='OK'}){
    return append({
      type:'consentgate.run_outcome',
      runId,
      stage:'tool',
      boundary:null,
      action,
      peer,
      fieldLabels,
      effect:null,
      reason,
      outcome,
    })
  }

  function getEvents(runId){
    const key=sanitizeRunId(runId)
    const list=histories.get(key)
    return list?Object.freeze([...list]):Object.freeze([])
  }

  function getRuns(){
    return Object.freeze([...histories.keys()])
  }

  return Object.freeze({
    recordPolicyDecision,
    recordUserAction,
    recordObservation,
    recordBoundaryOutcome,
    recordLifecycle,
    getEvents,
    getRuns,
  })
}
