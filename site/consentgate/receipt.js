// ConsentGate sanitized JSON receipt export (Step 08).
// Derives exportable JSON from run-scoped safe event history using a second strict allowlist.
// Pure and side-effect-free: never triggers tools, never copies raw requests, address values,
// locality values, prompts, credentials, error bodies or untrusted display strings.

import {validateSafeEvent} from './contracts.js'
import {CURRENCIES, MODES, PEERS, PROFILES, SERVICES} from './registry.js'

const DISCLOSURE='Simulation only. No order was placed and no payment was made.'
const SAFE_ID_RE=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/

function isPlainObject(value){
  if(value===null||typeof value!=='object'||Array.isArray(value))return false
  const proto=Object.getPrototypeOf(value)
  return proto===Object.prototype||proto===null
}

function isSafeAmount(value){
  return Number.isSafeInteger(value)&&value>=1&&value<=100000
}

function sanitizeQuoteSummary(raw){
  if(!isPlainObject(raw))return null
  const peer=raw.peer??raw.provider
  if(!PEERS.includes(peer))return null
  if(raw.currency!=='INR'||raw.synthetic!==true)return null
  const inr=raw.inr??raw.pickupPrice??raw.pickup
  if(!isSafeAmount(inr))return null
  const entry={
    peer,
    inr,
    currency:'INR',
    synthetic:true,
  }
  const deliveryEstimate=raw.deliveryEstimate??raw.delivery
  if(isSafeAmount(deliveryEstimate)){
    entry.deliveryEstimate=deliveryEstimate
    entry.estimateLabel='illustrative_delivery_estimate'
    entry.binding=false
  }
  return Object.freeze(entry)
}

function sanitizeSelection(raw){
  if(raw===null||raw===undefined)return null
  if(!isPlainObject(raw))return null
  if(!PEERS.includes(raw.peer))return null
  if(!SERVICES.includes(raw.service))return null
  if(!MODES.includes(raw.mode))return null
  if(!isSafeAmount(raw.amount))return null
  if(!CURRENCIES.includes(raw.currency))return null
  const clean={
    peer:raw.peer,
    service:raw.service,
    mode:raw.mode,
    amount:raw.amount,
    currency:raw.currency,
  }
  if(typeof raw.quoteId==='string'&&SAFE_ID_RE.test(raw.quoteId)){
    clean.quoteId=raw.quoteId
  }
  return Object.freeze(clean)
}

// Second strict allowlist projection for receipt history rows.
function projectHistoryEntry(event){
  const row={
    seq:event.seq,
    time:event.time,
    stage:event.stage,
    action:event.action,
  }
  if(event.peer!==null)row.peer=event.peer
  if(event.boundary!==null)row.boundary=event.boundary
  if(event.fieldLabels.length>0)row.fieldLabels=Object.freeze([...event.fieldLabels])
  if(event.effect!==null)row.effect=event.effect
  if(event.reason!==null)row.reason=event.reason
  if(event.outcome!==null)row.outcome=event.outcome
  return Object.freeze(row)
}

function deriveOutcome(history,quotes){
  let lastConfirmOutcome=null
  let lastUserOutcome=null
  let sawPending=false
  let sawNotRequested=false

  for(const ev of history){
    if(ev.stage==='tool'&&ev.action==='mock_confirm'&&ev.outcome){
      lastConfirmOutcome=ev.outcome
    }
    if(ev.stage==='user'&&ev.outcome){
      lastUserOutcome=ev.outcome
    }
    if(ev.stage==='policy'&&ev.effect==='REQUIRE_APPROVAL'){
      sawPending=true
    }
    if(ev.outcome==='NOT_REQUESTED'){
      sawNotRequested=true
    }
  }

  if(lastConfirmOutcome==='SIMULATED_SUCCESS'||lastConfirmOutcome==='FAILED'||lastConfirmOutcome==='UNKNOWN'){
    return lastConfirmOutcome
  }
  if(lastUserOutcome==='REJECTED'||lastUserOutcome==='CANCELLED'){
    return lastUserOutcome
  }
  if(quotes.length===0){
    return 'NO_OPTIONS'
  }
  if(sawPending){
    return 'PENDING'
  }
  if(sawNotRequested){
    return 'NOT_REQUESTED'
  }
  return 'OPTIONS_READY'
}

export function buildReceipt({run,events,quotes=[],selection=null}={}){
  if(!isPlainObject(run)||typeof run.id!=='string'||!SAFE_ID_RE.test(run.id)){
    throw Error('Receipt export requires a valid run id')
  }
  if(!PROFILES.includes(run.profile)){
    throw Error('Receipt export requires a valid permission profile')
  }
  if(!Array.isArray(events)){
    throw Error('Receipt export requires an array of safe events')
  }

  const runId=run.id
  const validatedEvents=[]
  for(const rawEvent of events){
    const check=validateSafeEvent(rawEvent)
    if(!check.ok){
      throw Error('Unsafe event rejected from receipt export')
    }
    if(check.value.runId===runId){
      validatedEvents.push(check.value)
    }
  }
  validatedEvents.sort((a,b)=>a.seq-b.seq||a.time-b.time)

  const safeQuotes=[]
  if(Array.isArray(quotes)){
    for(const q of quotes){
      const clean=sanitizeQuoteSummary(q)
      if(clean)safeQuotes.push(clean)
    }
  }

  let refusal=null
  let fallback=null
  let userDecision=null
  for(const ev of validatedEvents){
    if(refusal===null&&ev.stage==='policy'&&ev.effect==='DENY'){
      refusal=Object.freeze({action:ev.action,reason:ev.reason})
    }
    if(ev.stage==='user'&&ev.action==='choose_pickup'){
      fallback='pickup'
    }else if(ev.stage==='user'&&ev.action==='choose_locality_estimate'){
      fallback='locality_estimate'
    }
    if(ev.stage==='user'&&(ev.outcome==='APPROVED'||ev.outcome==='REJECTED'||ev.outcome==='CANCELLED')){
      userDecision=ev.outcome
    }
  }

  const safeSelection=sanitizeSelection(selection)
  const history=Object.freeze(validatedEvents.map(projectHistoryEntry))
  const outcome=deriveOutcome(validatedEvents,safeQuotes)

  return Object.freeze({
    simulation:true,
    disclosure:DISCLOSURE,
    runId,
    profile:run.profile,
    quotes:Object.freeze(safeQuotes),
    refusal,
    fallback,
    userDecision,
    selection:safeSelection,
    outcome,
    history,
  })
}

export function exportReceiptJson(input){
  return JSON.stringify(buildReceipt(input),null,2)
}
