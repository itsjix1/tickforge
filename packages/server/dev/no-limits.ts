/** For tests and measurements, in which one address plays all clients. */
export const NO_LIMITS = {
  RATE_LIMIT_REQUESTS_PER_IP: '0',
  RATE_LIMIT_REQUESTS_PER_ACCOUNT: '0',
  RATE_LIMIT_NEW_ACCOUNTS_PER_IP: '0',
  RATE_LIMIT_NEW_CONNECTIONS_PER_IP: '0',
  STREAM_MAX_CONNECTIONS_PER_IP: '0',
} as const;
