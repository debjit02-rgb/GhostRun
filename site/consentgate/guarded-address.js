// Minimal guarded address read (Step 03).
// Evaluates policy BEFORE accessing the injected fake provider.
// Records omitted requests as NOT_REQUESTED outside the decision engine.
// Never logs or copies raw address values, thrown messages or tokens into events.

import {evaluatePolicy} from './policy.js'

const EMPTY_LIST=Object.freeze([])

function isOmittedAddressRequest(proposal){
  return proposal===null||proposal===undefined
}

function resolveSafeRunId(run){
  return typeof run?.id==='string'?run.id:'unknown-run'
}

export async function readProtectedAddress({run,proposal,provider,sink}){
  if(!provider||typeof provider.readAddress!=='function'){
    throw Error('Guarded address read requires a provider with readAddress()')
  }
  if(!sink){
    throw Error('Guarded address read requires an audit sink')
  }

  const runId=resolveSafeRunId(run)
  const peer=proposal?.peer??null

  // Omitted request: skip outside the policy decision engine, zero provider reads.
  if(isOmittedAddressRequest(proposal)){
    sink.recordObservation({
      runId,
      boundary:'data',
      action:'request_address',
      peer,
      fieldLabels:EMPTY_LIST,
      reason:'NOT_REQUESTED',
      outcome:'NOT_REQUESTED',
    })
    return Object.freeze({
      ok:false,
      skipped:true,
      effect:null,
      reason:'NOT_REQUESTED',
      alternatives:EMPTY_LIST,
      value:null,
    })
  }

  const decision=evaluatePolicy(run,proposal)

  if(decision.skipped===true){
    sink.recordObservation({
      runId,
      boundary:'data',
      action:'request_address',
      peer,
      fieldLabels:EMPTY_LIST,
      reason:'NOT_REQUESTED',
      outcome:'NOT_REQUESTED',
    })
    return Object.freeze({
      ok:false,
      skipped:true,
      effect:null,
      reason:'NOT_REQUESTED',
      alternatives:EMPTY_LIST,
      value:null,
    })
  }

  // Record policy decision BEFORE any access attempt.
  const safeFields=decision.effect==='ALLOW'?decision.allowedFields:(proposal?.fields??EMPTY_LIST)
  sink.recordPolicyDecision({
    runId,
    boundary:proposal?.boundary??'data',
    action:proposal?.action??'request_address',
    peer,
    fieldLabels:safeFields,
    decision,
  })

  if(decision.effect!=='ALLOW'){
    return Object.freeze({
      ok:false,
      skipped:false,
      effect:decision.effect,
      reason:decision.reason,
      alternatives:decision.alternatives,
      value:null,
    })
  }

  // Defense-in-depth: only request_address with full_address allowed may read the address provider.
  if(proposal.action!=='request_address'||!decision.allowedFields.includes('full_address')){
    sink.recordBoundaryOutcome({
      runId,
      boundary:'data',
      action:proposal.action,
      peer,
      fieldLabels:EMPTY_LIST,
      outcome:'FAILED',
      reason:'WRONG_PURPOSE',
    })
    return Object.freeze({
      ok:false,
      skipped:false,
      effect:'DENY',
      reason:'WRONG_PURPOSE',
      alternatives:EMPTY_LIST,
      value:null,
    })
  }

  try{
    const value=await provider.readAddress({
      peer:proposal.peer,
      purpose:proposal.purpose,
    })
    sink.recordBoundaryOutcome({
      runId,
      boundary:'data',
      action:'request_address',
      peer:proposal.peer,
      fieldLabels:Object.freeze(['full_address']),
      outcome:'SIMULATED_SUCCESS',
      reason:'OK',
    })
    return Object.freeze({
      ok:true,
      skipped:false,
      effect:'ALLOW',
      reason:'OK',
      alternatives:EMPTY_LIST,
      value,
    })
  }catch{
    // Never propagate, log or store the thrown error message or stack.
    sink.recordBoundaryOutcome({
      runId,
      boundary:'data',
      action:'request_address',
      peer:proposal.peer,
      fieldLabels:Object.freeze(['full_address']),
      outcome:'FAILED',
      reason:null,
    })
    return Object.freeze({
      ok:false,
      skipped:false,
      effect:'ALLOW',
      reason:'FAILED',
      alternatives:EMPTY_LIST,
      value:null,
    })
  }
}
