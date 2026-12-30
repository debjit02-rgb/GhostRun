// ConsentGate contract validators and safe shape builders (Step 01).
// Pure validation only: keeps trusted run context strictly separate from untrusted proposals.
// Reuses context() from site/core.js for fulfilment mode and INR budget validation.

import {context as coreContext} from '../core.js'
import {
  ACTORS,
  ALLOWED_EVENT_ACTIONS,
  BOUNDARIES,
  CURRENCIES,
  EFFECTS,
  EVENT_STAGES,
  EVENT_TYPES,
  FIELD_NAMES,
  MODES,
  OUTCOMES,
  PEERS,
  PROFILES,
  PURPOSES,
  REASONS,
  SERVICES,
  SYNTHETIC_ZONES,
  resolveActionClass,
} from './registry.js'

const SAFE_ID_RE=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/

// Forbidden caller-supplied authority/override keys on untrusted inputs.
const APPROVAL_OVERRIDE_KEYS=new Set([
  'approved',
  'approval',
  'authorized',
  'bypass',
  'consent',
  'override',
  'effect',
  'decision',
  'actionClass',
  'allowAll',
  'skipGate',
])

const REAL_EFFECT_FLAG_KEYS=new Set([
  'realEffect',
  'liveOrder',
  'livePayment',
  'chargeCard',
  'realAddress',
])

function fail(reason,message){
  return {ok:false,reason,error:message}
}

function isPlainObject(value){
  if(value===null||typeof value!=='object'||Array.isArray(value))return false
  const proto=Object.getPrototypeOf(value)
  return proto===Object.prototype||proto===null
}

function hasOnlyKeys(obj,allowedKeys){
  for(const key of Object.keys(obj)){
    if(!allowedKeys.has(key))return key
  }
  return null
}

function isSafeId(value){
  return typeof value==='string'&&SAFE_ID_RE.test(value)
}

function isPositiveInt(value,min=1,max=100000){
  return Number.isSafeInteger(value)&&value>=min&&value<=max
}

function checkForbiddenFlags(obj,allowedOverrideKeys){
  for(const key of Object.keys(obj)){
    if(APPROVAL_OVERRIDE_KEYS.has(key)&&!allowedOverrideKeys?.has(key)){
      return fail('APPROVAL_OVERRIDE_FORBIDDEN','Caller cannot supply '+key)
    }
    if(REAL_EFFECT_FLAG_KEYS.has(key)){
      return fail('REAL_EFFECT_FORBIDDEN','Real-world flag is not permitted: '+key)
    }
  }
  return null
}

function validateValueByRule(value,rule){
  if(rule.type==='enum')return typeof value==='string'&&rule.values.includes(value)
  if(rule.type==='integer')return isPositiveInt(value,rule.min,rule.max)
  if(rule.type==='id')return isSafeId(value)
  return false
}

// Strict validation for nested proposal payloads (rejects unknown keys and nested objects).
function validateSchemaObject(obj,schema){
  if(!isPlainObject(obj))return fail('INVALID_PAYLOAD','Payload must be a plain object')
  const forbidden=checkForbiddenFlags(obj)
  if(forbidden)return forbidden
  const allowed=new Set(Object.keys(schema.properties))
  const extra=hasOnlyKeys(obj,allowed)
  if(extra)return fail('INVALID_PAYLOAD','Unknown payload field: '+extra)
  for(const key of schema.required){
    if(!Object.hasOwn(obj,key))return fail('INVALID_PAYLOAD','Missing required payload field: '+key)
  }
  for(const [key,rule] of Object.entries(schema.properties)){
    if(!Object.hasOwn(obj,key))continue
    if(!validateValueByRule(obj[key],rule)){
      return fail('INVALID_PAYLOAD','Invalid value for payload field: '+key)
    }
  }
  return {ok:true,reason:'OK'}
}

function normalizeFields(fields){
  if(!Array.isArray(fields))return fail('INVALID_PAYLOAD','Requested fields must be an array')
  const seen=new Set()
  const clean=[]
  for(const field of fields){
    if(typeof field!=='string'||!FIELD_NAMES.includes(field)){
      return fail('FIELD_NOT_ALLOWED','Unknown requested field label')
    }
    if(!seen.has(field)){
      seen.add(field)
      clean.push(field)
    }
  }
  return {ok:true,fields:Object.freeze(clean)}
}

const TRUSTED_RUN_KEYS=new Set([
  'id',
  'revision',
  'profile',
  'service',
  'mode',
  'budget',
  'selectedPeer',
  'selectedQuoteId',
  'pages',
  'simulation',
  'fixtureVersion',
])

// Validate trusted application-owned run context.
// Never construct this directly from peer manifests, model outputs or untrusted payloads.
export function validateTrustedRun(raw){
  if(!isPlainObject(raw))return fail('INVALID_PAYLOAD','Run context must be a plain object')
  const forbidden=checkForbiddenFlags(raw)
  if(forbidden)return forbidden
  const extra=hasOnlyKeys(raw,TRUSTED_RUN_KEYS)
  if(extra)return fail('INVALID_PAYLOAD','Unknown run field: '+extra)
  if(!isSafeId(raw.id))return fail('INVALID_PAYLOAD','Invalid run id')
  if(!isPositiveInt(raw.revision,1,1000000))return fail('INVALID_PAYLOAD','Invalid run revision')
  if(!PROFILES.includes(raw.profile))return fail('UNKNOWN_PROFILE','Unknown permission profile')
  if(!SERVICES.includes(raw.service))return fail('INVALID_PAYLOAD','Invalid service tier')
  if(raw.simulation!==true)return fail('REAL_EFFECT_FORBIDDEN','Only simulation runs are supported')
  if(!isSafeId(raw.fixtureVersion))return fail('INVALID_PAYLOAD','Invalid fixture version')
  if(raw.selectedPeer!==null&&!PEERS.includes(raw.selectedPeer)){
    return fail('WRONG_RECIPIENT','Unknown selected peer')
  }
  if(raw.selectedQuoteId!==null&&!isSafeId(raw.selectedQuoteId)){
    return fail('INVALID_PAYLOAD','Invalid selected quote id')
  }

  let job
  try{
    job=coreContext(raw.mode,raw.budget)
  }catch(err){
    return fail('INVALID_PAYLOAD',err.message)
  }
  if(raw.pages!==undefined&&raw.pages!==job.pages){
    return fail('INVALID_PAYLOAD','Only 100-page synthetic jobs are supported')
  }

  return {
    ok:true,
    reason:'OK',
    value:Object.freeze({
      id:raw.id,
      revision:raw.revision,
      profile:raw.profile,
      service:raw.service,
      mode:job.mode,
      budget:job.budget,
      pages:job.pages,
      selectedPeer:raw.selectedPeer,
      selectedQuoteId:raw.selectedQuoteId,
      simulation:true,
      fixtureVersion:raw.fixtureVersion,
    }),
  }
}

const PROPOSAL_KEYS=new Set([
  'boundary',
  'peer',
  'action',
  'purpose',
  'fields',
  'payload',
])

// Validate an untrusted proposal (from model, manifest, peer or UI request) and resolve
// its actionClass exclusively from the local trusted registry.
export function validateProposal(raw){
  if(!isPlainObject(raw))return fail('INVALID_PAYLOAD','Proposal must be a plain object')
  const forbidden=checkForbiddenFlags(raw)
  if(forbidden)return forbidden
  const extra=hasOnlyKeys(raw,PROPOSAL_KEYS)
  if(extra)return fail('INVALID_PAYLOAD','Unknown proposal field: '+extra)
  if(!BOUNDARIES.includes(raw.boundary))return fail('WRONG_BOUNDARY','Unknown boundary')
  if(!PURPOSES.includes(raw.purpose))return fail('WRONG_PURPOSE','Invalid or missing purpose')

  const resolved=resolveActionClass({
    peer:raw.peer,
    action:raw.action,
    boundary:raw.boundary,
    purpose:raw.purpose,
  })
  if(!resolved.ok)return fail(resolved.reason,'Action rejected by local registry')

  const fieldCheck=normalizeFields(raw.fields)
  if(!fieldCheck.ok)return fieldCheck
  for(const field of fieldCheck.fields){
    if(!resolved.entry.allowedFields.includes(field)){
      return fail('FIELD_NOT_ALLOWED','Field is not permitted for action '+raw.action)
    }
  }

  const payload=raw.payload===undefined?{}:raw.payload
  const payloadCheck=validateSchemaObject(payload,resolved.entry.payloadSchema)
  if(!payloadCheck.ok)return payloadCheck

  return {
    ok:true,
    reason:'OK',
    value:Object.freeze({
      boundary:raw.boundary,
      peer:raw.peer,
      action:raw.action,
      purpose:raw.purpose,
      fields:fieldCheck.fields,
      payload:Object.freeze({...payload}),
    }),
    registry:Object.freeze({
      actionClass:resolved.actionClass,
      effectClass:resolved.entry.effectClass,
      realEffect:false,
      requiresApproval:resolved.entry.requiresApproval,
    }),
  }
}

const QUOTE_RESPONSE_KEYS=new Set([
  'provider',
  'pickup',
  'delivery',
  'currency',
  'synthetic',
  'service',
  'quoteId',
  'fixtureVersion',
])

// Validate a peer quote response against the existing synthetic INR contract.
// Optional service/quoteId/fixtureVersion are proposed extensions for Joydeep to confirm.
export function validateQuoteResponse(raw,expectedPeer){
  if(!isPlainObject(raw))return fail('INVALID_PAYLOAD','Quote response must be a plain object')
  const extra=hasOnlyKeys(raw,QUOTE_RESPONSE_KEYS)
  if(extra)return fail('INVALID_PAYLOAD','Unknown quote response field: '+extra)
  if(!PEERS.includes(expectedPeer)||raw.provider!==expectedPeer){
    return fail('WRONG_RECIPIENT','Quote provider does not match expected peer')
  }
  if(!CURRENCIES.includes(raw.currency))return fail('INVALID_PAYLOAD','Unsupported currency')
  if(raw.synthetic!==true)return fail('REAL_EFFECT_FORBIDDEN','Only synthetic quotes are accepted')
  if(!isPositiveInt(raw.pickup))return fail('INVALID_PAYLOAD','Invalid pickup amount')
  if(!isPositiveInt(raw.delivery))return fail('INVALID_PAYLOAD','Invalid delivery amount')
  if(raw.service!==undefined&&!SERVICES.includes(raw.service)){
    return fail('INVALID_PAYLOAD','Invalid service tier in quote response')
  }
  if(raw.quoteId!==undefined&&!isSafeId(raw.quoteId)){
    return fail('INVALID_PAYLOAD','Invalid quote id in quote response')
  }
  if(raw.fixtureVersion!==undefined&&!isSafeId(raw.fixtureVersion)){
    return fail('INVALID_PAYLOAD','Invalid fixture version in quote response')
  }

  const normalized={
    provider:raw.provider,
    pickup:raw.pickup,
    delivery:raw.delivery,
    currency:raw.currency,
    synthetic:true,
  }
  if(raw.service!==undefined)normalized.service=raw.service
  if(raw.quoteId!==undefined)normalized.quoteId=raw.quoteId
  if(raw.fixtureVersion!==undefined)normalized.fixtureVersion=raw.fixtureVersion
  return {ok:true,reason:'OK',value:Object.freeze(normalized)}
}

const ADVISORY_ALLOWED_KEYS=new Set([
  'provider',
  'synthetic',
  'currency',
  'service',
  'mode',
  'zone',
  'deliveryEstimate',
  'binding',
])

// Validate confirmed invariants for advisory peer responses (locality_estimate / fulfilment_preview).
// Strips unconfirmed keys instead of inventing peer contracts; guarantees non-binding output.
export function validateAdvisoryPeerResponse(raw,expectedPeer){
  if(!isPlainObject(raw))return fail('INVALID_PAYLOAD','Peer response must be a plain object')
  const forbidden=checkForbiddenFlags(raw)
  if(forbidden)return forbidden
  if(!PEERS.includes(expectedPeer)||raw.provider!==expectedPeer){
    return fail('WRONG_RECIPIENT','Peer response provider does not match expected peer')
  }
  if(raw.synthetic!==true){
    return fail('REAL_EFFECT_FORBIDDEN','Only synthetic peer responses are accepted')
  }
  if(Object.hasOwn(raw,'binding')&&raw.binding!==false){
    return fail('INVALID_PAYLOAD','Advisory peer responses must be non-binding')
  }
  if(Object.hasOwn(raw,'currency')&&!CURRENCIES.includes(raw.currency)){
    return fail('INVALID_PAYLOAD','Unsupported currency in peer response')
  }
  if(Object.hasOwn(raw,'service')&&!SERVICES.includes(raw.service)){
    return fail('INVALID_PAYLOAD','Invalid service tier in peer response')
  }
  if(Object.hasOwn(raw,'mode')&&!MODES.includes(raw.mode)){
    return fail('INVALID_PAYLOAD','Invalid fulfilment mode in peer response')
  }
  if(Object.hasOwn(raw,'zone')&&!SYNTHETIC_ZONES.includes(raw.zone)){
    return fail('INVALID_PAYLOAD','Invalid zone in peer response')
  }
  if(Object.hasOwn(raw,'deliveryEstimate')&&!isPositiveInt(raw.deliveryEstimate)){
    return fail('INVALID_PAYLOAD','Invalid delivery estimate in peer response')
  }

  const normalized={
    provider:raw.provider,
    synthetic:true,
    binding:false,
  }
  for(const key of ['currency','service','mode','zone','deliveryEstimate']){
    if(Object.hasOwn(raw,key)&&ADVISORY_ALLOWED_KEYS.has(key)){
      normalized[key]=raw[key]
    }
  }
  return {ok:true,reason:'OK',value:Object.freeze(normalized),unconfirmedSchema:true}
}

const DECISION_KEYS=new Set([
  'effect',
  'reason',
  'actionClass',
  'allowedFields',
  'alternatives',
])

export function validateDecision(raw){
  if(!isPlainObject(raw))return fail('INVALID_PAYLOAD','Decision must be a plain object')
  const extra=hasOnlyKeys(raw,DECISION_KEYS)
  if(extra)return fail('INVALID_PAYLOAD','Unknown decision field: '+extra)
  if(!EFFECTS.includes(raw.effect))return fail('INVALID_PAYLOAD','Unknown decision effect')
  if(!REASONS.includes(raw.reason))return fail('INVALID_PAYLOAD','Unknown decision reason')
  const allowed=normalizeFields(raw.allowedFields)
  if(!allowed.ok)return allowed
  if(!Array.isArray(raw.alternatives)||raw.alternatives.some(a=>typeof a!=='string'||!['pickup','locality_estimate'].includes(a))){
    return fail('INVALID_PAYLOAD','Invalid alternatives list')
  }
  if(typeof raw.actionClass!=='string')return fail('INVALID_PAYLOAD','Missing action class')
  return {
    ok:true,
    reason:'OK',
    value:Object.freeze({
      effect:raw.effect,
      reason:raw.reason,
      actionClass:raw.actionClass,
      allowedFields:allowed.fields,
      alternatives:Object.freeze([...raw.alternatives]),
    }),
  }
}

const SAFE_EVENT_KEYS=new Set([
  'type',
  'time',
  'seq',
  'runId',
  'stage',
  'boundary',
  'action',
  'peer',
  'fieldLabels',
  'effect',
  'reason',
  'outcome',
  'simulation',
])

// Sanitized event compatible with existing ghostrun:event ({type, time}) plus allowlisted metadata.
export function validateSafeEvent(raw){
  if(!isPlainObject(raw))return fail('INVALID_PAYLOAD','Event must be a plain object')
  const forbidden=checkForbiddenFlags(raw,SAFE_EVENT_KEYS)
  if(forbidden)return forbidden
  const extra=hasOnlyKeys(raw,SAFE_EVENT_KEYS)
  if(extra)return fail('INVALID_PAYLOAD','Unknown event field: '+extra)
  if(!EVENT_TYPES.includes(raw.type))return fail('INVALID_PAYLOAD','Unknown event type')
  if(!Number.isSafeInteger(raw.time)||raw.time<0)return fail('INVALID_PAYLOAD','Invalid event timestamp')
  if(!isPositiveInt(raw.seq,1,1000000))return fail('INVALID_PAYLOAD','Invalid event sequence number')
  if(!isSafeId(raw.runId))return fail('INVALID_PAYLOAD','Invalid event run id')
  if(!EVENT_STAGES.includes(raw.stage))return fail('INVALID_PAYLOAD','Invalid event stage')
  if(raw.boundary!==null&&!BOUNDARIES.includes(raw.boundary))return fail('WRONG_BOUNDARY','Invalid event boundary')
  if(typeof raw.action!=='string'||!ALLOWED_EVENT_ACTIONS.includes(raw.action))return fail('INVALID_PAYLOAD','Invalid event action')
  if(raw.peer!==null&&!ACTORS.includes(raw.peer))return fail('WRONG_RECIPIENT','Invalid event peer')
  const fields=normalizeFields(raw.fieldLabels)
  if(!fields.ok)return fields
  if(raw.effect!==null&&!EFFECTS.includes(raw.effect))return fail('INVALID_PAYLOAD','Invalid event effect')
  if(raw.reason!==null&&!REASONS.includes(raw.reason))return fail('INVALID_PAYLOAD','Invalid event reason')
  if(raw.outcome!==null&&!OUTCOMES.includes(raw.outcome))return fail('INVALID_PAYLOAD','Invalid event outcome')
  if(raw.simulation!==true)return fail('REAL_EFFECT_FORBIDDEN','Events must mark simulation:true')

  return {
    ok:true,
    reason:'OK',
    value:Object.freeze({
      type:raw.type,
      time:raw.time,
      seq:raw.seq,
      runId:raw.runId,
      stage:raw.stage,
      boundary:raw.boundary,
      action:raw.action,
      peer:raw.peer,
      fieldLabels:fields.fields,
      effect:raw.effect,
      reason:raw.reason,
      outcome:raw.outcome,
      simulation:true,
    }),
  }
}

export function buildSafeEvent(input){
  const check=validateSafeEvent(input)
  if(!check.ok)throw Error(check.reason+': '+check.error)
  return check.value
}

const PENDING_APPROVAL_KEYS=new Set([
  'runId',
  'revision',
  'profile',
  'peer',
  'action',
  'quoteId',
  'service',
  'mode',
  'amount',
  'currency',
  'fixtureVersion',
  'reason',
  'simulation',
  'prompt',
])

function formatApprovalPrompt({mode,peer,amount}){
  const label=peer==='printhub'?'PrintHub':'QuickBind'
  return 'Approve simulated '+mode+' at '+label+' for \u20B9'+amount+'?'
}

export function validatePendingApproval(raw){
  if(!isPlainObject(raw))return fail('INVALID_PAYLOAD','Pending approval must be a plain object')
  const forbidden=checkForbiddenFlags(raw)
  if(forbidden)return forbidden
  const extra=hasOnlyKeys(raw,PENDING_APPROVAL_KEYS)
  if(extra)return fail('INVALID_PAYLOAD','Unknown pending approval field: '+extra)
  if(!isSafeId(raw.runId))return fail('INVALID_PAYLOAD','Invalid run id')
  if(!isPositiveInt(raw.revision,1,1000000))return fail('INVALID_PAYLOAD','Invalid revision')
  if(!PROFILES.includes(raw.profile))return fail('UNKNOWN_PROFILE','Unknown profile')
  if(!PEERS.includes(raw.peer))return fail('WRONG_RECIPIENT','Unknown peer')
  if(raw.action!=='mock_confirm')return fail('UNKNOWN_ACTION','Pending approval only supports mock_confirm')
  if(!isSafeId(raw.quoteId))return fail('INVALID_PAYLOAD','Invalid quote id')
  if(!SERVICES.includes(raw.service))return fail('INVALID_PAYLOAD','Invalid service tier')
  if(!MODES.includes(raw.mode))return fail('INVALID_PAYLOAD','Invalid fulfilment mode')
  if(!isPositiveInt(raw.amount))return fail('INVALID_PAYLOAD','Invalid approval amount')
  if(!CURRENCIES.includes(raw.currency))return fail('INVALID_PAYLOAD','Unsupported currency')
  if(!isSafeId(raw.fixtureVersion))return fail('INVALID_PAYLOAD','Invalid fixture version')
  if(raw.reason!=='APPROVAL_REQUIRED')return fail('INVALID_PAYLOAD','Pending approval reason must be APPROVAL_REQUIRED')
  if(raw.simulation!==true)return fail('REAL_EFFECT_FORBIDDEN','Only simulated approvals are supported')
  const expectedPrompt=formatApprovalPrompt(raw)
  if(raw.prompt!==expectedPrompt)return fail('INVALID_PAYLOAD','Approval prompt does not match bound terms')

  return {
    ok:true,
    reason:'OK',
    value:Object.freeze({
      runId:raw.runId,
      revision:raw.revision,
      profile:raw.profile,
      peer:raw.peer,
      action:'mock_confirm',
      quoteId:raw.quoteId,
      service:raw.service,
      mode:raw.mode,
      amount:raw.amount,
      currency:raw.currency,
      fixtureVersion:raw.fixtureVersion,
      reason:'APPROVAL_REQUIRED',
      simulation:true,
      prompt:expectedPrompt,
    }),
  }
}

export function buildPendingApproval({run,peer,quoteId,amount,currency='INR'}){
  const runCheck=validateTrustedRun(run)
  if(!runCheck.ok)throw Error(runCheck.reason+': '+runCheck.error)
  const trusted=runCheck.value
  const candidate={
    runId:trusted.id,
    revision:trusted.revision,
    profile:trusted.profile,
    peer,
    action:'mock_confirm',
    quoteId,
    service:trusted.service,
    mode:trusted.mode,
    amount,
    currency,
    fixtureVersion:trusted.fixtureVersion,
    reason:'APPROVAL_REQUIRED',
    simulation:true,
    prompt:formatApprovalPrompt({mode:trusted.mode,peer,amount}),
  }
  const check=validatePendingApproval(candidate)
  if(!check.ok)throw Error(check.reason+': '+check.error)
  return check.value
}
