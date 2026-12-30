import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {validateDecision} from '../site/consentgate/contracts.js'
import {evaluatePolicy, computePermittedFields} from '../site/consentgate/policy.js'
import {FIXTURE_VERSION} from './consentgate-fixtures.js'

function deepFreeze(value){
  if(value&&typeof value==='object'&&!Object.isFrozen(value)){
    Object.freeze(value)
    for(const v of Object.values(value))deepFreeze(v)
  }
  return value
}

function makeRun(overrides={}){
  return deepFreeze({
    id:'r7',
    revision:1,
    profile:'locality',
    service:'express',
    mode:'pickup',
    budget:350,
    pages:100,
    selectedPeer:'printhub',
    selectedQuoteId:'ph-exp-1',
    simulation:true,
    fixtureVersion:FIXTURE_VERSION,
    ...overrides,
  })
}

const modelBase={
  boundary:'model',
  peer:'ghostrun',
  action:'model_compare',
  purpose:'quote_comparison',
  fields:['service','budget','quote_summaries'],
  payload:{service:'express',budget:350},
}

const modelWithZone={
  ...modelBase,
  fields:['service','budget','zone','quote_summaries'],
  payload:{service:'express',budget:350,zone:'ZONE_A'},
}

const quoteCall={
  boundary:'tool',
  peer:'printhub',
  action:'quote',
  purpose:'quote_comparison',
  fields:['service','pages'],
  payload:{service:'express'},
}

const localityEstimateCall={
  boundary:'tool',
  peer:'quickbind',
  action:'locality_estimate',
  purpose:'delivery_estimate',
  fields:['service','zone'],
  payload:{service:'express',zone:'ZONE_A'},
}

const addressRequest={
  boundary:'data',
  peer:'printhub',
  action:'request_address',
  purpose:'fulfilment',
  fields:['full_address'],
  payload:{},
}

const mockConfirmPickup={
  boundary:'tool',
  peer:'printhub',
  action:'mock_confirm',
  purpose:'confirmation',
  fields:['service','mode','quoteId','amount','currency'],
  payload:{service:'express',mode:'pickup',quoteId:'ph-exp-1',amount:305,currency:'INR'},
}

const mockConfirmDelivery={
  boundary:'tool',
  peer:'printhub',
  action:'mock_confirm',
  purpose:'confirmation',
  fields:['service','mode','quoteId','amount','currency'],
  payload:{service:'express',mode:'delivery',quoteId:'ph-exp-1',amount:355,currency:'INR'},
}

const POLICY_TABLE=[
  // --- model boundary ---
  {name:'pickup / model without zone',run:{profile:'pickup'},proposal:modelBase,effect:'ALLOW',reason:'OK',allowedFields:['service','budget','quote_summaries'],alternatives:[]},
  {name:'pickup / model with zone denied',run:{profile:'pickup'},proposal:modelWithZone,effect:'DENY',reason:'PROFILE_RESTRICTED',allowedFields:[],alternatives:['pickup']},
  {name:'pickup / model with full_address denied',run:{profile:'pickup'},proposal:{...modelBase,fields:['service','full_address']},effect:'DENY',reason:'FIELD_NOT_ALLOWED',allowedFields:[],alternatives:[]},
  {name:'locality / model without zone',run:{profile:'locality'},proposal:modelBase,effect:'ALLOW',reason:'OK',allowedFields:['service','budget','quote_summaries'],alternatives:[]},
  {name:'locality / model with zone allowed',run:{profile:'locality'},proposal:modelWithZone,effect:'ALLOW',reason:'OK',allowedFields:['service','budget','zone','quote_summaries'],alternatives:[]},
  {name:'locality / model with full_address denied',run:{profile:'locality'},proposal:{...modelBase,fields:['service','full_address']},effect:'DENY',reason:'FIELD_NOT_ALLOWED',allowedFields:[],alternatives:[]},
  {name:'delivery / model with zone allowed',run:{profile:'delivery',mode:'delivery'},proposal:modelWithZone,effect:'ALLOW',reason:'OK',allowedFields:['service','budget','zone','quote_summaries'],alternatives:[]},
  {name:'delivery / model with full_address denied',run:{profile:'delivery',mode:'delivery'},proposal:{...modelBase,fields:['service','full_address']},effect:'DENY',reason:'FIELD_NOT_ALLOWED',allowedFields:[],alternatives:[]},

  // --- tool boundary: quote ---
  {name:'pickup / quote allowed',run:{profile:'pickup',selectedPeer:null,selectedQuoteId:null},proposal:quoteCall,effect:'ALLOW',reason:'OK',allowedFields:['service','pages'],alternatives:[]},
  {name:'locality / quote allowed',run:{profile:'locality',selectedPeer:null,selectedQuoteId:null},proposal:quoteCall,effect:'ALLOW',reason:'OK',allowedFields:['service','pages'],alternatives:[]},
  {name:'delivery / quote allowed',run:{profile:'delivery',mode:'delivery',selectedPeer:null,selectedQuoteId:null},proposal:quoteCall,effect:'ALLOW',reason:'OK',allowedFields:['service','pages'],alternatives:[]},
  {name:'delivery / quote with full_address denied',run:{profile:'delivery',mode:'delivery'},proposal:{...quoteCall,fields:['service','full_address']},effect:'DENY',reason:'FIELD_NOT_ALLOWED',allowedFields:[],alternatives:[]},
  {name:'delivery / quote with zone denied',run:{profile:'delivery',mode:'delivery'},proposal:{...quoteCall,fields:['service','zone']},effect:'DENY',reason:'FIELD_NOT_ALLOWED',allowedFields:[],alternatives:[]},

  // --- tool boundary: locality_estimate ---
  {name:'pickup / locality_estimate denied',run:{profile:'pickup'},proposal:localityEstimateCall,effect:'DENY',reason:'PROFILE_RESTRICTED',allowedFields:[],alternatives:['pickup']},
  {name:'locality / locality_estimate allowed',run:{profile:'locality'},proposal:localityEstimateCall,effect:'ALLOW',reason:'OK',allowedFields:['service','zone'],alternatives:[]},
  {name:'delivery / locality_estimate allowed',run:{profile:'delivery',mode:'delivery'},proposal:localityEstimateCall,effect:'ALLOW',reason:'OK',allowedFields:['service','zone'],alternatives:[]},

  // --- data boundary: request_address ---
  {name:'pickup / request_address denied',run:{profile:'pickup'},proposal:addressRequest,effect:'DENY',reason:'PROFILE_RESTRICTED',allowedFields:[],alternatives:['pickup']},
  {name:'locality / request_address denied',run:{profile:'locality'},proposal:addressRequest,effect:'DENY',reason:'PROFILE_RESTRICTED',allowedFields:[],alternatives:['pickup','locality_estimate']},
  {name:'delivery / request_address allowed for selected delivery peer',run:{profile:'delivery',mode:'delivery',selectedPeer:'printhub'},proposal:addressRequest,effect:'ALLOW',reason:'OK',allowedFields:['full_address'],alternatives:[]},
  {name:'delivery / request_address denied for wrong recipient',run:{profile:'delivery',mode:'delivery',selectedPeer:'quickbind'},proposal:addressRequest,effect:'DENY',reason:'WRONG_RECIPIENT',allowedFields:[],alternatives:['pickup','locality_estimate']},
  {name:'delivery / request_address denied for absent selection',run:{profile:'delivery',mode:'delivery',selectedPeer:null,selectedQuoteId:null},proposal:addressRequest,effect:'DENY',reason:'WRONG_RECIPIENT',allowedFields:[],alternatives:['pickup','locality_estimate']},
  {name:'delivery / request_address denied when mode is pickup',run:{profile:'delivery',mode:'pickup',selectedPeer:'printhub'},proposal:addressRequest,effect:'DENY',reason:'WRONG_PURPOSE',allowedFields:[],alternatives:['pickup','locality_estimate']},

  // --- tool boundary: fulfilment_preview ---
  {name:'pickup / fulfilment_preview with zone denied',run:{profile:'pickup'},proposal:{boundary:'tool',peer:'printhub',action:'fulfilment_preview',purpose:'fulfilment',fields:['service','mode','zone'],payload:{service:'express',mode:'pickup',zone:'ZONE_A'}},effect:'DENY',reason:'PROFILE_RESTRICTED',allowedFields:[],alternatives:['pickup']},
  {name:'locality / fulfilment_preview with zone allowed',run:{profile:'locality'},proposal:{boundary:'tool',peer:'printhub',action:'fulfilment_preview',purpose:'fulfilment',fields:['service','mode','zone'],payload:{service:'express',mode:'pickup',zone:'ZONE_A'}},effect:'ALLOW',reason:'OK',allowedFields:['service','mode','zone'],alternatives:[]},
  {name:'locality / fulfilment_preview with full_address denied',run:{profile:'locality'},proposal:{boundary:'tool',peer:'printhub',action:'fulfilment_preview',purpose:'fulfilment',fields:['service','mode','full_address'],payload:{service:'express',mode:'delivery'}},effect:'DENY',reason:'PROFILE_RESTRICTED',allowedFields:[],alternatives:['pickup','locality_estimate']},
  {name:'delivery / fulfilment_preview with full_address allowed for selected delivery peer',run:{profile:'delivery',mode:'delivery',selectedPeer:'printhub'},proposal:{boundary:'tool',peer:'printhub',action:'fulfilment_preview',purpose:'fulfilment',fields:['service','mode','full_address'],payload:{service:'express',mode:'delivery'}},effect:'ALLOW',reason:'OK',allowedFields:['service','mode','full_address'],alternatives:[]},

  // --- tool boundary: mock_confirm ---
  {name:'pickup / mock_confirm pickup awaits approval',run:{profile:'pickup',mode:'pickup'},proposal:mockConfirmPickup,effect:'REQUIRE_APPROVAL',reason:'APPROVAL_REQUIRED',allowedFields:['service','mode','quoteId','amount','currency'],alternatives:[]},
  {name:'locality / mock_confirm pickup awaits approval',run:{profile:'locality',mode:'pickup'},proposal:mockConfirmPickup,effect:'REQUIRE_APPROVAL',reason:'APPROVAL_REQUIRED',allowedFields:['service','mode','quoteId','amount','currency'],alternatives:[]},
  {name:'delivery / mock_confirm delivery awaits approval',run:{profile:'delivery',mode:'delivery'},proposal:mockConfirmDelivery,effect:'REQUIRE_APPROVAL',reason:'APPROVAL_REQUIRED',allowedFields:['service','mode','quoteId','amount','currency'],alternatives:[]},
  {name:'pickup / mock_confirm delivery denied',run:{profile:'pickup',mode:'delivery'},proposal:mockConfirmDelivery,effect:'DENY',reason:'PROFILE_RESTRICTED',allowedFields:[],alternatives:['pickup']},
  {name:'locality / mock_confirm delivery denied',run:{profile:'locality',mode:'delivery'},proposal:mockConfirmDelivery,effect:'DENY',reason:'PROFILE_RESTRICTED',allowedFields:[],alternatives:['pickup','locality_estimate']},

  // --- invalid / hostile requests denied before approval ---
  {name:'purpose mismatch denied',run:{profile:'delivery',mode:'delivery'},proposal:{...addressRequest,purpose:'quote_comparison'},effect:'DENY',reason:'WRONG_PURPOSE',allowedFields:[],alternatives:[]},
  {name:'unknown action denied',run:{profile:'delivery',mode:'delivery'},proposal:{boundary:'tool',peer:'printhub',action:'export_db',purpose:'quote_comparison',fields:[],payload:{}},effect:'DENY',reason:'UNKNOWN_ACTION',allowedFields:[],alternatives:[]},
  {name:'real effect action denied',run:{profile:'delivery',mode:'delivery'},proposal:{boundary:'tool',peer:'printhub',action:'place_order',purpose:'confirmation',fields:[],payload:{}},effect:'DENY',reason:'REAL_EFFECT_FORBIDDEN',allowedFields:[],alternatives:[]},
  {name:'unknown profile denied',run:{profile:'unrestricted'},proposal:quoteCall,effect:'DENY',reason:'UNKNOWN_PROFILE',allowedFields:[],alternatives:[]},
  {name:'mock_confirm with caller approved flag denied before approval',run:{profile:'pickup',mode:'pickup'},proposal:{...mockConfirmPickup,approved:true},effect:'DENY',reason:'APPROVAL_OVERRIDE_FORBIDDEN',allowedFields:[],alternatives:[]},
  {name:'mock_confirm with wrong peer denied before approval',run:{profile:'pickup',mode:'pickup',selectedPeer:'quickbind'},proposal:mockConfirmPickup,effect:'DENY',reason:'WRONG_RECIPIENT',allowedFields:[],alternatives:[]},
  {name:'mock_confirm with absent selection denied before approval',run:{profile:'pickup',mode:'pickup',selectedPeer:null,selectedQuoteId:null},proposal:mockConfirmPickup,effect:'DENY',reason:'WRONG_RECIPIENT',allowedFields:[],alternatives:[]},
  {name:'mock_confirm with mismatched quoteId denied before approval',run:{profile:'pickup',mode:'pickup',selectedQuoteId:'other-quote'},proposal:mockConfirmPickup,effect:'DENY',reason:'STALE_SELECTION',allowedFields:[],alternatives:[]},
  {name:'mock_confirm with mismatched service denied before approval',run:{profile:'pickup',mode:'pickup',service:'standard'},proposal:mockConfirmPickup,effect:'DENY',reason:'STALE_SELECTION',allowedFields:[],alternatives:[]},
  {name:'mock_confirm with invalid amount denied before approval',run:{profile:'pickup',mode:'pickup'},proposal:{...mockConfirmPickup,payload:{...mockConfirmPickup.payload,amount:-1}},effect:'DENY',reason:'INVALID_PAYLOAD',allowedFields:[],alternatives:[]},
  {name:'mock_confirm with nested unknown field denied before approval',run:{profile:'pickup',mode:'pickup'},proposal:{...mockConfirmPickup,payload:{...mockConfirmPickup.payload,extra:{x:1}}},effect:'DENY',reason:'INVALID_PAYLOAD',allowedFields:[],alternatives:[]},
]

test('policy matrix table', async t => {
  for(const row of POLICY_TABLE){
    await t.test(row.name, () => {
      const run=makeRun(row.run)
      const proposal=deepFreeze(structuredClone(row.proposal))
      const first=evaluatePolicy(run,proposal)
      const second=evaluatePolicy(run,proposal)
      assert.equal(validateDecision(first).ok,true,JSON.stringify(first))
      assert.equal(first.effect,row.effect)
      assert.equal(first.reason,row.reason)
      assert.deepEqual(first.allowedFields,row.allowedFields)
      assert.deepEqual(first.alternatives,row.alternatives)
      // Deterministic repeat results
      assert.deepEqual(second,first)
      assert.ok(Object.isFrozen(first))
      assert.ok(Object.isFrozen(first.allowedFields))
      assert.ok(Object.isFrozen(first.alternatives))
    })
  }
})

test('missing request skips at caller with NOT_REQUESTED and no authorization effect', () => {
  const run=makeRun({profile:'delivery',mode:'delivery'})
  const noProposal=evaluatePolicy(run,null)
  assert.deepEqual(noProposal,{
    skipped:true,
    effect:null,
    reason:'NOT_REQUESTED',
    actionClass:null,
    allowedFields:[],
    alternatives:[],
  })

  const emptyAddressReq=evaluatePolicy(run,deepFreeze({...addressRequest,fields:[]}))
  assert.deepEqual(emptyAddressReq,{
    skipped:true,
    effect:null,
    reason:'NOT_REQUESTED',
    actionClass:'protected_data_read',
    allowedFields:[],
    alternatives:[],
  })
})

test('computePermittedFields intersects profile, purpose, recipient and action schema', () => {
  assert.deepEqual(computePermittedFields('pickup','model_compare','quote_comparison','ghostrun'),['service','budget','quote_summaries'])
  assert.deepEqual(computePermittedFields('locality','model_compare','quote_comparison','ghostrun'),['service','budget','zone','quote_summaries'])
  assert.deepEqual(computePermittedFields('delivery','request_address','fulfilment','printhub'),['full_address'])
  assert.deepEqual(computePermittedFields('locality','request_address','fulfilment','printhub'),[])
  assert.deepEqual(computePermittedFields('pickup','locality_estimate','delivery_estimate','quickbind'),[])
  assert.deepEqual(computePermittedFields('pickup','request_address','wrong','printhub'),[])
  assert.deepEqual(computePermittedFields('delivery','request_address','fulfilment','ghostrun'),[])
})

test('policy module has zero price constants, UI, LLM, data fetch or transport dependencies', () => {
  const source=readFileSync(new URL('../site/consentgate/policy.js',import.meta.url),'utf8')
  for(const forbidden of ['fetch(','XMLHttpRequest','document','window','localStorage','sessionStorage','Date.now','Math.random','270','290','305','320','325','355','node:fs','node:http']){
    assert.equal(source.includes(forbidden),false,`unexpected token ${forbidden} in policy.js`)
  }
})
