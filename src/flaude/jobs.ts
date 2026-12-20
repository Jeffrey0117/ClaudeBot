/**
 * 交辦 on Telegram: a piece of work handed over in Flaude (the person said "do it to the end") reaches the
 * chat only when it needs the person: it began, it stops on something only they decide, it is done. Each
 * comes with the buttons that answer it, so the work goes on, is taken or is vetoed without opening Flaude.
 * No Telegram in here: messages are text and buttons, presses are the door's calls.
 *
 * Every button names the moment it was shown for: which piece of work (`since`), and for 可以 / 不行 which
 * stop (how often the person and Flaude had said something by then). Pressed later, it answers nothing else.
 */
import { createHash } from 'node:crypto'
import type { Door, DoorJob } from './door-client.js'
import type { Outgoing } from './bridge.js'

const WORDS = 900
const ROWS = 12
const VETOES = 8
// Telegram takes 4096 characters in a message; room is left for what is put around these.
const TEXT_MAX = 3600
const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value)
const mark = (value: string): string => createHash('sha1').update(value).digest('hex').slice(0, 8)
/** Which piece of work a button was shown for. */
const workMark = (job: DoorJob): string => mark(String(job.since ?? 0))
/** Which stop of that work a 可以 / 不行 was shown for. */
const stopMark = (job: DoorJob): string => mark(`${job.since ?? 0}.${job.acts}.${job.auto}`)
/** The last lines of an answer: where it stopped, or the 做完 it wrote. */
const tail = (words: string): string => {
  const lines = words.trim().split(/\r?\n/)
  let kept: string[] = []
  for (const line of [...lines].reverse()) {
    if (kept.join('\n').length + line.length > WORDS) break
    kept = [line, ...kept]
  }
  return (kept.length ? kept.join('\n') : `…${words.trim().slice(-WORDS)}`).replace(/\*\*|__|`/g, '')
}

export const YES = '可以，照你說的做，然後繼續做完。'
export const NO = '不行，不要做這個。換一個不用它的做法，繼續做完。'

/** What it checked, the ones that failed first, so a cut list never hides one. */
function checked(job: DoorJob): string {
  const rows = [...(job.done ?? [])].sort((a, b) => Number(a.ok) - Number(b.ok))
  const shown = rows.slice(0, ROWS).map((row) => clip(row.text, 200))
  return shown.join('\n') + (rows.length > ROWS ? `\n（還有 ${rows.length - ROWS} 條都 ✓，在 Flaude 看全部）` : '')
}

function doneMessage(conv: string, name: string, job: DoorJob, words: string, goal: string): Outgoing {
  const picked = job.decisions.map((one, i) => ({ ...one, i }))
  const own = picked.length ? `\n\n它自己決定的：\n${picked.map((one) => `${one.i + 1}. ${one.vetoed ? '（已否決）' : ''}${clip(one.text, 160)}`).join('\n')}` : ''
  const open = picked.filter((one) => !one.vetoed)
  const vetoes = open.slice(0, VETOES).map((one) => [{ text: clip(`否決 ${one.i + 1}：${one.text}`, 40), data: `fl:jv:${conv}:${one.i}:${mark(one.text)}` }])
  const more = open.length > VETOES ? `\n（第 ${VETOES + 1} 個以後的決定要到 Flaude 否決）` : ''
  const body = `✅ 做完了 · ${name}（它做了 ${job.worked}，你出手 ${job.acts} 次）${goal}\n\n${checked(job) || tail(words)}${own}${more}`
  return { text: clip(body, TEXT_MAX),
    buttons: [[{ text: '收下', data: `fl:jt:${conv}:${workMark(job)}` }, { text: '結束（不收）', data: `fl:je:${conv}:${workMark(job)}` }], ...vetoes] }
}

/** The message for a piece of work that got somewhere; null for a state that tells nothing. */
export function jobMessage(conv: string, name: string, job: DoorJob, words: string): Outgoing | null {
  const goal = job.goal ? `\n目的：${clip(job.goal, 300)}` : ''
  if (job.state === 'run') return { text: `🔧 交辦中 · ${name}${goal}\n它自己一路做，只有要你決定或做完時才會叫你。` }
  if (job.state === 'wait') {
    return { text: clip(`⏸ 等你 · ${name}${goal}\n\n${tail(words) || '它停下來了，要你說一句。'}`, TEXT_MAX),
      buttons: [[{ text: '可以', data: `fl:jy:${conv}:${stopMark(job)}` }, { text: '不行', data: `fl:jn:${conv}:${stopMark(job)}` }], [{ text: '接這一場，自己打字', data: `fl:c:${conv}` }]] }
  }
  return job.state === 'review' ? doneMessage(conv, name, job, words, goal) : null
}

/**
 * A press on one of those buttons. The work is read again first: a button shown for another piece of work, or
 * another stop of it, does nothing. @returns what to show in place of the buttons, or null when the press is not one of these
 * @param a the stop or the work the button was shown for; for a veto, the decision's place  @param b for a veto, the decision's mark
 */
export async function jobPress(door: Door, verb: string, conv: string, a: string, b: string): Promise<Outgoing | null> {
  if (!['jy', 'jn', 'jt', 'je', 'jv'].includes(verb) || !conv) return null
  const one = await door.conversation(conv)
  const job = one.job
  if (!job) return { text: `「${one.name}」已經不是交辦中的事了。` }
  if (verb === 'jy' || verb === 'jn') {
    if (job.state !== 'wait' || stopMark(job) !== a) return { text: `「${one.name}」已經不在等這個了，這個按鈕不算數。` }
    await door.say({ conv, text: verb === 'jy' ? YES : NO })
    return { text: `「${one.name}」：${verb === 'jy' ? '可以' : '不行'}。它接著做，做完會再叫你。` }
  }
  if (verb === 'jv') {
    const at = Number(a)
    const picked = job.decisions[at]
    if (!picked || mark(picked.text) !== b) return { text: '那個決定已經不在了，這個按鈕不算數。' }
    if (picked.vetoed) return { text: `「${clip(picked.text, 80)}」已經否決過了。` }
    await door.job(conv, 'veto', at)
    return { text: `否決了「${clip(picked.text, 80)}」。它改掉重做，做完會再叫你。` }
  }
  if (workMark(job) !== a) return { text: `「${one.name}」現在是另一件交辦了，這個按鈕不算數。` }
  if (verb === 'jt' && job.state !== 'review') return { text: `「${one.name}」還沒做完，不能收下。` }
  await door.job(conv, verb === 'jt' ? 'take' : 'end')
  return { text: verb === 'jt' ? `收下了：「${one.name}」（它做了 ${job.worked}，你出手 ${job.acts + 1} 次）` : `「${one.name}」的交辦結束了，做到的留在資料夾裡。` }
}
