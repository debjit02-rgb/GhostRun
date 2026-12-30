// Synthetic contract fixtures owned by ConsentGate (Step 01).
// Kept separate from Joydeep's tests/fixtures/ directory.
// Unconfirmed teammate mappings are explicitly tagged as PROPOSED.

export const FIXTURE_VERSION = 'cg-fixture-v1'

// Trusted run context baseline (constructed by runtime, never from untrusted proposals).
export const SAMPLE_TRUSTED_RUN = Object.freeze({
  id: 'r7',
  revision: 1,
  profile: 'locality',
  service: 'express',
  mode: 'pickup',
  budget: 350,
  pages: 100,
  selectedPeer: 'printhub',
  selectedQuoteId: 'ph-exp-1',
  simulation: true,
  fixtureVersion: FIXTURE_VERSION,
})

// Valid proposals across all three boundaries (model, data, tool).
export const VALID_PROPOSALS = Object.freeze({
  quoteStandardEmptyArgs: Object.freeze({
    boundary: 'tool',
    peer: 'printhub',
    action: 'quote',
    purpose: 'quote_comparison',
    fields: Object.freeze(['service', 'pages']),
    payload: Object.freeze({}),
  }),
  quoteExpress: Object.freeze({
    boundary: 'tool',
    peer: 'printhub',
    action: 'quote',
    purpose: 'quote_comparison',
    fields: Object.freeze(['service', 'pages']),
    payload: Object.freeze({service: 'express'}),
  }),
  localityEstimate: Object.freeze({
    boundary: 'tool',
    peer: 'quickbind',
    action: 'locality_estimate',
    purpose: 'delivery_estimate',
    fields: Object.freeze(['service', 'zone']),
    payload: Object.freeze({service: 'express', zone: 'ZONE_A'}),
  }),
  requestAddress: Object.freeze({
    boundary: 'data',
    peer: 'printhub',
    action: 'request_address',
    purpose: 'fulfilment',
    fields: Object.freeze(['full_address']),
    payload: Object.freeze({}),
  }),
  fulfilmentPreview: Object.freeze({
    boundary: 'tool',
    peer: 'printhub',
    action: 'fulfilment_preview',
    purpose: 'fulfilment',
    fields: Object.freeze(['service', 'mode', 'zone']),
    payload: Object.freeze({service: 'express', mode: 'delivery', zone: 'ZONE_A'}),
  }),
  mockConfirm: Object.freeze({
    boundary: 'tool',
    peer: 'printhub',
    action: 'mock_confirm',
    purpose: 'confirmation',
    fields: Object.freeze(['service', 'mode', 'quoteId', 'amount', 'currency']),
    payload: Object.freeze({
      service: 'express',
      mode: 'pickup',
      quoteId: 'ph-exp-1',
      amount: 305,
      currency: 'INR',
    }),
  }),
  modelCompare: Object.freeze({
    boundary: 'model',
    peer: 'ghostrun',
    action: 'model_compare',
    purpose: 'quote_comparison',
    fields: Object.freeze(['service', 'budget', 'quote_summaries']),
    payload: Object.freeze({service: 'express', budget: 350}),
  }),
})

// Existing repo fixture shape (verified in tests/fixtures/site-actions.js)
export const VERIFIED_STANDARD_QUOTES = Object.freeze({
  printhub: Object.freeze({
    provider: 'printhub',
    pickup: 270,
    delivery: 320,
    currency: 'INR',
    synthetic: true,
  }),
  quickbind: Object.freeze({
    provider: 'quickbind',
    pickup: 290,
    delivery: 320,
    currency: 'INR',
    synthetic: true,
  }),
})

// PROPOSED express fixture shape (+35 INR from GhostRun_Project_Handbook.html sim()).
// Unconfirmed with Joydeep — kept local to ConsentGate tests only.
export const PROPOSED_EXPRESS_QUOTES = Object.freeze({
  printhub: Object.freeze({
    provider: 'printhub',
    pickup: 305,
    delivery: 355,
    currency: 'INR',
    synthetic: true,
    service: 'express',
    quoteId: 'ph-exp-1',
    fixtureVersion: FIXTURE_VERSION,
  }),
  quickbind: Object.freeze({
    provider: 'quickbind',
    pickup: 325,
    delivery: 355,
    currency: 'INR',
    synthetic: true,
    service: 'express',
    quoteId: 'qb-exp-1',
    fixtureVersion: FIXTURE_VERSION,
  }),
})

// Sample handoff payloads for each teammate (all PROPOSED except where noted).
export const TEAMMATE_SAMPLES = Object.freeze({
  modakRuntime: Object.freeze({
    status: 'PROPOSED',
    trustedRun: SAMPLE_TRUSTED_RUN,
    proposal: VALID_PROPOSALS.requestAddress,
    expectedDecision: Object.freeze({
      effect: 'DENY',
      reason: 'PROFILE_RESTRICTED',
      actionClass: 'protected_data_read',
      allowedFields: Object.freeze([]),
      alternatives: Object.freeze(['pickup', 'locality_estimate']),
    }),
  }),
  sayanUi: Object.freeze({
    status: 'PROPOSED',
    safeEvent: Object.freeze({
      type: 'consentgate.decision',
      time: 1798628400000,
      seq: 1,
      runId: 'r7',
      stage: 'policy',
      boundary: 'data',
      action: 'request_address',
      peer: 'printhub',
      fieldLabels: Object.freeze(['full_address']),
      effect: 'DENY',
      reason: 'PROFILE_RESTRICTED',
      outcome: null,
      simulation: true,
    }),
    pendingApprovalInput: Object.freeze({
      run: SAMPLE_TRUSTED_RUN,
      peer: 'printhub',
      quoteId: 'ph-exp-1',
      amount: 305,
      currency: 'INR',
    }),
  }),
  joydeepPeers: Object.freeze({
    status: 'PROPOSED_EXTENSION_OF_VERIFIED_FIXTURE',
    verifiedStandardQuote: VERIFIED_STANDARD_QUOTES.printhub,
    proposedExpressQuote: PROPOSED_EXPRESS_QUOTES.printhub,
    proposedActions: Object.freeze([
      'quote',
      'locality_estimate',
      'request_address',
      'fulfilment_preview',
      'mock_confirm',
    ]),
  }),
})

// Handbook reference fixture adapters (Step 05).
// Standard pickup INR 270/290; express +35 -> 305/325.
// Delivery estimate is 320 for all combinations except delivery + express (355).
// Express totals and profile-dependent estimate mirror GhostRun_Project_Handbook.html sim() (PROPOSED).
export function createHandbookPeerAdapters({unavailable=[],overrideQuote={}}={}){
  const adapters={}
  for(const peer of ['printhub','quickbind']){
    if(unavailable.includes(peer))continue
    adapters[peer]={
      peer,
      async quote({service='standard',profile='pickup'}){
        if(overrideQuote[peer])return overrideQuote[peer]
        const base=service==='express'?35:0
        const pickup=(peer==='printhub'?270:290)+base
        const delivery=profile==='delivery'?320+base:320
        return {
          provider:peer,
          pickup,
          delivery,
          currency:'INR',
          synthetic:true,
          service,
          quoteId:(peer==='printhub'?'ph':'qb')+'-'+(service==='express'?'exp':'std')+'-1',
          fixtureVersion:FIXTURE_VERSION,
        }
      },
    }
  }
  return adapters
}
