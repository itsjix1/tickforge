import { createHash, randomBytes } from 'node:crypto';

/** 256 random bits, so a fast hash is enough to protect the stored value. */
export function createToken(): string {
  return `tf_${randomBytes(32).toString('base64url')}`;
}

/**
 * True for a token of the form that `createToken` gives. Clients may bring their own,
 * and only they can know whether it is random.
 */
export const isToken = (text: string) => /^tf_[\w-]{43}$/.test(text);

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
