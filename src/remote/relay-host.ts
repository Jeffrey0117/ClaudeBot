/**
 * Which address the relay listens on.
 *
 * The relay used to listen on every network interface whether or not anything
 * outside this computer was meant to reach it: a fresh install opened port 9877
 * to the LAN, and Windows asked about the firewall on the first run. What talks
 * to it from this computer (the MCP proxy, the bot's own tool calls, the
 * userscript bridge, generated pages opened here) works over loopback, so
 * loopback is the default until a setting says other machines will connect.
 */

export interface RelayReach {
  /** RELAY_HOST; empty when unset */
  readonly relayHost: string
  readonly remoteEnabled: boolean
  readonly remoteChatIds: readonly number[]
  readonly relayTunnel: boolean
  readonly relayPublicUrl: string
}

const LOOPBACK_HOST = '127.0.0.1'

/** undefined = every interface (Node's default for listen without a host). */
export function relayListenHost(reach: RelayReach): string | undefined {
  if (reach.relayHost) return reach.relayHost
  const othersConnect =
    reach.remoteEnabled ||
    reach.remoteChatIds.length > 0 ||
    reach.relayTunnel ||
    reach.relayPublicUrl !== ''
  return othersConnect ? undefined : LOOPBACK_HOST
}

/** Only this computer can connect. */
export function isLoopbackOnly(host: string | undefined): boolean {
  return host === LOOPBACK_HOST || host === 'localhost' || host === '::1'
}

/** The start-up line, saying who can reach it. */
export function relayListeningLine(port: number, host: string | undefined): string {
  if (host === undefined) return `[relay] Server listening on port ${port} (all network interfaces)`
  if (isLoopbackOnly(host)) {
    return (
      `[relay] Server listening on ${host}:${port} — this computer only. ` +
      'Set REMOTE_ENABLED=true (or RELAY_HOST) to pair other machines.'
    )
  }
  return `[relay] Server listening on ${host}:${port}`
}
