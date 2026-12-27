import type { Config } from './config.ts';
import { createApp, registerRoutes, type LogStream } from './http/app.ts';
import { Sequencer } from './sequencer.ts';

const IDLE_CHECK_MS = 25;

export interface RunningServer {
  readonly url: string;
  /** Finishes accepted commands, answers their requests and disconnects. */
  close(): Promise<void>;
}

export interface ServerHooks {
  readonly onFatal: (error: unknown) => void;
  /** Receives the log instead of standard output. */
  readonly logStream?: LogStream;
}

/** Rebuilds the state from the log, then starts to listen. */
export async function startServer(config: Config, hooks: ServerHooks): Promise<RunningServer> {
  const app = createApp(config.logLevel, hooks.logStream);
  const sequencer = await Sequencer.start({
    ...config,
    logger: app.log,
    onFatal: (error) => {
      app.log.fatal({ err: error }, 'The state cannot be trusted');
      hooks.onFatal(error);
    },
  });

  let url: string;
  try {
    registerRoutes(app, sequencer, config);
    url = await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    await sequencer.close();
    throw error;
  }
  app.log.info({ url }, 'Ready');

  return {
    url,
    async close() {
      sequencer.stopAccepting();
      // Keep-alive connections become idle only after their last response.
      const closeIdle = setInterval(() => {
        app.server.closeIdleConnections();
      }, IDLE_CHECK_MS);
      try {
        await app.close();
      } finally {
        clearInterval(closeIdle);
        await sequencer.close();
      }
      app.log.info('Stopped');
    },
  };
}
