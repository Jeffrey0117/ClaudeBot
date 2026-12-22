import type { QueueItem } from '../../types/index.js'
import { getPluginModule } from '../../plugins/loader.js'

/**
 * Replace a remote item's pre-reserved quota with the turns it actually used
 * (0 releases the reservation). Call only for `project.name === 'remote'`.
 */
export async function settleRemoteQuota(item: QueueItem, turns: number): Promise<void> {
  // License settle (shared pool across devices)
  const { getVirtualChatLicenseKey } = await import('../../remote/virtual-chat-store.js')
  const licKey = getVirtualChatLicenseKey(item.chatId)
  if (licKey) {
    const { settleLicense } = await import('../../remote/license-store.js')
    settleLicense(licKey, turns)
    return
  }
  // Allot settle (legacy remote quota)
  const allotMod = getPluginModule('allot') as Record<string, unknown> | undefined
  if (allotMod?.settle) {
    (allotMod.settle as (c: number, t: number | undefined, turns: number) => void)(
      item.chatId, item.threadId, turns,
    )
  }
}
