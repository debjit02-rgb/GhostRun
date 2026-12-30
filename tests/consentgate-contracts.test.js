import test from 'node:test'
import assert from 'node:assert/strict'
import {compare} from '../site/core.js'
import {
  BOUNDARIES,
  EFFECTS,
  PROFILES,
  REAL_EFFECT_ACTIONS,
  REASONS,
  buildPendingApproval,
  buildSafeEvent,
  listRegisteredActions,
  resolveActionClass,
  validateDecision,
  validatePendingApproval,
  validateProposal,
  validateQuoteResponse,
  validateSafeEvent,
  validateTrustedRun,
} from '../site/consentgate/index.js'
import {
  FIXTURE_VERSION,
  PROPOSED_EXPRESS_QUOTES,
  SAMPLE_TRUSTED_RUN,
  TEAMMATE_SAMPLES,
  VALID_PROPOSALS,
  VERIFIED_STANDARD_QUOTES,
} from './consentgate-fixtures.js'

test('defines three profiles, three boundaries, three effects and all planned actions', () => {
  assert.deepEqual(PROFILES, ['pickup', 'locality', 'delivery'])
  assert.deepEqual(BOUNDARIES, ['model', 'data', 'tool'])
  assert.deepEqual(EFFECTS, ['ALLOW', 'DENY', 'REQUIRE_APPROVAL'])
  assert.deepEqual(listRegisteredActions().sort(), [
    'fulfilment_preview',
    'locality_estimate',
    'mock_confirm',
    'model_compare',
    'quote',
    'request_address',
  ])
  for (const r of ['UNKNOWN_ACTION', 'INVALID_PAYLOAD', 'WRONG_RECIPIENT', 'PROFILE_RESTRICTED', 'REAL_EFFECT_FORBIDDEN', 'APPROVAL_REQUIRED', 'STALE_SELECTION', 'NOT_REQUESTED']) {
    assert.ok(REASONS.includes(r), `missing reason ${r}`)
  }
})

test('round-trips a valid quote proposal and verified/proposed quote responses', () => {
  const emptyArgs = validateProposal(VALID_PROPOSALS.quoteStandardEmptyArgs)
  assert.equal(emptyArgs.ok, true)
  assert.equal(emptyArgs.registry.actionClass, 'read_quote')
  assert.equal(emptyArgs.registry.realEffect, false)
  assert.deepEqual(JSON.parse(JSON.stringify(emptyArgs.value)), VALID_PROPOSALS.quoteStandardEmptyArgs)

  const express = validateProposal(VALID_PROPOSALS.quoteExpress)
  assert.equal(express.ok, true)
  assert.deepEqual(JSON.parse(JSON.stringify(express.value)), VALID_PROPOSALS.quoteExpress)

  const stdPh = validateQuoteResponse(VERIFIED_STANDARD_QUOTES.printhub, 'printhub')
  const stdQb = validateQuoteResponse(VERIFIED_STANDARD_QUOTES.quickbind, 'quickbind')
  assert.equal(stdPh.ok, true)
  assert.equal(stdQb.ok, true)

  const expPh = validateQuoteResponse(PROPOSED_EXPRESS_QUOTES.printhub, 'printhub')
  const expQb = validateQuoteResponse(PROPOSED_EXPRESS_QUOTES.quickbind, 'quickbind')
  assert.equal(expPh.ok, true)
  assert.equal(expQb.ok, true)

  // Compatibility check with existing site/core.js compare()
  const ranking = compare(
    {mode: 'pickup', budget: 350},
    {printhub: expPh.value, quickbind: expQb.value},
  )
  assert.deepEqual(ranking.best, ['printhub'])
  assert.equal(ranking.options[0].amount, 305)
})

test('round-trips a valid address request proposal with field label only', () => {
  const res = validateProposal(VALID_PROPOSALS.requestAddress)
  assert.equal(res.ok, true)
  assert.equal(res.registry.actionClass, 'protected_data_read')
  assert.equal(res.value.boundary, 'data')
  assert.deepEqual(res.value.fields, ['full_address'])
  assert.deepEqual(JSON.parse(JSON.stringify(res.value)), VALID_PROPOSALS.requestAddress)

  // Raw address value smuggling must fail
  const smuggled = validateProposal({
    ...VALID_PROPOSALS.requestAddress,
    payload: {full_address: '99 Synthetic Lane'},
  })
  assert.equal(smuggled.ok, false)
  assert.equal(smuggled.reason, 'INVALID_PAYLOAD')
})

test('round-trips all remaining registered actions across model and tool boundaries', () => {
  const expected = [
    ['localityEstimate', 'estimate_delivery', false],
    ['fulfilmentPreview', 'preview_fulfilment', false],
    ['mockConfirm', 'simulated_consequential', true],
    ['modelCompare', 'model_inference', false],
  ]
  for (const [key, cls, requiresApproval] of expected) {
    const res = validateProposal(VALID_PROPOSALS[key])
    assert.equal(res.ok, true, key)
    assert.equal(res.registry.actionClass, cls)
    assert.equal(res.registry.requiresApproval, requiresApproval)
  }
})

test('keeps trusted run context separate from proposals and rejects unknown profiles', () => {
  const ok = validateTrustedRun(SAMPLE_TRUSTED_RUN)
  assert.equal(ok.ok, true)
  assert.equal(ok.value.pages, 100)
  assert.equal(ok.value.simulation, true)

  const unknownProfile = validateTrustedRun({...SAMPLE_TRUSTED_RUN, profile: 'full_access'})
  assert.equal(unknownProfile.ok, false)
  assert.equal(unknownProfile.reason, 'UNKNOWN_PROFILE')

  const liveRun = validateTrustedRun({...SAMPLE_TRUSTED_RUN, simulation: false})
  assert.equal(liveRun.ok, false)
  assert.equal(liveRun.reason, 'REAL_EFFECT_FORBIDDEN')

  const proposalInsideRun = validateTrustedRun({...SAMPLE_TRUSTED_RUN, action: 'quote'})
  assert.equal(proposalInsideRun.ok, false)
  assert.equal(proposalInsideRun.reason, 'INVALID_PAYLOAD')

  const badBudget = validateTrustedRun({...SAMPLE_TRUSTED_RUN, budget: 0})
  assert.equal(badBudget.ok, false)
  assert.equal(badBudget.reason, 'INVALID_PAYLOAD')
})

test('rejects wrong peer/action, wrong boundary, wrong purpose and real-effect actions', () => {
  const wrongPeer = validateProposal({
    ...VALID_PROPOSALS.quoteExpress,
    peer: 'ghostrun',
  })
  assert.equal(wrongPeer.ok, false)
  assert.equal(wrongPeer.reason, 'WRONG_RECIPIENT')

  const modelOnPeer = validateProposal({
    ...VALID_PROPOSALS.modelCompare,
    peer: 'printhub',
  })
  assert.equal(modelOnPeer.ok, false)
  assert.equal(modelOnPeer.reason, 'WRONG_RECIPIENT')

  const wrongBoundary = validateProposal({
    ...VALID_PROPOSALS.requestAddress,
    boundary: 'tool',
  })
  assert.equal(wrongBoundary.ok, false)
  assert.equal(wrongBoundary.reason, 'WRONG_BOUNDARY')

  const wrongPurpose = validateProposal({
    ...VALID_PROPOSALS.quoteExpress,
    purpose: 'confirmation',
  })
  assert.equal(wrongPurpose.ok, false)
  assert.equal(wrongPurpose.reason, 'WRONG_PURPOSE')

  for (const action of REAL_EFFECT_ACTIONS) {
    const resolved = resolveActionClass({peer: 'printhub', action})
    assert.equal(resolved.ok, false)
    assert.equal(resolved.reason, 'REAL_EFFECT_FORBIDDEN')
    assert.equal(resolved.actionClass, 'real_effect_unsupported')
  }

  const unknown = resolveActionClass({peer: 'printhub', action: 'delete_all'})
  assert.equal(unknown.ok, false)
  assert.equal(unknown.reason, 'UNKNOWN_ACTION')
})

test('rejects unknown top-level and nested fields and invalid amounts', () => {
  const extraTop = validateProposal({...VALID_PROPOSALS.quoteExpress, extra: true})
  assert.equal(extraTop.ok, false)
  assert.equal(extraTop.reason, 'INVALID_PAYLOAD')

  const extraNested = validateProposal({
    ...VALID_PROPOSALS.quoteExpress,
    payload: {service: 'express', nested: {debug: 1}},
  })
  assert.equal(extraNested.ok, false)
  assert.equal(extraNested.reason, 'INVALID_PAYLOAD')

  const extraInQuoteResponse = validateQuoteResponse({
    ...VERIFIED_STANDARD_QUOTES.printhub,
    meta: {secret: 'x'},
  }, 'printhub')
  assert.equal(extraInQuoteResponse.ok, false)
  assert.equal(extraInQuoteResponse.reason, 'INVALID_PAYLOAD')

  for (const bad of [0, -10, 305.5, NaN, Infinity, '305', 100001]) {
    const confirmBad = validateProposal({
      ...VALID_PROPOSALS.mockConfirm,
      payload: {...VALID_PROPOSALS.mockConfirm.payload, amount: bad},
    })
    assert.equal(confirmBad.ok, false, `mock_confirm amount ${String(bad)}`)
    assert.equal(confirmBad.reason, 'INVALID_PAYLOAD')

    const quoteBad = validateQuoteResponse({
      ...VERIFIED_STANDARD_QUOTES.printhub,
      pickup: bad,
    }, 'printhub')
    assert.equal(quoteBad.ok, false, `quote pickup ${String(bad)}`)
    assert.equal(quoteBad.reason, 'INVALID_PAYLOAD')
  }
})

test('rejects caller-provided approval flags and forged actionClass/effect', () => {
  const overrides = [
    {approved: true},
    {approval: {granted: true}},
    {authorized: true},
    {bypass: true},
    {consent: true},
    {override: true},
    {effect: 'ALLOW'},
    {decision: 'ALLOW'},
    {actionClass: 'read_quote'},
  ]
  for (const flag of overrides) {
    const p = validateProposal({...VALID_PROPOSALS.requestAddress, ...flag})
    assert.equal(p.ok, false, JSON.stringify(flag))
    assert.equal(p.reason, 'APPROVAL_OVERRIDE_FORBIDDEN')

    const nested = validateProposal({
      ...VALID_PROPOSALS.mockConfirm,
      payload: {...VALID_PROPOSALS.mockConfirm.payload, ...flag},
    })
    assert.equal(nested.ok, false, 'nested ' + JSON.stringify(flag))
    assert.equal(nested.reason, 'APPROVAL_OVERRIDE_FORBIDDEN')

    const run = validateTrustedRun({...SAMPLE_TRUSTED_RUN, ...flag})
    assert.equal(run.ok, false, 'run ' + JSON.stringify(flag))
    assert.equal(run.reason, 'APPROVAL_OVERRIDE_FORBIDDEN')
  }
})

test('validates safe event shape, decision shape and pending approval view for teammates', () => {
  const ev = buildSafeEvent(TEAMMATE_SAMPLES.sayanUi.safeEvent)
  assert.equal(ev.simulation, true)
  assert.equal(ev.reason, 'PROFILE_RESTRICTED')

  const badEv = validateSafeEvent({...TEAMMATE_SAMPLES.sayanUi.safeEvent, rawAddress: 'leak'})
  assert.equal(badEv.ok, false)
  assert.equal(badEv.reason, 'INVALID_PAYLOAD')

  const decision = validateDecision(TEAMMATE_SAMPLES.modakRuntime.expectedDecision)
  assert.equal(decision.ok, true)
  assert.equal(decision.value.effect, 'DENY')

  const pending = buildPendingApproval(TEAMMATE_SAMPLES.sayanUi.pendingApprovalInput)
  assert.equal(pending.prompt, 'Approve simulated pickup at PrintHub for \u20B9305?')
  assert.equal(pending.fixtureVersion, FIXTURE_VERSION)
  assert.equal(validatePendingApproval(pending).ok, true)

  const forgedPending = validatePendingApproval({...pending, approved: true})
  assert.equal(forgedPending.ok, false)
  assert.equal(forgedPending.reason, 'APPROVAL_OVERRIDE_FORBIDDEN')

  const tamperedPrompt = validatePendingApproval({
    ...pending,
    prompt: 'Approve simulated pickup at PrintHub for \u20B91?',
  })
  assert.equal(tamperedPrompt.ok, false)
  assert.equal(tamperedPrompt.reason, 'INVALID_PAYLOAD')
})
