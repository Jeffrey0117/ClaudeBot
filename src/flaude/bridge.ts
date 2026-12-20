/**
 * The bridge between a chat and Flaude, without Telegram in it: what to show (text and buttons), what a
 * button press does, what Flaude's events become, and what happens when Flaude is not running. The bot
 * wires it to Telegraf (index.ts); a harness can drive it with a fake sender.
 */
import type { Door, DoorAsk, DoorEvent, DoorJob, DoorRow } from './door-client.js'
import { routeKey, parseRouteKey, type RouteStore, type Selection } from './routes.js'
import { createHash } from 'node:crypto'
import { wordsAnswer, type FlaudeRunner } from './runner.js'
import { jobMessage, jobPress } from './jobs.js'

export interface Button { readonly text: string; readonly data: string }
export interface Outgoing { readonly text: string; readonly buttons?: ReadonlyArray<readonly Button[]> }
export interface Sender { send(chatId: number, out: Outgoing, threadId?: number): Promise<void> }
export type GateResult = 'none' | 'fallback' | 'resumed' | 'default'

export interface BridgeDeps {
  readonly door: Door
  readonly routes: RouteStore
  readonly runner: FlaudeRunner
  readonly sender: Sender
  /** The chat told of what belongs to no chat in particular (the owner's); null tells nobody. */
  readonly notifyChat: number | null
  /** Point the chat at its Flaude route / at what it had before. */
  readonly select: (chatId: number, threadId: number | undefined) => void
  readonly restore: (chatId: number, threadId: number | undefined, prev: Selection | null) => void
  /** What the chat has selected now, when that is not Flaude. */
  readonly current: (chatId: number, threadId: number | undefined) => Selection
  /** Whether this chat may use what runs on this machine (an account limited to a paired machine may not). */
  readonly allowed?: (chatId: number) => boolean
  readonly upTtlMs?: number
}

const ROWS = 8
const DETAIL = 900
const PLAN = 2500
const LEAD = 300
const STATE: Record<DoorRow['state'], string> = { asking: '在問你 · ', unread: '新回覆 · ', busy: '在跑 · ', idle: '' }
const LINE_STATE: Record<string, string> = { new: '還沒交出去', busy: '在做', waiting: '等你', answered: '回了', open: '還沒決定' }
const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value)
const plain = (value: string): string => value.replace(/\*\*|__|`/g, '')
const lead = (answer: string): string => clip(plain(answer.trim().split(/\n\s*\n/)[0] ?? ''), LEAD)
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
/** A few letters that stand for a longer name in a button (a button's data is at most 64 bytes). */
const mark = (value: string): string => createHash('sha1').update(value).digest('hex').slice(0, 8)
const REFUSED: Outgoing = { text: '這個帳號不能用這台電腦上的 Flaude。' }

/** What claude asks, as a message with buttons. Buttons carry only the conversation: the question is read again when pressed. */
export function askMessage(conv: string, name: string, ask: DoorAsk): Outgoing {
  // Each button names the question it was shown for: pressed later, it cannot answer another one.
  const q = mark(ask.id)
  const no = (label: string): Button => ({ text: label, data: `fl:a:${conv}:n:${q}` })
  if (ask.form === 'plan') {
    return { text: `「${name}」的計畫，要照這個做嗎？\n\n${clip(ask.plan, PLAN)}`, buttons: [[{ text: '照這個做', data: `fl:a:${conv}:y:${q}` }, no('還不行')]] }
  }
  if (ask.form === 'question') {
    const only = ask.questions.length === 1 && !ask.questions[0].multi ? ask.questions[0] : null
    if (!only) return { text: `「${name}」問了 ${ask.questions.length} 題（或可以複選），這種要到 Flaude 的頁面回答。`, buttons: [[no('不回答')]] }
    const described = only.options.filter((option) => option.description).map((option) => `${option.label}：${option.description}`).join('\n')
    return { text: `「${name}」問：${only.question}${described ? `\n\n${described}` : ''}\n\n（也可以直接打字回答）`,
      buttons: [...only.options.map((option, i) => [{ text: clip(option.label, 40), data: `fl:o:${conv}:${i}:${q}` }]), [no('不回答')]] }
  }
  const what = [ask.summary, clip(ask.detail, DETAIL)].filter(Boolean).join('\n')
  return { text: `「${name}」要用 ${ask.tool}：\n${what}`, buttons: [[{ text: '允許', data: `fl:a:${conv}:y:${q}` },
    ...(ask.always ? [{ text: `允許，${ask.always}`, data: `fl:a:${conv}:a:${q}` }] : []), no('不允許')]] }
}

export function createBridge({ door, routes, runner, sender, notifyChat, select, restore, current, allowed = () => true, upTtlMs = 3000 }: BridgeDeps) {
  let stream: { close(): void } | null = null
  let startedSeen = 0
  let othersMoved = false
  let up: { at: number; value: boolean } | null = null
  let projectLists: Record<string, readonly string[]> = {}
  // Pieces of work handed over, by conversation: where each was last told to be. While one runs by itself its
  // rounds are not told one by one; the round that made it wait or finish was told as the job's own message.
  let jobs: Record<string, DoorJob['state']> = {}

  async function isUp(): Promise<boolean> {
    if (up && Date.now() - up.at < upTtlMs) return up.value
    const value = await door.hello().then(() => true, () => false)
    up = { at: Date.now(), value }
    return value
  }

  /** The route a chat is given, keeping what it had before Flaude (once: not Flaude's own selection). */
  function routeTo(chatId: number, threadId: number | undefined, next: { conv: string | null; project: string; name: string }): void {
    const key = routeKey(chatId, threadId)
    const had = routes.get(key)
    const prev = had && !had.off ? had.prev : current(chatId, threadId)
    routes.set(key, { ...next, prev })
    select(chatId, threadId)
  }

  async function picker(chatId: number): Promise<Outgoing> {
    if (!allowed(chatId)) return REFUSED
    let rows: readonly DoorRow[]
    try { rows = (await door.inbox()).rows } catch { return { text: 'Flaude 沒有回應。它在跑嗎？' } }
    const order = { asking: 0, unread: 1, busy: 2, idle: 3 }
    const shown = [...rows].sort((a, b) => order[a.state] - order[b.state] || b.at - a.at).slice(0, ROWS)
    return {
      text: 'Flaude：要接哪一場？選了之後，你說的話、照片、檔案和語音都進那一場。',
      buttons: [
        ...shown.map((row) => [{ text: clip(`${STATE[row.state]}${row.name}${row.project ? ` (${row.project})` : ''}`, 60), data: `fl:c:${row.id}` }]),
        [{ text: '新聊天', data: 'fl:new' }, { text: '到專案做事', data: 'fl:proj' }],
        [{ text: '回到原本的方式', data: 'fl:off' }],
      ],
    }
  }

  async function choose(chatId: number, threadId: number | undefined, conv: string): Promise<Outgoing> {
    const one = await door.conversation(conv)
    routeTo(chatId, threadId, { conv, project: '', name: one.name })
    door.read(conv).catch(() => {})
    const where = one.kind === 'work' ? `做事 · ${one.project}` : '聊天'
    const head = `接到「${one.name}」（${where}）。接下來說的話都進這一場。`
    if (one.ask) { const asked = askMessage(conv, one.name, one.ask); return { text: `${head}\n\n${asked.text}`, buttons: asked.buttons } }
    return { text: one.answer ? `${head}\n\n它最後說：${lead(one.answer)}` : head }
  }

  async function projectList(chatId: number, threadId: number | undefined): Promise<Outgoing> {
    const names = (await door.projects()).projects.filter((project) => !project.home).slice(0, 12).map((project) => project.name)
    projectLists = { ...projectLists, [routeKey(chatId, threadId)]: names }
    return { text: '到哪個專案做事？下一句話會在那裡開一場新的。', buttons: names.map((name) => [{ text: name, data: `fl:p:${mark(name)}` }]) }
  }

  async function answerAsk(conv: string, choice: string, shownFor: string): Promise<Outgoing> {
    const one = await door.conversation(conv)
    if (!one.ask) return { text: '這個問題已經回答過了，或那一輪已經結束。' }
    if (mark(one.ask.id) !== shownFor) return { text: '現在等著的已經不是當時那一個問題了，這個按鈕不算數。新的問題在下面那則訊息。' }
    const option = /^o(\d+)$/.exec(choice)
    if (option) {
      const label = one.ask.questions[0]?.options[Number(option[1])]?.label
      if (!label) return { text: '這個選項已經不在了。' }
      await door.answer({ conv, ask: one.ask.id, choice: 'allow', answers: [[label]] })
      return { text: `回答了：${label}` }
    }
    const said = choice === 'y' ? 'allow' : choice === 'a' ? 'always' : 'deny'
    await door.answer({ conv, ask: one.ask.id, choice: said })
    const words = one.ask.form === 'plan' ? { allow: '照這個做', always: '照這個做', deny: '還不行' } : { allow: '允許', always: '允許，之後不用問', deny: one.ask.form === 'question' ? '不回答' : '不允許' }
    return { text: `「${one.name}」：${words[said]}` }
  }

  function leave(chatId: number, threadId: number | undefined): Outgoing {
    const key = routeKey(chatId, threadId)
    const had = routes.get(key)
    routes.set(key, { conv: had?.conv ?? null, project: had?.project ?? '', name: had?.name ?? '', prev: had?.prev ?? null, off: true })
    restore(chatId, threadId, had?.prev ?? null)
    return { text: '回到原本的方式了。要再接 Flaude 用 /flaude。' }
  }

  /** @returns what to show in place of the buttons, or null when the press is not Flaude's */
  async function onCallback(chatId: number, threadId: number | undefined, data: string): Promise<Outgoing | null> {
    if (!data.startsWith('fl:')) return null
    if (!allowed(chatId)) return REFUSED
    const [, verb, a, b, c] = data.split(':')
    try {
      if (verb === 'c' && a) return await choose(chatId, threadId, a)
      if (verb === 'new') { routeTo(chatId, threadId, { conv: null, project: '', name: '新聊天' }); return { text: '好，下一句話會在 Flaude 開一場新聊天。' } }
      if (verb === 'proj') return await projectList(chatId, threadId)
      if (verb === 'p') {
        const name = (projectLists[routeKey(chatId, threadId)] ?? []).find((one) => mark(one) === a)
        if (!name) return { text: '這份專案清單過期了，再按一次 /flaude。' }
        routeTo(chatId, threadId, { conv: null, project: name, name })
        return { text: `好，下一句話會在 ${name} 開一場做事的對話。` }
      }
      if (verb === 'off') return leave(chatId, threadId)
      if (verb === 'a' && a && b) return await answerAsk(a, b, c ?? '')
      if (verb === 'o' && a && b) return await answerAsk(a, `o${b}`, c ?? '')
      if (verb === 'd' && a) { await door.dayDone({ line: a }); return await today('', chatId) }
      const pressed = await jobPress(door, verb, a ?? '', b ?? '', c ?? '')
      if (pressed) return pressed
      return { text: '這個按鈕我看不懂。' }
    } catch (err) {
      return { text: `沒有成功：${err instanceof Error ? err.message.slice(0, 200) : String(err)}` }
    }
  }

  /** Today's board as text, with a button to finish each line that is not; with words, a line is added first. */
  async function today(add: string, chatId?: number): Promise<Outgoing> {
    if (chatId !== undefined && !allowed(chatId)) return REFUSED
    try {
      if (add.trim()) await door.dayAdd(add.trim())
      const day = await door.day()
      if (day.lines.length === 0) return { text: `今天 ${day.title} 還沒有要拿到的結果。\n用 /today 加上一句話寫一條。` }
      const lines = day.lines.map((line) => {
        if (line.done) return `✓ ${line.text}${line.decision ? ` → ${line.decision}` : ''}`
        const mark = line.kind === 'decision' ? '？' : line.kind === 'project' ? '＋' : '▸'
        return `${mark} ${line.text}（${LINE_STATE[line.state] ?? line.state}）${line.lead ? `\n   ${clip(line.lead, 160)}` : ''}`
      })
      return { text: `今天 ${day.title} · ${day.counts.done}/${day.counts.total} · ${day.time}\n\n${lines.join('\n')}`,
        buttons: day.lines.filter((line) => !line.done && line.kind !== 'decision').map((line) => [{ text: clip(`完成：${line.text}`, 60), data: `fl:d:${line.id}` }]) }
    } catch (err) {
      return { text: `讀不到今天的板子：${err instanceof Error ? err.message.slice(0, 200) : String(err)}` }
    }
  }

  /** Who hears of a conversation: the chats routed to it, else the owner's chat. */
  function audience(conv: string): Array<{ chatId: number; threadId?: number }> {
    const chats = routes.keysFor(conv).map(parseRouteKey).filter((one): one is { chatId: number; threadId?: number } => one !== null)
    return chats.length > 0 ? chats : notifyChat === null ? [] : [{ chatId: notifyChat }]
  }

  const tell = (to: Array<{ chatId: number; threadId?: number }>, out: Outgoing): void => {
    for (const one of to) sender.send(one.chatId, out, one.threadId).catch((err) => console.error('[flaude] notice not sent:', err instanceof Error ? err.message : err))
  }
  const owner = (): Array<{ chatId: number }> => (notifyChat === null ? [] : [{ chatId: notifyChat }])

  function onDoorEvent(event: DoorEvent): void {
    const conv = text(event.data.conv)
    const name = text(event.data.name)
    // Before the runner hears of it: a turn the runner ends on this event is one somebody here was waiting on.
    const waitedOn = conv ? runner.isConvActive(conv) : false
    runner.onDoorEvent(event)
    if (event.type === 'hello') {
      const started = Number(event.data.started) || 0
      if (startedSeen && started !== startedSeen) tell(owner(), { text: 'Flaude 重新啟動了。' })
      startedSeen = started
      up = { at: Date.now(), value: true }
    } else if (event.type === 'waiting' && event.data.ask) {
      othersMoved = othersMoved || !waitedOn
      tell(audience(conv), askMessage(conv, name, event.data.ask as DoorAsk))
    } else if (event.type === 'job' && event.data.job) {
      const job = event.data.job as DoorJob
      jobs = { ...jobs, [conv]: job.state }
      const out = jobMessage(conv, name, job, text(event.data.words))
      if (out) tell(audience(conv), out)
    } else if (event.type === 'turn' && !waitedOn) {
      othersMoved = true
      if (jobs[conv]) { turnOfJob(conv, name, text(event.data.answer)); return }
      tell(audience(conv), { text: `「${name}」回了：${lead(text(event.data.answer)) || '（沒有文字）'}`, buttons: [[{ text: '接這一場', data: `fl:c:${conv}` }]] })
    } else if (event.type === 'quiet') {
      if (othersMoved) tell(owner(), { text: 'Flaude 的對話都停了。' })
      othersMoved = false
    } else if (event.type === 'check') {
      tell(owner(), { text: `今天在場 ${Number(event.data.hours)} 小時了，完成 ${Number(event.data.done)}/${Number(event.data.total)}。方向還對嗎？ /today 看全部` })
    }
  }

  /**
   * A round ended in a conversation known to hold a piece of work: not told while the work goes on or was just
   * told as waiting or done. One whose work was taken or ended meanwhile (at the page) is told as any other.
   */
  function turnOfJob(conv: string, name: string, answer: string): void {
    const told = (): void => {
      const { [conv]: over, ...rest } = jobs
      jobs = rest
      tell(audience(conv), { text: `「${name}」回了：${lead(answer) || '（沒有文字）'}`, buttons: [[{ text: '接這一場', data: `fl:c:${conv}` }]] })
    }
    // Not read: told as any answer, rather than an answer lost.
    door.conversation(conv).then((one) => { if (!one.job) told() }, told)
  }

  /**
   * Before a message is handled: a chat on Flaude goes back to what it had when Flaude is not running
   * (and returns when it is); with the default on, a chat that never chose goes to Flaude.
   */
  async function gate(chatId: number, threadId: number | undefined, { onFlaude, defaultOn }: { onFlaude: boolean; defaultOn: boolean }): Promise<GateResult> {
    const key = routeKey(chatId, threadId)
    const route = routes.get(key)
    if (!allowed(chatId)) return 'none'
    if (!onFlaude && !route?.parked && !(defaultOn && !route)) return 'none'
    const running = await isUp()
    if (onFlaude) {
      if (running) return 'none'
      routes.set(key, { conv: route?.conv ?? null, project: route?.project ?? '', name: route?.name ?? '', prev: route?.prev ?? null, parked: true })
      restore(chatId, threadId, route?.prev ?? null)
      return 'fallback'
    }
    if (!running) return 'none'
    if (route?.parked) { routes.set(key, { ...route, parked: false }); select(chatId, threadId); return 'resumed' }
    routeTo(chatId, threadId, { conv: null, project: '', name: '新聊天' })
    return 'default'
  }

  /**
   * Words typed while this chat's own turn waits on a question are its answer, given at once: the queue
   * would hold them until the turn ends, and the turn cannot end before it is answered.
   * @returns what to tell the chat, or null when the words are an ordinary sentence
   */
  async function typed(chatId: number, threadId: number | undefined, words: string): Promise<Outgoing | null> {
    const key = routeKey(chatId, threadId)
    const conv = routes.get(key)?.conv
    if (!conv || !words.trim() || words.startsWith('!') || !runner.isRunning(key)) return null
    try {
      const one = await door.conversation(conv)
      if (!one.ask) return null
      await door.answer(wordsAnswer(conv, one.ask, words.trim()))
      return { text: one.ask.form === 'question' ? `回答了：${clip(words.trim(), 80)}` : `沒有同意，並告訴它：${clip(words.trim(), 80)}` }
    } catch { return null }
  }

  return {
    typed,
    picker,
    onCallback,
    today,
    gate,
    onDoorEvent,
    start: (): void => { if (!stream) stream = door.events(onDoorEvent, { onDown: () => { up = { at: Date.now(), value: false } } }) },
    stop: (): void => { stream?.close(); stream = null },
  }
}

export type Bridge = ReturnType<typeof createBridge>
