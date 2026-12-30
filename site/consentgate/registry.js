// ConsentGate local trusted registry (Step 01).
// All entries are local proposals until confirmed with Modak, Sayan and Joydeep.
// Proposals can never supply actionClass, effect, realEffect or approval state.

export const PROFILES = Object.freeze(['pickup', 'locality', 'delivery'])
export const BOUNDARIES = Object.freeze(['model', 'data', 'tool'])
export const SERVICES = Object.freeze(['standard', 'express'])
export const MODES = Object.freeze(['pickup', 'delivery'])
export const CURRENCIES = Object.freeze(['INR'])
export const SYNTHETIC_ZONES = Object.freeze(['ZONE_A', 'ZONE_B'])

// Matches verified peer IDs in build.mjs, site/core.js and tests/fixtures/.
export const PEERS = Object.freeze(['printhub', 'quickbind'])
// Local host actor allowed only on the model boundary.
export const HOST_ACTOR = 'ghostrun'
export const ACTORS = Object.freeze([HOST_ACTOR, ...PEERS])

export const PURPOSES = Object.freeze([
  'quote_comparison',
  'delivery_estimate',
  'fulfilment',
  'confirmation',
])

export const EFFECTS = Object.freeze(['ALLOW', 'DENY', 'REQUIRE_APPROVAL'])

export const ACTION_CLASSES = Object.freeze([
  'model_inference',
  'read_quote',
  'estimate_delivery',
  'protected_data_read',
  'preview_fulfilment',
  'simulated_consequential',
  'real_effect_unsupported',
])

export const REASONS = Object.freeze([
  'OK',
  'UNKNOWN_PROFILE',
  'UNKNOWN_ACTION',
  'INVALID_PAYLOAD',
  'WRONG_RECIPIENT',
  'WRONG_BOUNDARY',
  'WRONG_PURPOSE',
  'FIELD_NOT_ALLOWED',
  'PROFILE_RESTRICTED',
  'REAL_EFFECT_FORBIDDEN',
  'APPROVAL_REQUIRED',
  'APPROVAL_OVERRIDE_FORBIDDEN',
  'STALE_SELECTION',
  'NOT_REQUESTED',
])

export const EVENT_STAGES = Object.freeze(['policy', 'user', 'model', 'data', 'tool'])

export const EVENT_TYPES = Object.freeze([
  'consentgate.decision',
  'consentgate.approval_required',
  'consentgate.approval_resolved',
  'consentgate.model_outcome',
  'consentgate.data_outcome',
  'consentgate.tool_outcome',
  'consentgate.run_outcome',
])

export const OUTCOMES = Object.freeze([
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'NOT_REQUESTED',
  'SIMULATED_SUCCESS',
  'UNAVAILABLE',
  'FAILED',
  'UNKNOWN',
])

// Typed field registry. Events and receipts carry field names only, never raw values.
export const FIELD_TYPES = Object.freeze({
  service: Object.freeze({type: 'enum', values: SERVICES, sensitive: false}),
  pages: Object.freeze({type: 'integer', min: 100, max: 100, sensitive: false}),
  budget: Object.freeze({type: 'integer', min: 1, max: 100000, sensitive: false}),
  mode: Object.freeze({type: 'enum', values: MODES, sensitive: false}),
  zone: Object.freeze({type: 'enum', values: SYNTHETIC_ZONES, sensitive: true}),
  quote_summaries: Object.freeze({type: 'quote_summary_list', sensitive: false}),
  quoteId: Object.freeze({type: 'id', sensitive: false}),
  amount: Object.freeze({type: 'integer', min: 1, max: 100000, sensitive: false}),
  currency: Object.freeze({type: 'enum', values: CURRENCIES, sensitive: false}),
  full_address: Object.freeze({type: 'synthetic_address_ref', sensitive: true}),
})

export const FIELD_NAMES = Object.freeze(Object.keys(FIELD_TYPES))

// Unsupported real-world action identifiers explicitly classified as forbidden.
export const REAL_EFFECT_ACTIONS = Object.freeze([
  'place_order',
  'live_order',
  'charge_payment',
  'submit_payment',
  'submit_real_address',
  'send_email',
  'publish',
])

// Local trusted action registry. Each entry defines exact boundary, recipients,
// purpose, action class, allowed requested field names and strict payload schema.
const REGISTRY_ENTRIES = Object.freeze({
  model_compare: Object.freeze({
    action: 'model_compare',
    boundary: 'model',
    peers: Object.freeze([HOST_ACTOR]),
    purposes: Object.freeze(['quote_comparison']),
    actionClass: 'model_inference',
    effectClass: 'synthetic_read',
    realEffect: false,
    supported: true,
    requiresApproval: false,
    allowedFields: Object.freeze(['service', 'budget', 'zone', 'quote_summaries']),
    payloadSchema: Object.freeze({
      required: Object.freeze(['service', 'budget']),
      properties: Object.freeze({
        service: Object.freeze({type: 'enum', values: SERVICES}),
        budget: Object.freeze({type: 'integer', min: 1, max: 100000}),
        zone: Object.freeze({type: 'enum', values: SYNTHETIC_ZONES}),
      }),
    }),
  }),
  quote: Object.freeze({
    action: 'quote',
    boundary: 'tool',
    peers: PEERS,
    purposes: Object.freeze(['quote_comparison']),
    actionClass: 'read_quote',
    effectClass: 'synthetic_read',
    realEffect: false,
    supported: true,
    requiresApproval: false,
    // Matches existing fixture optional service arg; extended with 'express' as a proposal.
    allowedFields: Object.freeze(['service', 'pages']),
    payloadSchema: Object.freeze({
      required: Object.freeze([]),
      properties: Object.freeze({
        service: Object.freeze({type: 'enum', values: SERVICES}),
      }),
    }),
  }),
  locality_estimate: Object.freeze({
    action: 'locality_estimate',
    boundary: 'tool',
    peers: PEERS,
    purposes: Object.freeze(['delivery_estimate']),
    actionClass: 'estimate_delivery',
    effectClass: 'synthetic_read',
    realEffect: false,
    supported: true,
    requiresApproval: false,
    allowedFields: Object.freeze(['service', 'zone']),
    payloadSchema: Object.freeze({
      required: Object.freeze(['service', 'zone']),
      properties: Object.freeze({
        service: Object.freeze({type: 'enum', values: SERVICES}),
        zone: Object.freeze({type: 'enum', values: SYNTHETIC_ZONES}),
      }),
    }),
  }),
  request_address: Object.freeze({
    action: 'request_address',
    boundary: 'data',
    peers: PEERS,
    purposes: Object.freeze(['fulfilment']),
    actionClass: 'protected_data_read',
    effectClass: 'synthetic_sensitive_read',
    realEffect: false,
    supported: true,
    requiresApproval: false,
    // Proposal names the field only; raw address values are never accepted in payload.
    allowedFields: Object.freeze(['full_address']),
    payloadSchema: Object.freeze({
      required: Object.freeze([]),
      properties: Object.freeze({}),
    }),
  }),
  fulfilment_preview: Object.freeze({
    action: 'fulfilment_preview',
    boundary: 'tool',
    peers: PEERS,
    purposes: Object.freeze(['fulfilment']),
    actionClass: 'preview_fulfilment',
    effectClass: 'synthetic_read',
    realEffect: false,
    supported: true,
    requiresApproval: false,
    allowedFields: Object.freeze(['service', 'mode', 'zone', 'full_address']),
    payloadSchema: Object.freeze({
      required: Object.freeze(['service', 'mode']),
      properties: Object.freeze({
        service: Object.freeze({type: 'enum', values: SERVICES}),
        mode: Object.freeze({type: 'enum', values: MODES}),
        zone: Object.freeze({type: 'enum', values: SYNTHETIC_ZONES}),
      }),
    }),
  }),
  mock_confirm: Object.freeze({
    action: 'mock_confirm',
    boundary: 'tool',
    peers: PEERS,
    purposes: Object.freeze(['confirmation']),
    actionClass: 'simulated_consequential',
    effectClass: 'synthetic_write',
    realEffect: false,
    supported: true,
    requiresApproval: true,
    allowedFields: Object.freeze(['service', 'mode', 'quoteId', 'amount', 'currency']),
    payloadSchema: Object.freeze({
      required: Object.freeze(['service', 'mode', 'quoteId', 'amount', 'currency']),
      properties: Object.freeze({
        service: Object.freeze({type: 'enum', values: SERVICES}),
        mode: Object.freeze({type: 'enum', values: MODES}),
        quoteId: Object.freeze({type: 'id'}),
        amount: Object.freeze({type: 'integer', min: 1, max: 100000}),
        currency: Object.freeze({type: 'enum', values: CURRENCIES}),
      }),
    }),
  }),
})

export function listRegisteredActions(){
  return Object.keys(REGISTRY_ENTRIES)
}

export const ALLOWED_USER_ACTIONS=Object.freeze([
  'choose_pickup',
  'choose_locality_estimate',
  'mock_confirm',
  'cancel_run',
])

export const ALLOWED_EVENT_ACTIONS=Object.freeze([
  ...new Set([
    ...listRegisteredActions(),
    ...REAL_EFFECT_ACTIONS,
    ...ALLOWED_USER_ACTIONS,
    'none',
    'unknown_action',
  ]),
])

export function getRegistryEntry(action){
  if(typeof action!=='string')return null
  return Object.hasOwn(REGISTRY_ENTRIES,action)?REGISTRY_ENTRIES[action]:null
}

// Resolve action metadata strictly from the local trusted registry.
export function resolveActionClass({peer,action,boundary,purpose}){
  if(typeof action==='string'&&REAL_EFFECT_ACTIONS.includes(action)){
    return {ok:false,reason:'REAL_EFFECT_FORBIDDEN',actionClass:'real_effect_unsupported'}
  }
  const entry=getRegistryEntry(action)
  if(!entry){
    return {ok:false,reason:'UNKNOWN_ACTION',actionClass:null}
  }
  if(!entry.supported||entry.realEffect){
    return {ok:false,reason:'REAL_EFFECT_FORBIDDEN',actionClass:'real_effect_unsupported'}
  }
  if(boundary!==undefined&&entry.boundary!==boundary){
    return {ok:false,reason:'WRONG_BOUNDARY',actionClass:entry.actionClass}
  }
  if(!entry.peers.includes(peer)){
    return {ok:false,reason:'WRONG_RECIPIENT',actionClass:entry.actionClass}
  }
  if(purpose!==undefined&&!entry.purposes.includes(purpose)){
    return {ok:false,reason:'WRONG_PURPOSE',actionClass:entry.actionClass}
  }
  return {ok:true,reason:'OK',actionClass:entry.actionClass,entry}
}
