import { createHmac } from 'node:crypto';

/**
 * API token of one bot. The same secret and name always give the same token, so the
 * bots find their accounts again without storing anything. Nobody can compute a token
 * without the secret, nor the secret or another token from a token.
 *
 * A market that knows the tokens could use them at another one with the same secret,
 * so every market needs a secret of its own.
 */
export function botToken(secret: string, name: string): string {
  const digest = createHmac('sha256', secret).update(`tickforge bot ${name}`).digest('base64url');
  return `tf_${digest}`;
}
