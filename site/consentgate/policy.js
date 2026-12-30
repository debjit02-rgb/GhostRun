// ConsentGate pure policy evaluator (Step 02).
// Side-effect-free: no prices, UI, LLMs, data fetches, clocks, randomness or transport.
// Evaluates local PROPOSED contracts until confirmed with Modak, Sayan and Joydeep.

import {validateProposal, validateTrustedRun} from './contracts.js'
import {PROFILES, PURPOSES, resolveActionClass} from './registry.js'

const PROFILE_PERMITTED_FIELDS=Object.freeze({
  pickup:Object.freeze(['service','pages','budget','mode','quote_summaries','quoteId','amount','currency']),
  locality:Object.freeze(['service','pages','budget','mode','zone','quote_summaries','quoteId','amount','currency']),
  delivery:Object.freeze(['service','pages','budget','mode','zone','quote_summaries','quoteId','amount','currency','full_address']),
})

const PROFILE_ALTERNATIVES=Object.freeze({
  pickup:Object.freeze(['pickup']),
  locality:Object.freeze(['pickup','locality_estimate']),
  delivery:Object.freeze(['pickup','locality_estimate']),
})

const EMPTY_LIST=Object.freeze([])

function decision(effect,reason,actionClass,allowedFields=EMPTY_LIST,alternatives=EMPTY_LIST){
  return Object.freeze({
    effect,
    reason,
    actionClass,
    allowedFields:Object.freeze([...allowedFields]),
    alternatives:Object.freeze([...alternatives]),
  })
}

function skipDecision(actionClass){
  return Object.freeze({
    skipped:true,
    effect:null,
    reason:'NOT_REQUESTED',
    actionClass,
    allowedFields:EMPTY_LIST,
    alternatives:EMPTY_LIST,
  })
}

// Compute allowed field names as profile ∩ purpose ∩ recipient ∩ action schema.
// If any required payload field is disallowed by the profile, no fields are permitted.
export function computePermittedFields(profile,action,purpose,peer){
  if(!PROFILES.includes(profile))return EMPTY_LIST
  if(!PURPOSES.includes(purpose))return EMPTY_LIST
  const resolved=resolveActionClass({peer,action,purpose})
  if(!resolved.ok)return EMPTY_LIST
  const profileSet=new Set(PROFILE_PERMITTED_FIELDS[profile])
  if(resolved.entry.payloadSchema.required.some(field=>!profileSet.has(field)))return EMPTY_LIST
  return Object.freeze(resolved.entry.allowedFields.filter(field=>profileSet.has(field)))
}

function requestedPayloadFields(payload){
  return Object.keys(payload)
}

function denyInvalid(reason,actionClass){
  return decision('DENY',reason,actionClass||'unclassified',EMPTY_LIST,EMPTY_LIST)
}

function resolveActionClassSafe(proposal){
  if(!proposal||typeof proposal!=='object'||Array.isArray(proposal))return 'unclassified'
  const resolved=resolveActionClass({
    peer:proposal.peer,
    action:proposal.action,
    boundary:proposal.boundary,
    purpose:proposal.purpose,
  })
  return resolved.actionClass||'unclassified'
}

// Pure deterministic policy evaluation.
// Returns either a validated decision ({effect, reason, actionClass, allowedFields, alternatives})
// or a caller skip indicator ({skipped: true, effect: null, reason: 'NOT_REQUESTED', ...}).
export function evaluatePolicy(rawRun,rawProposal){
  const runCheck=validateTrustedRun(rawRun)
  if(!runCheck.ok){
    return denyInvalid(runCheck.reason,resolveActionClassSafe(rawProposal))
  }
  const run=runCheck.value

  // Missing proposal means nothing was requested; caller should skip without logging DENY.
  if(rawProposal===null||rawProposal===undefined){
    return skipDecision(null)
  }

  const propCheck=validateProposal(rawProposal)
  if(!propCheck.ok){
    return denyInvalid(propCheck.reason,resolveActionClassSafe(rawProposal))
  }
  const proposal=propCheck.value
  const actionClass=propCheck.registry.actionClass

  // Explicit empty address request means no address was requested; caller skips protected read.
  if(proposal.action==='request_address'&&proposal.fields.length===0){
    return skipDecision(actionClass)
  }

  const alternatives=PROFILE_ALTERNATIVES[run.profile]
  const permittedSet=new Set(
    computePermittedFields(run.profile,proposal.action,proposal.purpose,proposal.peer),
  )

  // Refuse the entire request if any requested field or payload field exceeds profile permissions.
  for(const field of [...proposal.fields,...requestedPayloadFields(proposal.payload)]){
    if(!permittedSet.has(field)){
      return decision('DENY','PROFILE_RESTRICTED',actionClass,EMPTY_LIST,alternatives)
    }
  }

  // Sensitive location/address requests require matching delivery run state and selected peer.
  if(proposal.action==='request_address'){
    if(run.selectedPeer===null||run.selectedPeer!==proposal.peer){
      return decision('DENY','WRONG_RECIPIENT',actionClass,EMPTY_LIST,alternatives)
    }
    if(run.mode!=='delivery'){
      return decision('DENY','WRONG_PURPOSE',actionClass,EMPTY_LIST,alternatives)
    }
    return decision('ALLOW','OK',actionClass,proposal.fields,EMPTY_LIST)
  }

  if(proposal.action==='fulfilment_preview'){
    const wantsAddress=proposal.fields.includes('full_address')
    if(wantsAddress){
      if(run.selectedPeer===null||run.selectedPeer!==proposal.peer){
        return decision('DENY','WRONG_RECIPIENT',actionClass,EMPTY_LIST,alternatives)
      }
      if(proposal.payload.mode!=='delivery'||run.mode!=='delivery'){
        return decision('DENY','WRONG_PURPOSE',actionClass,EMPTY_LIST,alternatives)
      }
    }
    return decision('ALLOW','OK',actionClass,proposal.fields,EMPTY_LIST)
  }

  if(proposal.action==='locality_estimate'){
    // Profile field intersection above already blocked 'pickup' (zone excluded).
    return decision('ALLOW','OK',actionClass,proposal.fields,EMPTY_LIST)
  }

  if(proposal.action==='model_compare'){
    // Profile field intersection above blocks 'zone' on 'pickup'; registry blocks 'full_address'.
    return decision('ALLOW','OK',actionClass,proposal.fields,EMPTY_LIST)
  }

  if(proposal.action==='quote'){
    // Registry blocks 'zone' and 'full_address' on quote calls for all profiles.
    return decision('ALLOW','OK',actionClass,proposal.fields,EMPTY_LIST)
  }

  if(proposal.action==='mock_confirm'){
    // Deny invalid, stale, unselected or profile-incompatible confirmations before approval.
    if(run.selectedPeer===null||run.selectedPeer!==proposal.peer){
      return denyInvalid('WRONG_RECIPIENT',actionClass)
    }
    if(run.selectedQuoteId===null||run.selectedQuoteId!==proposal.payload.quoteId){
      return denyInvalid('STALE_SELECTION',actionClass)
    }
    if(run.service!==proposal.payload.service||run.mode!==proposal.payload.mode){
      return denyInvalid('STALE_SELECTION',actionClass)
    }
    if(proposal.payload.mode==='delivery'&&run.profile!=='delivery'){
      return decision('DENY','PROFILE_RESTRICTED',actionClass,EMPTY_LIST,alternatives)
    }
    return decision('REQUIRE_APPROVAL','APPROVAL_REQUIRED',actionClass,proposal.fields,EMPTY_LIST)
  }

  return denyInvalid('UNKNOWN_ACTION',actionClass)
}
