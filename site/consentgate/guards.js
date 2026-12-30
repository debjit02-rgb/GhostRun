// ConsentGate runtime adapter guards across model, data and tool boundaries (Step 04).
// Reads fresh trusted run state via getRun() immediately before every dispatch.
// Keeps injected providers private to the closure. Never performs live calls.
// Preserves REQUIRE_APPROVAL without executing mock_confirm (approval lifecycle is Step 07).

import {
  buildPendingApproval,
  validateAdvisoryPeerResponse,
  validateQuoteResponse,
} from './contracts.js'
import {readProtectedAddress} from './guarded-address.js'
import {evaluatePolicy} from './policy.js'
import {PEERS} from './registry.js'

const EMPTY_LIST=Object.freeze([])
const QUOTE_SUMMARY_KEYS=new Set(['provider','pickup','delivery','currency','synthetic'])
const FORBIDDEN_MODEL_KEYS=new Set([
  'prompt',
  'rawPrompt',
  'messages',
  'history',
  'toolReplies',
  'toolResults',
  'full_address',
  'address',
  'rawText',
])

function isPlainObject(value){
  if(value===null||typeof value!=='object'||Array.isArray(value))return false
  const proto=Object.getPrototypeOf(value)
  return proto===Object.prototype||proto===null
}

function isSafeAmount(value){
  return Number.isSafeInteger(value)&&value>=1&&value<=100000
}

function resolveSafeRunId(run){
  return typeof run?.id==='string'?run.id:'unknown-run'
}

// Validate typed quote summaries strictly (no extra or nested fields allowed).
function validateQuoteSummaries(raw){
  if(!Array.isArray(raw))return {ok:false}
  const clean=[]
  for(const item of raw){
    if(!isPlainObject(item))return {ok:false}
    for(const key of Object.keys(item)){
      if(!QUOTE_SUMMARY_KEYS.has(key))return {ok:false}
    }
    if(!PEERS.includes(item.provider))return {ok:false}
    if(item.currency!=='INR'||item.synthetic!==true)return {ok:false}
    const entry={provider:item.provider,currency:'INR',synthetic:true}
    if(item.pickup!==undefined){
      if(!isSafeAmount(item.pickup))return {ok:false}
      entry.pickup=item.pickup
    }
    if(item.delivery!==undefined){
      if(!isSafeAmount(item.delivery))return {ok:false}
      entry.delivery=item.delivery
    }
    if(entry.pickup===undefined&&entry.delivery===undefined)return {ok:false}
    clean.push(Object.freeze(entry))
  }
  return {ok:true,value:Object.freeze(clean)}
}

// Build outbound model context from approved typed values only.
// Explicitly refuses raw prompts, full_address, unfiltered history, tool replies and unknown keys.
export function buildSafeModelContext(rawContext,allowedFields){
  if(rawContext===undefined||rawContext===null)return {ok:true,value:null}
  if(!isPlainObject(rawContext))return {ok:false,reason:'INVALID_PAYLOAD'}
  const allowed=new Set(allowedFields)
  const out={}
  for(const key of Object.keys(rawContext)){
    if(FORBIDDEN_MODEL_KEYS.has(key)){
      return {ok:false,reason:key==='full_address'||key==='address'?'FIELD_NOT_ALLOWED':'INVALID_PAYLOAD'}
    }
    if(key!=='quote_summaries'){
      return {ok:false,reason:'INVALID_PAYLOAD'}
    }
    if(!allowed.has('quote_summaries')){
      return {ok:false,reason:'FIELD_NOT_ALLOWED'}
    }
    const summaries=validateQuoteSummaries(rawContext.quote_summaries)
    if(!summaries.ok)return {ok:false,reason:'INVALID_PAYLOAD'}
    out.quote_summaries=summaries.value
  }
  return {ok:true,value:Object.freeze(out)}
}

// Create the three ConsentGate boundary guards with private injected providers.
export function createConsentGateGuards({
  getRun,
  modelClient,
  dataProvider,
  toolInvoker,
  sink,
}={}){
  if(typeof getRun!=='function')throw Error('ConsentGate guards require a getRun() function')
  if(!modelClient||typeof modelClient.dispatch!=='function'){
    throw Error('ConsentGate guards require a modelClient with dispatch()')
  }
  if(!dataProvider||typeof dataProvider.readAddress!=='function'){
    throw Error('ConsentGate guards require a dataProvider with readAddress()')
  }
  if(!toolInvoker||typeof toolInvoker.invoke!=='function'){
    throw Error('ConsentGate guards require a toolInvoker with invoke()')
  }
  if(!sink)throw Error('ConsentGate guards require an audit sink')

  async function dispatchModel({proposal,context=null}={}){
    const run=getRun()
    const runId=resolveSafeRunId(run)
    const peer=proposal?.peer??null

    const decision=evaluatePolicy(run,proposal)
    if(decision.skipped===true){
      sink.recordObservation({
        runId,
        boundary:'model',
        action:'model_compare',
        peer,
        fieldLabels:EMPTY_LIST,
        reason:'NOT_REQUESTED',
        outcome:'NOT_REQUESTED',
      })
      return Object.freeze({ok:false,skipped:true,effect:null,reason:'NOT_REQUESTED',response:null})
    }

    if(decision.effect!=='ALLOW'||proposal.boundary!=='model'||proposal.action!=='model_compare'){
      const reason=decision.effect==='ALLOW'?'WRONG_BOUNDARY':decision.reason
      const effective=decision.effect==='ALLOW'?{...decision,effect:'DENY',reason}:decision
      sink.recordPolicyDecision({
        runId,
        boundary:'model',
        action:proposal?.action??'model_compare',
        peer,
        fieldLabels:proposal?.fields??EMPTY_LIST,
        decision:effective,
      })
      return Object.freeze({
        ok:false,
        skipped:false,
        effect:effective.effect,
        reason:effective.reason,
        alternatives:effective.alternatives??EMPTY_LIST,
        response:null,
      })
    }

    // Validate optional extra typed context (quote_summaries only); refuse raw prompts/history/address.
    const extra=buildSafeModelContext(context,decision.allowedFields)
    if(!extra.ok){
      const refused={effect:'DENY',reason:extra.reason,allowedFields:EMPTY_LIST,alternatives:EMPTY_LIST}
      sink.recordPolicyDecision({
        runId,
        boundary:'model',
        action:'model_compare',
        peer:proposal.peer,
        fieldLabels:proposal.fields,
        decision:refused,
      })
      return Object.freeze({
        ok:false,
        skipped:false,
        effect:'DENY',
        reason:extra.reason,
        alternatives:EMPTY_LIST,
        response:null,
      })
    }

    // Build fresh outbound model payload solely from approved typed values.
    const outbound={
      service:proposal.payload.service,
      budget:proposal.payload.budget,
    }
    if(proposal.payload.zone!==undefined)outbound.zone=proposal.payload.zone
    if(extra.value&&extra.value.quote_summaries!==undefined){
      outbound.quote_summaries=extra.value.quote_summaries
    }
    Object.freeze(outbound)

    sink.recordPolicyDecision({
      runId,
      boundary:'model',
      action:'model_compare',
      peer:proposal.peer,
      fieldLabels:decision.allowedFields,
      decision,
    })

    try{
      const response=await modelClient.dispatch(outbound)
      sink.recordBoundaryOutcome({
        runId,
        boundary:'model',
        action:'model_compare',
        peer:proposal.peer,
        fieldLabels:decision.allowedFields,
        outcome:'SIMULATED_SUCCESS',
        reason:'OK',
      })
      return Object.freeze({ok:true,skipped:false,effect:'ALLOW',reason:'OK',response})
    }catch{
      sink.recordBoundaryOutcome({
        runId,
        boundary:'model',
        action:'model_compare',
        peer:proposal.peer,
        fieldLabels:decision.allowedFields,
        outcome:'FAILED',
        reason:null,
      })
      return Object.freeze({ok:false,skipped:false,effect:'ALLOW',reason:'FAILED',response:null})
    }
  }

  async function readData({proposal}={}){
    // Always fetch fresh trusted run state before evaluating the data read.
    return readProtectedAddress({
      run:getRun(),
      proposal,
      provider:dataProvider,
      sink,
    })
  }

  async function invokeTool({proposal,transform=null}={}){
    const run=getRun()
    const runId=resolveSafeRunId(run)

    // Apply any argument/routing transformation FIRST, then validate and evaluate the final proposal.
    let finalProposal=proposal
    if(transform!==null){
      if(typeof transform!=='function'){
        const refused={effect:'DENY',reason:'INVALID_PAYLOAD',allowedFields:EMPTY_LIST,alternatives:EMPTY_LIST}
        sink.recordPolicyDecision({
          runId,
          boundary:'tool',
          action:proposal?.action??'unknown_action',
          peer:proposal?.peer??null,
          fieldLabels:EMPTY_LIST,
          decision:refused,
        })
        return Object.freeze({ok:false,skipped:false,effect:'DENY',reason:'INVALID_PAYLOAD',pending:null,result:null})
      }
      try{
        finalProposal=transform(proposal)
      }catch{
        sink.recordBoundaryOutcome({
          runId,
          boundary:'tool',
          action:proposal?.action??'unknown_action',
          peer:proposal?.peer??null,
          fieldLabels:EMPTY_LIST,
          outcome:'FAILED',
          reason:null,
        })
        return Object.freeze({ok:false,skipped:false,effect:'DENY',reason:'FAILED',pending:null,result:null})
      }
    }

    const peer=finalProposal?.peer??null
    const action=finalProposal?.action??'unknown_action'
    const decision=evaluatePolicy(run,finalProposal)

    if(decision.skipped===true){
      sink.recordObservation({
        runId,
        boundary:'tool',
        action,
        peer,
        fieldLabels:EMPTY_LIST,
        reason:'NOT_REQUESTED',
        outcome:'NOT_REQUESTED',
      })
      return Object.freeze({ok:false,skipped:true,effect:null,reason:'NOT_REQUESTED',pending:null,result:null})
    }

    if(decision.effect==='ALLOW'&&finalProposal.boundary!=='tool'){
      const refused={effect:'DENY',reason:'WRONG_BOUNDARY',allowedFields:EMPTY_LIST,alternatives:EMPTY_LIST}
      sink.recordPolicyDecision({
        runId,
        boundary:'tool',
        action,
        peer,
        fieldLabels:finalProposal?.fields??EMPTY_LIST,
        decision:refused,
      })
      return Object.freeze({ok:false,skipped:false,effect:'DENY',reason:'WRONG_BOUNDARY',pending:null,result:null})
    }

    sink.recordPolicyDecision({
      runId,
      boundary:finalProposal?.boundary??'tool',
      action,
      peer,
      fieldLabels:decision.effect==='DENY'?(finalProposal?.fields??EMPTY_LIST):decision.allowedFields,
      decision,
    })

    // Preserve approval-required state without invoking the tool (approval lifecycle is Step 07).
    if(decision.effect==='REQUIRE_APPROVAL'){
      let pending=null
      if(finalProposal.action==='mock_confirm'){
        pending=buildPendingApproval({
          run,
          peer:finalProposal.peer,
          quoteId:finalProposal.payload.quoteId,
          amount:finalProposal.payload.amount,
          currency:finalProposal.payload.currency,
        })
      }
      return Object.freeze({
        ok:false,
        skipped:false,
        effect:'REQUIRE_APPROVAL',
        reason:'APPROVAL_REQUIRED',
        alternatives:EMPTY_LIST,
        pending,
        result:null,
      })
    }

    if(decision.effect!=='ALLOW'){
      return Object.freeze({
        ok:false,
        skipped:false,
        effect:decision.effect,
        reason:decision.reason,
        alternatives:decision.alternatives??EMPTY_LIST,
        pending:null,
        result:null,
      })
    }

    const outbound=Object.freeze({
      peer:finalProposal.peer,
      action:finalProposal.action,
      purpose:finalProposal.purpose,
      arguments:Object.freeze({...finalProposal.payload}),
    })

    try{
      const result=await toolInvoker.invoke(outbound)
      if(finalProposal.action==='quote'){
        const checked=validateQuoteResponse(result,finalProposal.peer)
        if(!checked.ok){
          sink.recordBoundaryOutcome({
            runId,
            boundary:'tool',
            action:finalProposal.action,
            peer:finalProposal.peer,
            fieldLabels:decision.allowedFields,
            outcome:'FAILED',
            reason:checked.reason,
          })
          return Object.freeze({
            ok:false,
            skipped:false,
            effect:'ALLOW',
            reason:checked.reason,
            pending:null,
            result:null,
          })
        }
        sink.recordBoundaryOutcome({
          runId,
          boundary:'tool',
          action:finalProposal.action,
          peer:finalProposal.peer,
          fieldLabels:decision.allowedFields,
          outcome:'SIMULATED_SUCCESS',
          reason:'OK',
        })
        return Object.freeze({
          ok:true,
          skipped:false,
          effect:'ALLOW',
          reason:'OK',
          pending:null,
          result:checked.value,
        })
      }
      if(finalProposal.action==='locality_estimate'||finalProposal.action==='fulfilment_preview'){
        const checked=validateAdvisoryPeerResponse(result,finalProposal.peer)
        if(!checked.ok){
          sink.recordBoundaryOutcome({
            runId,
            boundary:'tool',
            action:finalProposal.action,
            peer:finalProposal.peer,
            fieldLabels:decision.allowedFields,
            outcome:'FAILED',
            reason:checked.reason,
          })
          return Object.freeze({
            ok:false,
            skipped:false,
            effect:'ALLOW',
            reason:checked.reason,
            pending:null,
            result:null,
          })
        }
        sink.recordBoundaryOutcome({
          runId,
          boundary:'tool',
          action:finalProposal.action,
          peer:finalProposal.peer,
          fieldLabels:decision.allowedFields,
          outcome:'SIMULATED_SUCCESS',
          reason:'OK',
        })
        return Object.freeze({
          ok:true,
          skipped:false,
          effect:'ALLOW',
          reason:'OK',
          pending:null,
          result:checked.value,
          unconfirmedSchema:true,
        })
      }
      sink.recordBoundaryOutcome({
        runId,
        boundary:'tool',
        action:finalProposal.action,
        peer:finalProposal.peer,
        fieldLabels:decision.allowedFields,
        outcome:'SIMULATED_SUCCESS',
        reason:'OK',
      })
      return Object.freeze({
        ok:true,
        skipped:false,
        effect:'ALLOW',
        reason:'OK',
        pending:null,
        result,
      })
    }catch{
      sink.recordBoundaryOutcome({
        runId,
        boundary:'tool',
        action:finalProposal.action,
        peer:finalProposal.peer,
        fieldLabels:decision.allowedFields,
        outcome:'FAILED',
        reason:null,
      })
      return Object.freeze({
        ok:false,
        skipped:false,
        effect:'ALLOW',
        reason:'FAILED',
        pending:null,
        result:null,
      })
    }
  }

  // Return only the guarded entry points; injected providers stay private.
  return Object.freeze({
    dispatchModel,
    readData,
    invokeTool,
  })
}
