import type { Config } from './config.ts';
import { createApp, registerRoutes, type LogStream } from './http/app.ts';
import { loadWebApp, registerWebApp } from './http/web-app.ts';
import { ClientLimits } from './limits.ts';
import { Sequencer, type AppliedCommand, type StateListener } from './sequencer.ts';
import { StreamServer } from './stream/stream-server.ts';
import { hashToken } from './tokens.ts';

const IDLE_CHECK_MS = 25;

export interface RunningServer {
  readonly url: string;
  /** False if the web interface has not been built. */
  readonly hasWebApp: boolean;
  /** Finishes accepted commands, answers their requests and disconnects. */
  close(): Promise<void>;
}

export interface ServerHooks {
  readonly onFatal: (error: unknown) => void;
  /** Receives the log instead of standard output. */
  readonly logStream?: LogStream;
  /** Sees every applied batch before it is published. Used for measurements. */
  readonly onApplied?: StateListener['onApplied'];
}

/** Rebuilds the state from the log, then starts to listen. */
export async function startServer(config: Config, hooks: ServerHooks): Promise<RunningServer> {
  const webApp = await loadWebApp(config.webRoot);
  const app = createApp(config.logLevel, hooks.logStream);
  const limits = new ClientLimits(config.limits);
  let sequencer: Sequencer | null = null;
  const stream = new StreamServer(
    app.server,
    config.stream,
    limits,
    {
      findAccountId: (token) => sequencer?.state.findAccountId(hashToken(token)) ?? null,
      season: () => {
        if (sequencer === null) {
          throw new Error('Connections are accepted only when there is a state');
        }
        return sequencer.season;
      },
    },
  );
  const { feed } = stream;
  const { onApplied } = hooks;
  const listener: StateListener =
    onApplied === undefined
      ? feed
      : {
          onReady: (state) => {
            feed.onReady(state);
          },
          onApplied: (commands: readonly AppliedCommand[], committedAt) => {
            onApplied(commands, committedAt);
            feed.onApplied(commands);
          },
          onLost: () => {
            feed.onLost();
          },
        };
  let running: Sequencer;
  try {
    running = await Sequencer.start({
      ...config,
      listener,
      logger: app.log,
      onFatal: (error) => {
        app.log.fatal({ err: error }, 'The state cannot be trusted');
        hooks.onFatal(error);
      },
    });
  } catch (error) {
    await stream.close();
    throw error;
  }
  sequencer = running;

  let url: string;
  try {
    registerRoutes(app, running, limits, config);
    registerWebApp(app, webApp);
    url = await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    await stream.close();
    await running.close();
    throw error;
  }
  app.log.info({ url }, 'Ready');

  return {
    url,
    hasWebApp: webApp.length > 0,
    async close() {
      running.stopAccepting();
      // Keep-alive connections become idle only after their last response.
      const closeIdle = setInterval(() => {
        app.server.closeIdleConnections();
      }, IDLE_CHECK_MS);
      try {
        const closed = app.close();
        // Clients still receive the results of the last commands.
        await running.drained();
        await new Promise((resolve) => setImmediate(resolve));
        await stream.close();
        await closed;
      } finally {
        clearInterval(closeIdle);
        await running.close();
      }
      app.log.info('Stopped');
    },
  };
}
