import { fileURLToPath } from 'node:url';
import { loadConfig } from '@tickforge/bots';
import { exitWithError, run } from '@tickforge/server/run';
import { BotProcess } from './bot-process.ts';

try {
  // A bad setting must end the start at once instead of crashing the bots again and again.
  loadConfig(process.env);
} catch (error) {
  exitWithError(error);
}

await run(
  new BotProcess({
    program: fileURLToPath(import.meta.resolve('@tickforge/bots/main')),
    nodeOptions: process.execArgv,
    env: process.env,
    log: (message) => {
      console.log(`[host] ${message}`);
    },
  }),
);
