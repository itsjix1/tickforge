/** A new API token for `createAccount`: 256 random bits. Whoever has it owns the account. */
export function createToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const text = btoa(String.fromCharCode(...bytes));
  return `tf_${text.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}`;
}
