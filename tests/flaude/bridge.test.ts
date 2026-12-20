import { describe, it, expect } from 'vitest'
import { createBridge } from '../../src/flaude/bridge.js'
import { createFlaudeRunner } from '../../src/flaude/runner.js'
import { createRouteStore, routeKey, isFlaudePath, parseRouteKey } from '../../src/flaude/routes.js'
import { fakeDoor, fakeSender, ask, row, tick } from './fakes.js'
import { jobMessage, YES } from '../../src/flaude/jobs.js'
import type { DoorJob } from '../../src/flaude/door-client.js'

const run = (t: ReturnType<typeof setup>, key: string): void => t.runner.run({ prompt: 'x', projectPath: key, model: 'door', sessionId: null, imagePaths: [], onTextDelta: () => {}, onToolUse: () => {}, onResult: () => {}, onError: () => {} })

function setup({ notifyChat = 7 as number | null, allowed = (_chatId: number) => true } = {}) {
  const f = fakeDoor()
  const s = fakeSender()
  const routes = createRouteStore()
  const runner = createFlaudeRunner({ door: f.door, routes, readImage: () => null })
  const picked: Array<[string, number]> = []
  const bridge = createBridge({
    door: f.door, routes, runner, sender: s, notifyChat, upTtlMs: 0, allowed,
    select: (chatId) => { picked.push(['select', chatId]) },
    restore: (chatId) => { picked.push(['restore', chatId]) },
    current: () => ({ project: { name: 'old', path: 'C:\\old' }, ai: { backend: 'claude', model: 'sonnet' } }),
  })
  bridge.start()
  return { ...f, s, routes, runner, bridge, picked }
}

describe('flaude routes', () => {
  it('a chat has one route, by chat and topic, and the path says it is Flaude\'s', () => {
    expect(routeKey(7)).toBe('flaude:7')
    expect(routeKey(-100, 12)).toBe('flaude:-100:12')
    expect(parseRouteKey('flaude:-100:12')).toEqual({ chatId: -100, threadId: 12 })
    expect([isFlaudePath('flaude:7'), isFlaudePath('C:\\code'), isFlaudePath('remote:x')]).toEqual([true, false, false])
    const saved: string[] = []
    const routes = createRouteStore({ load: () => ({ 'flaude:7': { conv: 'c-1', project: '', name: 'n', prev: null } }), save: (all) => { saved.push(JSON.stringify(all)) } })
    expect(routes.get('flaude:7')?.conv).toBe('c-1')
    routes.setConv('flaude:7', 'c-2', '新的')
    expect(JSON.parse(saved[0])['flaude:7']).toMatchObject({ conv: 'c-2', name: '新的' })
    expect(routes.keysFor('c-2')).toEqual(['flaude:7'])
  })
})

describe('flaude bridge: choosing', () => {
  it('the picker lists conversations that need the person first, then a new chat, a project, and the way back', async () => {
    const t = setup()
    t.state.rows = [row({ id: 'c-aaaaaaaaaaaa', state: 'asking' }), row({ id: 'c-bbbbbbbbbbbb', name: '晚餐', kind: 'chat', project: '', state: 'unread' })]
    const out = await t.bridge.picker(7)
    expect(out.text).toMatch(/Flaude/)
    expect(t.s.labels(out)).toEqual([['在問你 · 部署一直失敗 (shop)'], ['新回覆 · 晚餐'], ['新聊天', '到專案做事'], ['回到原本的方式']])
    expect(t.s.data(out)).toEqual(['fl:c:c-aaaaaaaaaaaa', 'fl:c:c-bbbbbbbbbbbb', 'fl:new', 'fl:proj', 'fl:off'])
  })

  it('choosing a conversation routes the chat to it and shows where it stands; a project starts work on the next sentence', async () => {
    const t = setup()
    t.state.rows = [row({ state: 'unread' })]
    t.state.convs['c-aaaaaaaaaaaa'] = { answer: '**找到了。**舊版沒關。' }
    const chosen = await t.bridge.onCallback(7, undefined, 'fl:c:c-aaaaaaaaaaaa')
    expect(chosen?.text).toMatch(/部署一直失敗[\s\S]*找到了/)
    expect(t.routes.get('flaude:7')).toMatchObject({ conv: 'c-aaaaaaaaaaaa', prev: { project: { name: 'old' } } })
    expect(t.picked).toEqual([['select', 7]])
    expect(t.named('read')).toEqual(['c-aaaaaaaaaaaa'])
    const projects = await t.bridge.onCallback(7, undefined, 'fl:proj')
    const [, blog] = t.s.data(projects ?? undefined)
    expect(blog).toMatch(/^fl:p:[0-9a-f]{8}$/)
    // The list changed under an old menu: its button still means the project it named.
    t.state.projects = [{ name: 'new', cwd: 'C:\\code\\new' }, ...t.state.projects]
    await t.bridge.onCallback(7, undefined, 'fl:proj')
    const work = await t.bridge.onCallback(7, undefined, blog)
    expect(work?.text).toMatch(/blog/)
    expect(t.routes.get('flaude:7')).toMatchObject({ conv: null, project: 'blog', prev: { project: { name: 'old' } } })
    await t.bridge.onCallback(7, undefined, 'fl:new')
    expect(t.routes.get('flaude:7')).toMatchObject({ conv: null, project: '' })
    const off = await t.bridge.onCallback(7, undefined, 'fl:off')
    expect(off?.text).toMatch(/原本/)
    expect(t.picked[t.picked.length - 1]).toEqual(['restore', 7])
    expect(t.routes.get('flaude:7')).toMatchObject({ off: true })
    expect(await t.bridge.onCallback(7, undefined, 'other:x')).toBe(null)
  })
})

describe('flaude bridge: what claude asks', () => {
  it('a permission comes as buttons to the chat on that conversation, and a press answers it', async () => {
    const t = setup()
    t.routes.set('flaude:42', { conv: 'c-aaaaaaaaaaaa', project: '', name: 'n', prev: null })
    t.emit('waiting', { conv: 'c-aaaaaaaaaaaa', name: '部署', kind: 'work', ask: ask({ always: '之後同樣的事不用問' }) })
    await tick()
    expect(t.s.last().chatId).toBe(42)
    expect(t.s.last().text).toMatch(/部署[\s\S]*Bash[\s\S]*npm test/)
    expect(t.s.labels(t.s.last())).toEqual([['允許', '允許，之後同樣的事不用問', '不允許']])
    t.state.convs['c-aaaaaaaaaaaa'] = { ask: ask() }
    const done = await t.bridge.onCallback(42, undefined, t.s.data(t.s.last())[0])
    expect(t.named('answer')).toEqual([{ conv: 'c-aaaaaaaaaaaa', ask: 'r1', choice: 'allow' }])
    expect(done?.text).toMatch(/允許/)
    // A press on the buttons of an earlier question does not answer the one that is open now.
    t.state.convs['c-aaaaaaaaaaaa'] = { ask: ask({ id: 'r-later', detail: 'rm -rf build' }) }
    const stale = await t.bridge.onCallback(42, undefined, t.s.data(t.s.last())[0])
    expect(stale?.text).toMatch(/不是.*那一個/)
    expect(t.named('answer').length).toBe(1)
    // A press on a question that is no longer open says so and answers nothing.
    t.state.convs['c-aaaaaaaaaaaa'] = { ask: null }
    const late = await t.bridge.onCallback(42, undefined, t.s.data(t.s.last())[2])
    expect(late?.text).toMatch(/已經/)
    expect(t.named('answer').length).toBe(1)
  })

  it('a question with options is its options as buttons; a plan is approved or not; what buttons cannot say is sent to the page', async () => {
    const t = setup()
    const question = ask({ id: 'r2', form: 'question', tool: 'AskUserQuestion', questions: [{ question: '哪個顏色？', header: '顏色', multi: false, options: [{ label: '紅', description: '熱' }, { label: '藍', description: '' }] }] })
    t.emit('waiting', { conv: 'c-aaaaaaaaaaaa', name: '部署', kind: 'work', ask: question })
    await tick()
    expect(t.s.last().chatId).toBe(7)
    expect(t.s.last().text).toMatch(/哪個顏色？[\s\S]*紅：熱/)
    expect(t.s.labels(t.s.last())).toEqual([['紅'], ['藍'], ['不回答']])
    t.state.convs['c-aaaaaaaaaaaa'] = { ask: question }
    await t.bridge.onCallback(7, undefined, t.s.data(t.s.last())[1])
    expect(t.named('answer')[0]).toEqual({ conv: 'c-aaaaaaaaaaaa', ask: 'r2', choice: 'allow', answers: [['藍']] })
    t.emit('waiting', { conv: 'c-aaaaaaaaaaaa', name: '部署', kind: 'work', ask: ask({ form: 'plan', tool: 'ExitPlanMode', plan: '1. 改 a\n2. 測' }) })
    await tick()
    expect(t.s.labels(t.s.last())).toEqual([['照這個做', '還不行']])
    expect(t.s.last().text).toMatch(/1\. 改 a/)
    const two = { question: 'x', header: '', multi: false, options: [{ label: 'a', description: '' }] }
    t.emit('waiting', { conv: 'c-aaaaaaaaaaaa', name: '部署', kind: 'work', ask: ask({ form: 'question', questions: [two, two] }) })
    await tick()
    expect(t.s.last().text).toMatch(/Flaude 的頁面/)
    expect(t.s.labels(t.s.last())).toEqual([['不回答']])
  })
})

describe('flaude bridge: notices', () => {
  it('an answer in a conversation nobody here is waiting on is told with a way to go to it; one being waited on is not told twice', async () => {
    const t = setup()
    t.emit('hello', { door: 1, flaude: '0.3.0', started: 1000 })
    t.emit('turn', { conv: 'c-bbbbbbbbbbbb', name: '晚餐', kind: 'chat', sentence: 's', answer: '**吃麵。**\n\n理由很多' })
    await tick()
    expect(t.s.last()).toMatchObject({ chatId: 7, text: '「晚餐」回了：吃麵。' })
    expect(t.s.data(t.s.last())).toEqual(['fl:c:c-bbbbbbbbbbbb'])
    t.emit('quiet', {})
    await tick()
    expect(t.s.last().text).toBe('Flaude 的對話都停了。')
    const before = t.s.sent.length
    t.routes.set('flaude:7', { conv: 'c-1', project: '', name: 'n', prev: null })
    t.runner.run({ prompt: 'x', projectPath: 'flaude:7', model: 'door', sessionId: null, imagePaths: [], onTextDelta: () => {}, onToolUse: () => {}, onResult: () => {}, onError: () => {} })
    await tick()
    t.emit('turn', { conv: 'c-1', name: 'n', kind: 'chat', sentence: 's1', answer: '好' })
    t.emit('quiet', {})
    await tick()
    expect(t.s.sent.length).toBe(before)
  })

  it('the four-hour check and a Flaude started again are told once; with nobody to tell, nothing is sent', async () => {
    const t = setup()
    t.emit('hello', { door: 1, flaude: '0.3.0', started: 1000 })
    t.emit('hello', { door: 1, flaude: '0.3.0', started: 1000 })
    expect(t.s.sent.length).toBe(0)
    t.emit('hello', { door: 1, flaude: '0.3.0', started: 2000 })
    t.emit('check', { hours: 4, done: 2, total: 5 })
    await tick()
    expect(t.s.sent.map((m) => m.text)).toEqual(['Flaude 重新啟動了。', '今天在場 4 小時了，完成 2/5。方向還對嗎？ /today 看全部'])
    const quiet = setup({ notifyChat: null })
    quiet.emit('check', { hours: 4, done: 2, total: 5 })
    quiet.emit('turn', { conv: 'c-b', name: 'x', kind: 'chat', sentence: 's', answer: 'y' })
    await tick()
    expect(quiet.s.sent.length).toBe(0)
  })
})

describe('flaude bridge: the day', () => {
  it('today\'s board is read, a line is added, and one is marked done from its button', async () => {
    const t = setup()
    t.state.lines = [
      { id: 'l-1', kind: 'result', text: '報名頁上線', state: 'waiting', done: false, decision: '', conv: 'c-1', lead: '上線了。' },
      { id: 'l-2', kind: 'decision', text: '用哪個金流', state: 'done', done: true, decision: '藍新', conv: '', lead: '' },
    ]
    const out = await t.bridge.today('')
    expect(out.text).toBe('今天 12/13 週日 · 1/2 · 3h12\n\n▸ 報名頁上線（等你）\n   上線了。\n✓ 用哪個金流 → 藍新')
    expect(t.s.labels(out)).toEqual([['完成：報名頁上線']])
    await t.bridge.onCallback(7, undefined, 'fl:d:l-1')
    expect(t.named('dayDone')).toEqual([{ line: 'l-1' }])
    await t.bridge.today('回三封信')
    expect(t.named('dayAdd')).toEqual(['回三封信'])
  })
})

describe('flaude bridge: when Flaude is not running', () => {
  it('a chat on Flaude goes back to what it had, and returns when Flaude is back', async () => {
    const t = setup()
    t.routes.set('flaude:7', { conv: 'c-1', project: '', name: 'n', prev: { project: null, ai: { backend: 'auto', model: 'sonnet' } } })
    expect(await t.bridge.gate(7, undefined, { onFlaude: true, defaultOn: false })).toBe('none')
    t.state.up = false
    expect(await t.bridge.gate(7, undefined, { onFlaude: true, defaultOn: false })).toBe('fallback')
    expect(t.picked).toEqual([['restore', 7]])
    expect(await t.bridge.gate(7, undefined, { onFlaude: false, defaultOn: false })).toBe('none')
    t.state.up = true
    expect(await t.bridge.gate(7, undefined, { onFlaude: false, defaultOn: false })).toBe('resumed')
    expect(t.picked[1]).toEqual(['select', 7])
    expect(t.routes.get('flaude:7')).toMatchObject({ conv: 'c-1', parked: false })
  })

  it('only with the setting on does a chat that never chose go to Flaude by itself, and never one that chose to leave', async () => {
    const t = setup()
    expect(await t.bridge.gate(8, undefined, { onFlaude: false, defaultOn: false })).toBe('none')
    expect(t.routes.get('flaude:8')).toBeUndefined()
    expect(await t.bridge.gate(8, undefined, { onFlaude: false, defaultOn: true })).toBe('default')
    expect(t.routes.get('flaude:8')).toMatchObject({ conv: null, prev: { project: { name: 'old' } } })
    await t.bridge.onCallback(8, undefined, 'fl:off')
    expect(await t.bridge.gate(8, undefined, { onFlaude: false, defaultOn: true })).toBe('none')
    t.state.up = false
    expect(await t.bridge.gate(9, undefined, { onFlaude: false, defaultOn: true })).toBe('none')
  })
})

describe('flaude bridge: review findings', () => {
  it('words typed while this chat\'s own turn waits on a question answer it at once, not after the turn', async () => {
    const t = setup()
    t.routes.set('flaude:7', { conv: 'c-1', project: '', name: 'n', prev: null })
    expect(await t.bridge.typed(7, undefined, '綠色')).toBe(null)
    run(t, 'flaude:7')
    await tick()
    expect(await t.bridge.typed(7, undefined, '還沒問')).toBe(null)
    t.state.convs['c-1'] = { ask: ask({ id: 'r2', form: 'question', questions: [{ question: '哪個？', header: '', multi: false, options: [] }] }) }
    expect((await t.bridge.typed(7, undefined, '綠色'))?.text).toMatch(/綠色/)
    expect(t.named('answer')).toEqual([{ conv: 'c-1', ask: 'r2', choice: 'allow', answers: [['綠色']] }])
    expect(await t.bridge.typed(7, undefined, '!換一個做法')).toBe(null)
  })

  it('an account that may only use a paired machine gets nothing of Flaude', async () => {
    const t = setup({ allowed: (chatId) => chatId !== 66 })
    expect((await t.bridge.picker(66)).buttons).toBeUndefined()
    expect((await t.bridge.onCallback(66, undefined, 'fl:new'))?.text).toMatch(/不能用/)
    expect(t.routes.get('flaude:66')).toBeUndefined()
    expect(await t.bridge.gate(66, undefined, { onFlaude: false, defaultOn: true })).toBe('none')
    expect((await t.bridge.today('x', 66)).text).toMatch(/不能用/)
    expect(t.named('dayAdd')).toEqual([])
  })
})

describe('flaude bridge: 交辦 from Telegram', () => {
  const C = 'c-cccccccccccc'
  const job = (over: Partial<DoorJob> = {}): DoorJob => ({ state: 'run', goal: '報表可以匯出', criteria: [], not: '', done: null, decisions: [], acts: 1, auto: 0, worked: '3 分', since: 111, ...over })
  /** The data of the button with this label in the message made for that work. */
  const button = (made: DoorJob, label: string): string => (jobMessage(C, '報表', made, '')?.buttons ?? []).flat().find((one) => one.text.startsWith(label))?.data ?? ''

  it('a piece of work is told when it begins, waits and is done; its rounds in between are not told one by one', async () => {
    const t = setup()
    t.emit('job', { conv: C, name: '報表', kind: 'work', job: job(), words: '' })
    await tick()
    expect(t.s.last().text).toMatch(/^🔧 交辦中 · 報表\n目的：報表可以匯出/)
    const before = t.s.sent.length
    t.state.convs[C] = { name: '報表', job: job() }
    t.emit('turn', { conv: C, name: '報表', kind: 'work', sentence: 's', answer: '繼續改第二個檔' })
    await tick()
    expect(t.s.sent.length).toBe(before)
    t.emit('job', { conv: C, name: '報表', kind: 'work', job: job({ state: 'wait' }), words: '看過了。\n要刪掉正式環境的舊報表，可以嗎？' })
    await tick()
    expect(t.s.last().text).toMatch(/⏸ 等你 · 報表[\s\S]*要刪掉正式環境的舊報表，可以嗎？/)
    expect(t.s.labels(t.s.last())).toEqual([['可以', '不行'], ['接這一場，自己打字']])
    const decisions = [{ text: '檔名用日期', vetoed: false }, { text: '逗號分隔', vetoed: true }]
    const done = [{ text: '✓ 有匯出按鈕', ok: true }, { text: '✗ 大檔沒分批', ok: false }]
    t.emit('job', { conv: C, name: '報表', kind: 'work', job: job({ state: 'review', acts: 2, worked: '42 分', decisions, done }), words: '' })
    await tick()
    const told = t.s.last()
    expect(told.text).toMatch(/✅ 做完了 · 報表（它做了 42 分，你出手 2 次）/)
    expect(told.text).toMatch(/✗ 大檔沒分批\n✓ 有匯出按鈕/)
    expect(told.text).toMatch(/1\. 檔名用日期\n2\. （已否決）逗號分隔/)
    expect(t.s.labels(told)).toEqual([['收下', '結束（不收）'], ['否決 1：檔名用日期']])
  })

  it('可以 and 不行 answer only the stop they were shown for; 收下 and 結束 only the work; a veto only its decision', async () => {
    const t = setup()
    const waiting = job({ state: 'wait' })
    t.state.convs[C] = { name: '報表', job: waiting }
    expect((await t.bridge.onCallback(7, undefined, button(waiting, '可以')))?.text).toMatch(/：可以/)
    expect(t.named('say')).toEqual([{ conv: C, text: YES }])
    // Answered at the page, then a second stop: the first message's button answers nothing.
    t.state.convs[C] = { name: '報表', job: job({ state: 'wait', acts: 3 }) }
    expect((await t.bridge.onCallback(7, undefined, button(waiting, '不行')))?.text).toMatch(/不算數/)
    expect(t.named('say')).toHaveLength(1)
    const decisions = [{ text: '檔名用日期', vetoed: false }]
    const first = job({ state: 'review', decisions })
    t.state.convs[C] = { name: '報表', job: first }
    expect(await t.bridge.onCallback(7, undefined, button(first, '否決').replace(/:[0-9a-f]{8}$/, ':00000000'))).toMatchObject({ text: expect.stringMatching(/不在了/) })
    expect((await t.bridge.onCallback(7, undefined, button(first, '否決')))?.text).toMatch(/否決了「檔名用日期」/)
    expect(t.named('job')).toEqual([{ conv: C, act: 'veto', index: 0 }])
    // That work taken at the page, another handed over in the same conversation: the old 結束 ends nothing.
    t.state.convs[C] = { name: '報表', job: job({ state: 'review', since: 222 }) }
    expect((await t.bridge.onCallback(7, undefined, button(first, '結束')))?.text).toMatch(/另一件交辦/)
    expect(t.named('job')).toHaveLength(1)
    t.state.convs[C] = { name: '報表', job: first }
    expect((await t.bridge.onCallback(7, undefined, button(first, '收下')))?.text).toMatch(/收下了/)
    expect(t.named('job')[1]).toEqual({ conv: C, act: 'take' })
    t.state.convs[C] = { name: '報表', job: job({ state: 'run' }) }
    expect((await t.bridge.onCallback(7, undefined, button(job({ state: 'review' }), '收下')))?.text).toMatch(/還沒做完/)
    t.state.convs[C] = { name: '報表', job: null }
    expect((await t.bridge.onCallback(7, undefined, button(first, '結束')))?.text).toMatch(/已經不是交辦/)
  })

  it('a long piece of work fits in one message, with every failed check, and says what it could not show', () => {
    const decisions = Array.from({ length: 20 }, (_, i) => ({ text: `決定 ${i} ${'很長'.repeat(120)}`, vetoed: false }))
    const done = [...Array.from({ length: 14 }, (_, i) => ({ text: `✓ 第 ${i} 條`, ok: true })), { text: '✗ 最後一條沒過', ok: false }]
    const out = jobMessage(C, '報表', job({ state: 'review', decisions, done, goal: '目'.repeat(2000) }), '') as { text: string; buttons: unknown[][] }
    expect(out.text.length).toBeLessThanOrEqual(3600)
    expect(out.text).toMatch(/✗ 最後一條沒過/)
    expect(out.text).toMatch(/還有 3 條都 ✓/)
    expect(out.buttons).toHaveLength(9)
  })

  it('a round of a conversation whose work was taken at the page is told again as any answer, and also when it cannot be read', async () => {
    const t = setup()
    t.emit('job', { conv: C, name: '報表', kind: 'work', job: job(), words: '' })
    t.state.convs[C] = { name: '報表', job: null }
    await tick()
    t.emit('turn', { conv: C, name: '報表', kind: 'work', sentence: 's', answer: '好了' })
    await tick()
    expect(t.s.last().text).toBe('「報表」回了：好了')
    t.emit('job', { conv: C, name: '報表', kind: 'work', job: job(), words: '' })
    t.state.fail.conversation = new Error('timeout')
    await tick()
    t.emit('turn', { conv: C, name: '報表', kind: 'work', sentence: 's', answer: '又好了' })
    await tick()
    expect(t.s.last().text).toBe('「報表」回了：又好了')
  })
})
