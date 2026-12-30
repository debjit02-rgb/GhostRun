// ConsentGate one-use approval state machine (Step 07).
// Stores pending approval terms privately in application state behind a trusted UI callback.
// Exposes only a safe summary and opaque correlation ID.
// Consumes approval synchronously once before async mock dispatch.
// Never retries after timeout, never lets approval override a denial or real effect.

import {createAuditSink} from './audit.js'
import {buildPendingApproval} from './contracts.js'
import {evaluatePolicy} from './policy.js'

const CONFIRM_FIELDS=Object.freeze(['service','mode','quoteId','amount','currency'])
const EMPTY_FIELDS=Object.freeze([])
const DEFAULT_TTL_MS=300000
const DEFAULT_TIMEOUT_MS=5000

const TIMEOUT_SENTINEL=Symbol('approval_dispatch_timeout')

function dispatchWithTimeout(fn,args,timeoutMs){
  let timer=null
  const work=Promise.resolve().then(()=>fn(args))
  const timeout=new Promise(resolve=>{
    timer=setTimeout(()=>resolve(TIMEOUT_SENTINEL),timeoutMs)
  })
  return Promise.race([work,timeout]).finally(()=>{
    if(timer!==null)clearTimeout(timer)
  })
}

export function createApprovalController({
  getRun,
  getTerms,
  mockConfirm,
  sink=null,
  clock,
  idGenerator,
  ttlMs=DEFAULT_TTL_MS,
  timeoutMs=DEFAULT_TIMEOUT_MS,
}={}){
  if(typeof getRun!=='function')throw Error('Approval controller requires getRun()')
  if(typeof getTerms!=='function')throw Error('Approval controller requires getTerms()')
  if(typeof mockConfirm!=='function')throw Error('Approval controller requires mockConfirm()')
  if(typeof clock!=='function')throw Error('Approval controller requires an injected clock')
  if(typeof idGenerator!=='function')throw Error('Approval controller requires an injected idGenerator')
  if(!Number.isSafeInteger(ttlMs)||ttlMs<=0)throw Error('ttlMs must be a positive safe integer')
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<=0)throw Error('timeoutMs must be a positive safe integer')

  const audit=sink||createAuditSink({clock})

  // Private mutable approval state — never exposed directly to proposals or UI.
  let status='idle'
  let pending=null
  let consumed=false

  function clearPending(nextStatus){
    pending=null
    status=nextStatus
  }

  function makeProposalFromTerms({peer,service,mode,quoteId,amount,currency}){
    return {
      boundary:'tool',
      peer,
      action:'mock_confirm',
      purpose:'confirmation',
      fields:[...CONFIRM_FIELDS],
      payload:{service,mode,quoteId,amount,currency},
    }
  }

  function publicSummary(){
    if(!pending)return null
    return Object.freeze({
      approvalId:pending.approvalId,
      expiresAt:pending.expiresAt,
      summary:pending.summary,
    })
  }

  function getState(){
    return Object.freeze({
      status,
      pending:publicSummary(),
    })
  }

  function issuePending(run,{peer,quoteId,amount,currency}){
    const summary=buildPendingApproval({run,peer,quoteId,amount,currency})
    const approvalId=idGenerator()
    const expiresAt=clock()+ttlMs
    pending={
      approvalId,
      expiresAt,
      runId:summary.runId,
      revision:summary.revision,
      profile:summary.profile,
      peer:summary.peer,
      action:'mock_confirm',
      quoteId:summary.quoteId,
      service:summary.service,
      mode:summary.mode,
      amount:summary.amount,
      currency:summary.currency,
      fixtureVersion:summary.fixtureVersion,
      summary,
    }
    consumed=false
    status='pending'
    return publicSummary()
  }

  // Evaluate a proposal and create a pending approval ONLY when policy returns REQUIRE_APPROVAL.
  // Approval claims inside proposals and denied/real-effect actions are rejected here.
  function requestApproval({proposal,emitPolicy=true}={}){
    const run=getRun()
    const runId=typeof run?.id==='string'?run.id:'unknown-run'
    if(status==='confirming'){
      audit.recordPolicyDecision({
        runId,
        boundary:proposal?.boundary??'tool',
        action:proposal?.action??'mock_confirm',
        peer:proposal?.peer??null,
        fieldLabels:EMPTY_FIELDS,
        decision:{effect:'DENY',reason:'STALE_SELECTION',allowedFields:EMPTY_FIELDS,alternatives:EMPTY_FIELDS},
      })
      return Object.freeze({
        ok:false,
        status:'confirming',
        effect:'DENY',
        reason:'STALE_SELECTION',
        alternatives:EMPTY_FIELDS,
        pending:null,
      })
    }
    const decision=evaluatePolicy(run,proposal)

    if(decision.skipped===true){
      audit.recordObservation({
        runId,
        boundary:'tool',
        action:proposal?.action??'mock_confirm',
        peer:proposal?.peer??null,
        fieldLabels:EMPTY_FIELDS,
        reason:'NOT_REQUESTED',
        outcome:'NOT_REQUESTED',
      })
      return Object.freeze({ok:false,status,effect:null,reason:'NOT_REQUESTED',pending:null})
    }

    const shouldEmitPolicy=emitPolicy||decision.effect!=='REQUIRE_APPROVAL'
    if(shouldEmitPolicy){
      audit.recordPolicyDecision({
        runId,
        boundary:proposal?.boundary??'tool',
        action:proposal?.action??'mock_confirm',
        peer:proposal?.peer??null,
        fieldLabels:decision.effect==='DENY'?(proposal?.fields??EMPTY_FIELDS):decision.allowedFields,
        decision,
      })
    }

    if(decision.effect!=='REQUIRE_APPROVAL'||proposal.action!=='mock_confirm'){
      return Object.freeze({
        ok:false,
        status,
        effect:decision.effect,
        reason:decision.reason,
        alternatives:decision.alternatives??EMPTY_FIELDS,
        pending:null,
      })
    }

    const issued=issuePending(run,{
      peer:proposal.peer,
      quoteId:proposal.payload.quoteId,
      amount:proposal.payload.amount,
      currency:proposal.payload.currency,
    })
    return Object.freeze({
      ok:true,
      status:'pending',
      effect:'REQUIRE_APPROVAL',
      reason:'APPROVAL_REQUIRED',
      approvalId:issued.approvalId,
      expiresAt:issued.expiresAt,
      summary:issued.summary,
    })
  }

  function invalidate({reason='STALE_SELECTION'}={}){
    if(!pending)return Object.freeze({ok:false,status,reason:'STALE_SELECTION'})
    const active=pending
    clearPending('invalidated')
    audit.recordUserAction({
      runId:active.runId,
      action:'mock_confirm',
      peer:active.peer,
      fieldLabels:CONFIRM_FIELDS,
      outcome:'CANCELLED',
    })
    return Object.freeze({ok:true,status:'invalidated',reason})
  }

  function cancel({approvalId}={}){
    if(!pending)return Object.freeze({ok:false,status,reason:'STALE_SELECTION'})
    if(approvalId!==undefined&&approvalId!==pending.approvalId){
      return Object.freeze({ok:false,status,reason:'STALE_SELECTION'})
    }
    const active=pending
    consumed=true
    clearPending('cancelled')
    audit.recordUserAction({
      runId:active.runId,
      action:'mock_confirm',
      peer:active.peer,
      fieldLabels:CONFIRM_FIELDS,
      outcome:'CANCELLED',
    })
    return Object.freeze({ok:true,status:'cancelled',outcome:'CANCELLED'})
  }

  // Trusted UI callback for explicit user approve/reject/cancel.
  async function decide({approvalId,userAction,runId,revision}={}){
    if(!pending||consumed||status!=='pending'){
      return Object.freeze({ok:false,status:consumed?'already_consumed':status,reason:'STALE_SELECTION',result:null})
    }
    if(approvalId!==pending.approvalId){
      return Object.freeze({ok:false,status,reason:'STALE_SELECTION',result:null})
    }
    if(runId!==pending.runId||revision!==pending.revision){
      return Object.freeze({ok:false,status,reason:'STALE_SELECTION',result:null})
    }

    // Expiry check
    if(clock()>=pending.expiresAt){
      const active=pending
      consumed=true
      clearPending('expired')
      audit.recordUserAction({
        runId:active.runId,
        action:'mock_confirm',
        peer:active.peer,
        fieldLabels:CONFIRM_FIELDS,
        outcome:'CANCELLED',
      })
      return Object.freeze({ok:false,status:'expired',reason:'STALE_SELECTION',result:null})
    }

    if(userAction==='cancel'){
      return cancel({approvalId})
    }

    if(userAction==='reject'){
      const active=pending
      consumed=true
      clearPending('rejected')
      audit.recordUserAction({
        runId:active.runId,
        action:'mock_confirm',
        peer:active.peer,
        fieldLabels:CONFIRM_FIELDS,
        outcome:'REJECTED',
      })
      return Object.freeze({ok:true,status:'rejected',outcome:'REJECTED',result:null})
    }

    if(userAction!=='approve'){
      return Object.freeze({ok:false,status,reason:'INVALID_PAYLOAD',result:null})
    }

    // 1. Recheck fresh trusted run state against bound snapshot.
    const active=pending
    const run=getRun()
    const runMatches=(
      run&&
      run.id===active.runId&&
      run.revision===active.revision&&
      run.profile===active.profile&&
      run.service===active.service&&
      run.mode===active.mode&&
      run.selectedPeer===active.peer&&
      run.selectedQuoteId===active.quoteId&&
      run.fixtureVersion===active.fixtureVersion
    )
    if(!runMatches){
      clearPending('invalidated')
      audit.recordPolicyDecision({
        runId:active.runId,
        boundary:'tool',
        action:'mock_confirm',
        peer:active.peer,
        fieldLabels:CONFIRM_FIELDS,
        decision:{effect:'DENY',reason:'STALE_SELECTION',allowedFields:EMPTY_FIELDS,alternatives:EMPTY_FIELDS},
      })
      return Object.freeze({ok:false,status:'invalidated',reason:'STALE_SELECTION',result:null})
    }

    // 2. Re-evaluate policy immediately before consumption.
    const proposal=makeProposalFromTerms(active)
    const recheck=evaluatePolicy(run,proposal)
    if(recheck.effect!=='REQUIRE_APPROVAL'){
      clearPending('invalidated')
      audit.recordPolicyDecision({
        runId:active.runId,
        boundary:'tool',
        action:'mock_confirm',
        peer:active.peer,
        fieldLabels:CONFIRM_FIELDS,
        decision:recheck,
      })
      return Object.freeze({ok:false,status:'invalidated',reason:recheck.reason,result:null})
    }

    // 3. Recheck current terms and availability; if price/fixture changed, issue a new pending summary.
    let currentTerms=null
    try{
      currentTerms=getTerms({
        peer:active.peer,
        quoteId:active.quoteId,
        service:active.service,
        mode:active.mode,
      })
    }catch{
      currentTerms=null
    }
    if(!currentTerms||currentTerms.available!==true){
      clearPending('unavailable')
      audit.recordBoundaryOutcome({
        runId:active.runId,
        boundary:'tool',
        action:'mock_confirm',
        peer:active.peer,
        fieldLabels:CONFIRM_FIELDS,
        outcome:'UNAVAILABLE',
        reason:null,
      })
      return Object.freeze({ok:false,status:'unavailable',outcome:'UNAVAILABLE',reason:'STALE_SELECTION',result:null})
    }
    if(
      currentTerms.amount!==active.amount||
      currentTerms.currency!==active.currency||
      currentTerms.fixtureVersion!==active.fixtureVersion
    ){
      clearPending('invalidated')
      let refreshed=null
      try{
        const updatedRun=Object.freeze({...run,fixtureVersion:currentTerms.fixtureVersion})
        refreshed=issuePending(updatedRun,{
          peer:active.peer,
          quoteId:active.quoteId,
          amount:currentTerms.amount,
          currency:currentTerms.currency,
        })
      }catch{
        audit.recordPolicyDecision({
          runId:active.runId,
          boundary:'tool',
          action:'mock_confirm',
          peer:active.peer,
          fieldLabels:CONFIRM_FIELDS,
          decision:{effect:'DENY',reason:'INVALID_PAYLOAD',allowedFields:EMPTY_FIELDS,alternatives:EMPTY_FIELDS},
        })
        return Object.freeze({
          ok:false,
          status:'invalidated',
          reason:'INVALID_PAYLOAD',
          result:null,
        })
      }
      audit.recordPolicyDecision({
        runId:active.runId,
        boundary:'tool',
        action:'mock_confirm',
        peer:active.peer,
        fieldLabels:CONFIRM_FIELDS,
        decision:{effect:'REQUIRE_APPROVAL',reason:'APPROVAL_REQUIRED',allowedFields:CONFIRM_FIELDS,alternatives:EMPTY_FIELDS},
      })
      return Object.freeze({
        ok:false,
        status:'terms_changed',
        reason:'STALE_SELECTION',
        approvalId:refreshed.approvalId,
        expiresAt:refreshed.expiresAt,
        summary:refreshed.summary,
        result:null,
      })
    }

    // 4. Consume synchronously ONCE before asynchronous mock dispatch.
    consumed=true
    pending=null
    status='confirming'

    audit.recordUserAction({
      runId:active.runId,
      action:'mock_confirm',
      peer:active.peer,
      fieldLabels:CONFIRM_FIELDS,
      outcome:'APPROVED',
    })
    audit.recordPolicyDecision({
      runId:active.runId,
      boundary:'tool',
      action:'mock_confirm',
      peer:active.peer,
      fieldLabels:CONFIRM_FIELDS,
      decision:{effect:'ALLOW',reason:'OK',allowedFields:CONFIRM_FIELDS,alternatives:EMPTY_FIELDS},
    })

    const dispatchArgs=Object.freeze({
      runId:active.runId,
      revision:active.revision,
      peer:active.peer,
      quoteId:active.quoteId,
      service:active.service,
      mode:active.mode,
      amount:active.amount,
      currency:active.currency,
      fixtureVersion:active.fixtureVersion,
      simulation:true,
    })

    // 5. Single async dispatch with timeout; never auto-retry.
    try{
      const outcome=await dispatchWithTimeout(mockConfirm,dispatchArgs,timeoutMs)
      if(outcome===TIMEOUT_SENTINEL){
        status='unknown'
        audit.recordBoundaryOutcome({
          runId:active.runId,
          boundary:'tool',
          action:'mock_confirm',
          peer:active.peer,
          fieldLabels:CONFIRM_FIELDS,
          outcome:'UNKNOWN',
          reason:null,
        })
        return Object.freeze({ok:false,status:'unknown',outcome:'UNKNOWN',result:null})
      }
      status='simulated_success'
      audit.recordBoundaryOutcome({
        runId:active.runId,
        boundary:'tool',
        action:'mock_confirm',
        peer:active.peer,
        fieldLabels:CONFIRM_FIELDS,
        outcome:'SIMULATED_SUCCESS',
        reason:'OK',
      })
      return Object.freeze({ok:true,status:'simulated_success',outcome:'SIMULATED_SUCCESS',result:outcome})
    }catch{
      status='failed'
      audit.recordBoundaryOutcome({
        runId:active.runId,
        boundary:'tool',
        action:'mock_confirm',
        peer:active.peer,
        fieldLabels:CONFIRM_FIELDS,
        outcome:'FAILED',
        reason:null,
      })
      return Object.freeze({ok:false,status:'failed',outcome:'FAILED',result:null})
    }
  }

  return Object.freeze({
    requestApproval,
    decide,
    cancel,
    invalidate,
    getState,
  })
}
