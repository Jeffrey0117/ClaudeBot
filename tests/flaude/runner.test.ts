import { describe, it, expect } from 'vitest'
import { createFlaudeRunner } from '../../src/flaude/runner.js'
import { createRouteStore, routeKey } from '../../src/flaude/routes.js'
import type { AIResult } from '../../src/ai/types.js'
import { fakeDoor, ask, tick } from './fakes.js'

function setup() {
  const f = fakeDoor()
  const routes = createRouteStore()
  const runner = createFlaudeRunner({ door: f.door, routes, readImage: (path) => (path.endsWith('.png') ? { type: 'image/png', data: 'AAAA' } : null), stopGraceMs: 20 })
  f.door.events((event) => runner.onDoorEvent(event))
  const heard = { deltas: [] as string[], results: [] as AIResult[], errors: [] as string[] }
  const key = routeKey(7)
  const run = (prompt: string, imagePaths: string[] = []): void => runner.run({
    prompt, projectPath: key, model: 'door', sessionId: null, imagePaths, chatId: 7,
    onTextDelta: (_delta, acc) => { heard.deltas.push(acc) }, onToolUse: () => {}, onResult: (result) => { heard.results.push(result) }, onError: (error) => { heard.errors.push(error) },
  })
  return { ...f, routes, runner, heard, key, run }
}

describe('flaude runner', () => {
  it('says the sentence in the chosen conversation and streams the answer until its turn ends', async () => {
    const t = setup()
    t.routes.set(t.key, { conv: 'c-1', project: '', name: 'n', prev: null })
    t.run('你好', ['a.png', 'gone.jpg'])
    await tick()
    expect(t.named('say')).toEqual([{ conv: 'c-1', text: '你好', images: [{ type: 'image/png', data: 'AAAA' }] }])
    expect(t.runner.isRunning(t.key)).toBe(true)
    t.emit('answer', { conv: 'c-other', text: '別人的' })
    t.emit('answer', { conv: 'c-1', text: '你' })
    t.emit('answer', { conv: 'c-1', text: '好。' })
    expect(t.heard.deltas).toEqual(['你', '你好。'])
    t.emit('turn', { conv: 'c-1', sentence: 's1', answer: '你好。' })
    expect(t.heard.results.map((r) => [r.backend, r.resultText, r.sessionId, r.cancelled])).toEqual([['flaude', '你好。', 'c-1', false]])
    expect(t.runner.isRunning(t.key)).toBe(false)
    t.emit('turn', { conv: 'c-1', sentence: 's1', answer: '再一次' })
    expect(t.heard.results.length).toBe(1)
  })

  it('starts a new conversation when none is chosen yet, as a chat or in the project, and keeps to it afterwards', async () => {
    const t = setup()
    t.routes.set(t.key, { conv: null, project: 'shop', name: 'shop', prev: null })
    t.run('修登入')
    await tick()
    expect(t.named('start')).toEqual([{ text: '修登入', project: 'shop', images: [] }])
    expect(t.routes.get(t.key)?.conv).toBe('c-new1')
    t.emit('turn', { conv: 'c-new1', sentence: 's1', answer: '好了' })
    expect(t.heard.results[0].resultText).toBe('好了')
    t.run('再來')
    await tick()
    expect(t.named('say')).toEqual([{ conv: 'c-new1', text: '再來', images: [] }])
  })

  it('a turn that was already running there is not taken for the answer: it waits for its own sentence', async () => {
    const t = setup()
    t.routes.set(t.key, { conv: 'c-1', project: '', name: 'n', prev: null })
    t.run('我的問題')
    await tick()
    t.emit('answer', { conv: 'c-1', text: '別的回合的字' })
    t.emit('turn', { conv: 'c-1', sentence: 's-earlier', answer: '別的回合' })
    expect(t.heard.results).toEqual([])
    t.emit('answer', { conv: 'c-1', text: '我的' })
    expect(t.heard.deltas[t.heard.deltas.length - 1]).toBe('我的')
    t.emit('turn', { conv: 'c-1', sentence: 's1', answer: '我的答案' })
    expect(t.heard.results[0].resultText).toBe('我的答案')
  })

  it('words typed while claude waits for an answer are the answer: a reason to say no, or the reply to a question', async () => {
    const t = setup()
    t.routes.set(t.key, { conv: 'c-1', project: '', name: 'n', prev: null })
    t.state.convs['c-1'] = { state: 'asking', sentence: 's-before', ask: ask() }
    t.run('先不要跑測試')
    await tick()
    expect(t.named('say')).toEqual([])
    expect(t.named('answer')).toEqual([{ conv: 'c-1', ask: 'r1', choice: 'deny', text: '先不要跑測試' }])
    t.emit('turn', { conv: 'c-1', sentence: 's-before', answer: '好，不跑。' })
    expect(t.heard.results[0].resultText).toBe('好，不跑。')

    t.state.convs['c-1'] = { state: 'asking', sentence: 's-before', ask: ask({ id: 'r2', form: 'question', questions: [{ question: '哪個？', header: '', multi: false, options: [{ label: '紅', description: '' }] }] }) }
    t.run('綠色')
    await tick()
    expect(t.named('answer')[1]).toEqual({ conv: 'c-1', ask: 'r2', choice: 'allow', answers: [['綠色']] })
  })

  it('stopping stops the turn at the door and ends the run as cancelled', async () => {
    const t = setup()
    t.routes.set(t.key, { conv: 'c-1', project: '', name: 'n', prev: null })
    t.run('長任務')
    await tick()
    expect(t.runner.cancelRunning('flaude:999')).toBe(false)
    expect(t.runner.cancelRunning(t.key)).toBe(true)
    await tick()
    expect(t.named('stop')).toEqual(['c-1'])
    t.emit('turn', { conv: 'c-1', sentence: 's1', answer: '' })
    expect(t.heard.results.map((r) => r.cancelled)).toEqual([true])
    // If the door never says the turn ended, the run still ends.
    t.run('再一個')
    await tick()
    t.runner.cancelRunning(t.key)
    await tick(60)
    expect(t.heard.results.map((r) => r.cancelled)).toEqual([true, true])
  })

  it('says plainly when nothing is chosen, when Flaude is not there, and when the conversation is gone', async () => {
    const t = setup()
    t.run('x')
    expect(t.heard.errors[0]).toMatch(/\/flaude/)
    t.routes.set(t.key, { conv: 'c-1', project: '', name: 'n', prev: null })
    t.state.up = false
    t.run('x')
    await tick()
    expect(t.heard.errors[1]).toMatch(/Flaude 沒有回應/)
    expect(t.runner.isRunning(t.key)).toBe(false)
    t.state.up = true
    t.state.fail.conversation = Object.assign(new Error('找不到這場對話'), { status: 404 })
    t.run('x')
    await tick()
    expect(t.heard.errors[2]).toMatch(/不在了/)
    expect(t.routes.get(t.key)?.conv).toBe(null)
  })

  it('after the event stream comes back, a turn that ended meanwhile is picked up from the conversation', async () => {
    const t = setup()
    t.routes.set(t.key, { conv: 'c-1', project: '', name: 'n', prev: null })
    t.run('問題')
    await tick()
    t.state.convs['c-1'] = { state: 'unread', sentence: 's1', answer: '斷線時回完了' }
    t.emit('hello', { door: 1, flaude: '0.3.0', started: 1000 })
    await tick()
    expect(t.heard.results[0].resultText).toBe('斷線時回完了')
  })
})

describe('flaude runner: review findings', () => {
  it('text of a turn that was already running there never reaches this chat\'s draft', async () => {
    const t = setup()
    t.routes.set(t.key, { conv: 'c-1', project: '', name: 'n', prev: null })
    t.state.convs['c-1'] = { state: 'busy', sentence: 's-earlier' }
    t.run('我的問題')
    await tick()
    t.emit('answer', { conv: 'c-1', text: '別的回合的字' })
    expect(t.heard.deltas).toEqual([])
    t.emit('turn', { conv: 'c-1', sentence: 's-earlier', answer: '別的回合' })
    t.emit('answer', { conv: 'c-1', text: '我的' })
    expect(t.heard.deltas).toEqual(['我的'])
  })

  it('a stop that comes before the door has answered still stops the turn once it is known', async () => {
    const t = setup()
    t.routes.set(t.key, { conv: null, project: '', name: 'n', prev: null })
    t.run('長任務')
    expect(t.runner.cancelRunning(t.key)).toBe(true)
    await tick()
    expect(t.named('stop')).toEqual(['c-new1'])
  })

  it('a conversation started for a route the chat has since left is not put back as its route', async () => {
    const t = setup()
    t.routes.set(t.key, { conv: null, project: '', name: 'n', prev: null })
    t.run('開新的')
    t.routes.set(t.key, { conv: 'c-chosen', project: '', name: '另一場', prev: null })
    await tick()
    expect(t.routes.get(t.key)?.conv).toBe('c-chosen')
  })

  it('with the bridge turned off nothing is sent to any Flaude, and the chat is told how to go back', async () => {
    const f = fakeDoor()
    const routes = createRouteStore()
    routes.set('flaude:7', { conv: 'c-1', project: '', name: 'n', prev: null })
    const runner = createFlaudeRunner({ door: f.door, routes, readImage: () => null, enabled: () => false })
    const errors: string[] = []
    runner.run({ prompt: 'x', projectPath: 'flaude:7', model: 'door', sessionId: null, imagePaths: [], onTextDelta: () => {}, onToolUse: () => {}, onResult: () => {}, onError: (e) => { errors.push(e) } })
    await tick()
    expect(errors[0]).toMatch(/FLAUDE_DOOR_URL[\s\S]*\/projects/)
    expect(f.calls).toEqual([])
  })
})
