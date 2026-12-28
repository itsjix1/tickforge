import { checkClientAddress } from './check-client-address.ts';

const [url = ''] = process.argv.slice(2);
if (!/^https?:\/\//.test(url) || !URL.canParse(url)) {
  console.error('Usage: npm run check:address -- https://your-service.example');
  process.exit(2);
}
try {
  const isGood = await checkClientAddress(url, (line) => {
    console.log(line);
  });
  console.log(isGood ? '\nClients cannot choose their address.' : '\nThe settings are not safe.');
  process.exitCode = isGood ? 0 : 1;
} catch (error) {
  console.error(`Could not finish: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
