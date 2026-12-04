import { describe, expect, it } from 'vitest'

import { PAYLOAD_CHARACTER_CAP, renderTemplate, sampleEvent, templateFields } from './template.js'

const webhook = {
  kind: 'webhook' as const,
  eventType: 'pull_request',
  action: 'opened',
  repo: 'Tctcl/cake-harness',
  sender: 'someone',
  ref: 'feat/x',
  title: 'Add the thing',
  url: 'https://example.test/pr/1',
  payload: '{"action":"opened"}',
}

describe('renderTemplate', () => {
  it('fills the fields the event carries', () => {
    expect(renderTemplate('{{eventType}} {{action}} on {{repo}}: {{title}} {{url}}', webhook)).toBe(
      'pull_request opened on Tctcl/cake-harness: Add the thing https://example.test/pr/1',
    )
  })

  it('leaves an unknown field empty rather than printing the braces at an agent', () => {
    expect(renderTemplate('title: {{nope}}!', webhook)).toBe('title: !')
  })

  it('answers the template untouched when it asks for nothing', () => {
    expect(renderTemplate('look at the repo', webhook)).toBe('look at the repo')
  })

  it('caps a payload so a huge delivery cannot become a huge message', () => {
    const rendered = renderTemplate('{{payload}}', { ...webhook, payload: 'x'.repeat(PAYLOAD_CHARACTER_CAP * 2) })
    expect(rendered.length).toBeLessThanOrEqual(PAYLOAD_CHARACTER_CAP)
  })

  it('keeps a schedule sample honest: the fields it lists are the ones it fills', () => {
    const sample = sampleEvent('schedule')
    for (const field of templateFields('schedule')) {
      expect(renderTemplate(`{{${field}}}`, sample)).not.toBe('')
    }
  })

  it('keeps a poll sample honest as well', () => {
    const sample = sampleEvent('poll')
    for (const field of templateFields('poll')) {
      expect(renderTemplate(`{{${field}}}`, sample)).not.toBe('')
    }
  })
})
