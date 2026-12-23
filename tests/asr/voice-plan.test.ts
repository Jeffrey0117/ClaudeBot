import { describe, it, expect } from 'vitest'
import {
  planSherpa,
  voiceOffNotice,
  voiceUnavailableMessage,
  type SherpaLookup,
} from '../../src/asr/voice-plan.js'

const SIBLING = '/code/Sherpa_ASR/sherpa_server.py'

function lookup(over: Partial<SherpaLookup>): SherpaLookup {
  return {
    voice: 'auto',
    explicitPath: '',
    siblingPath: SIBLING,
    exists: () => false,
    ...over,
  }
}

describe('planSherpa', () => {
  it('a fresh install (nothing next to ClaudeBot, VOICE unset) installs nothing', () => {
    expect(planSherpa(lookup({}))).toEqual({ kind: 'missing' })
  })

  it('uses a Sherpa_ASR folder that is already there, without being asked', () => {
    const plan = planSherpa(lookup({ exists: (p) => p === SIBLING }))
    expect(plan).toEqual({ kind: 'use', serverPath: SIBLING })
  })

  it('SHERPA_SERVER_PATH wins over the folder next door', () => {
    const plan = planSherpa(lookup({ explicitPath: '/opt/asr/server.py', exists: () => true }))
    expect(plan).toEqual({ kind: 'use', serverPath: '/opt/asr/server.py' })
  })

  it('installs only with VOICE=true', () => {
    expect(planSherpa(lookup({ voice: 'true' }))).toEqual({ kind: 'install' })
  })

  it('VOICE=true still uses an existing install instead of cloning again', () => {
    const plan = planSherpa(lookup({ voice: 'true', exists: (p) => p === SIBLING }))
    expect(plan).toEqual({ kind: 'use', serverPath: SIBLING })
  })

  it('VOICE=false is off even when everything is installed', () => {
    const plan = planSherpa(lookup({ voice: 'false', explicitPath: '/x.py', exists: () => true }))
    expect(plan).toEqual({ kind: 'off' })
  })
})

describe('voice messages and notices', () => {
  it('tells an auto install how to turn voice on', () => {
    const text = voiceUnavailableMessage('auto')
    expect(text).toContain('VOICE=true')
    expect(text).toContain('重啟')
  })

  it('says voice is off on purpose with VOICE=false', () => {
    expect(voiceUnavailableMessage('false')).toContain('VOICE=false')
  })

  it('points a failed install at the manual clone', () => {
    expect(voiceUnavailableMessage('true')).toContain('git clone')
  })

  it('logs one start-up line only when voice is simply not installed', () => {
    expect(voiceOffNotice({ kind: 'missing' })).toContain('VOICE=true')
    expect(voiceOffNotice({ kind: 'off' })).toBeNull()
    expect(voiceOffNotice({ kind: 'install' })).toBeNull()
    expect(voiceOffNotice({ kind: 'use', serverPath: SIBLING })).toBeNull()
  })
})
