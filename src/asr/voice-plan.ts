/**
 * Where the speech recogniser comes from — decided without touching the disk
 * or the network, so the rule can be tested on its own.
 *
 * A fresh install used to `git clone` Sherpa_ASR next to ClaudeBot on its
 * first start (and the recogniser then downloaded its speech model), before
 * the bot token had even been checked, with no setting to say no. Now voice
 * uses what is already installed and installs only when asked (VOICE=true).
 */

/** The VOICE setting: use what is installed / also install it / off. */
export type VoiceSetting = 'auto' | 'true' | 'false'

export type SherpaPlan =
  | { readonly kind: 'off' }
  | { readonly kind: 'use'; readonly serverPath: string }
  | { readonly kind: 'install' }
  | { readonly kind: 'missing' }

export interface SherpaLookup {
  readonly voice: VoiceSetting
  /** SHERPA_SERVER_PATH; empty when unset */
  readonly explicitPath: string
  /** sherpa_server.py inside a Sherpa_ASR folder next to ClaudeBot */
  readonly siblingPath: string
  readonly exists: (path: string) => boolean
}

export function planSherpa(lookup: SherpaLookup): SherpaPlan {
  if (lookup.voice === 'false') return { kind: 'off' }
  if (lookup.explicitPath) return { kind: 'use', serverPath: lookup.explicitPath }
  if (lookup.exists(lookup.siblingPath)) return { kind: 'use', serverPath: lookup.siblingPath }
  return lookup.voice === 'true' ? { kind: 'install' } : { kind: 'missing' }
}

export const SHERPA_REPO_URL = 'https://github.com/Jeffrey0117/Sherpa_ASR.git'

/** The reply to a voice message that cannot be transcribed, by VOICE setting. */
export function voiceUnavailableMessage(voice: VoiceSetting): string {
  if (voice === 'false') {
    return '🎙️ 語音辨識已關閉（.env 裡是 VOICE=false）。'
  }
  if (voice === 'true') {
    return (
      '🎙️ 語音辨識裝不起來：Sherpa_ASR 沒有下載成功（要有 git 和網路）。\n' +
      `可以手動放到 ClaudeBot 旁邊：git clone ${SHERPA_REPO_URL}，再重啟 bot。`
    )
  }
  return (
    '🎙️ 語音辨識還沒裝。\n' +
    '要用的話：在 .env 加一行 VOICE=true，再重啟 bot。' +
    '它會在 ClaudeBot 旁邊下載 Sherpa_ASR 和語音模型（需要 Python）。'
  )
}

/** One start-up line saying why voice is off, or null when there is nothing to say. */
export function voiceOffNotice(plan: SherpaPlan): string | null {
  if (plan.kind !== 'missing') return null
  return (
    '[voice] off: Sherpa_ASR is not installed. VOICE=true in .env installs it ' +
    '(git clone next to ClaudeBot + speech model download); VOICE=false hides this line.'
  )
}
