/**
 * The login password of a bot made with /newbot.
 *
 * The new bot runs under the launcher, which loads the main .env first; the new
 * bot's own file only replaces the keys it names. When the main .env has
 * LOGIN_PASSWORD_HASH (the setup wizard writes one when you pick a password), the
 * new bot inherits it, and /login checks the hash before LOGIN_PASSWORD. So a plain
 * LOGIN_PASSWORD in the new file was never accepted, although /newbot announced it.
 * Writing the hash instead replaces the inherited one.
 */

export interface MainBotPassword {
  /** LOGIN_PASSWORD of the main bot; empty when unset */
  readonly password: string
  /** LOGIN_PASSWORD_HASH of the main bot; empty when unset */
  readonly passwordHash: string
}

export interface NewbotPassword {
  /** Lines for the new bot's env file */
  readonly envLines: readonly string[]
  /** What /newbot shows after "密碼:" (Markdown) */
  readonly shown: string
}

export function planNewbotPassword(
  given: string | undefined,
  main: MainBotPassword,
  hash: (password: string) => string,
): NewbotPassword {
  if (given) return { envLines: [`LOGIN_PASSWORD_HASH=${hash(given)}`], shown: `\`${given}\`` }
  // Inherited as it is: the main bot's password works here too.
  if (main.passwordHash) return { envLines: [], shown: '和主 bot 相同' }
  const password = main.password || 'changeme'
  return { envLines: [`LOGIN_PASSWORD_HASH=${hash(password)}`], shown: `\`${password}\`` }
}
