import { Bots } from './bots.ts';
import { loadConfig } from './config.ts';

const log = (message: string) => {
  console.log(`[bots] ${message}`);
};

try {
  const bots = new Bots(loadConfig(process.env), { log });
  let isStopping = false;
  const stop = () => {
    if (isStopping) {
      return;
    }
    isStopping = true;
    log('Stopping: cancelling all orders');
    void bots.stop().then((isClean) => {
      log(isClean ? 'Stopped' : 'Stopped, but some orders could not be cancelled');
      process.exit(isClean ? 0 : 1);
    });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  // A parent process asks with a message. If it is gone, nobody else will.
  process.on('message', (message) => {
    if (message === 'stop') {
      stop();
    }
  });
  process.on('disconnect', stop);
  bots.start();
} catch (error) {
  console.error(`Fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
