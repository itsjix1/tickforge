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

/**
 * Listens at once, so that visitors get the page while the state is rebuilt. Until
 * then the API answers with 503. Resolves when commands are accepted.
 */
export async function startServer(config: Config, hooks: ServerHooks): Promise<RunningServer> {
  const webApp = await loadWebApp(config.webRoot, config.publicUrl);
  const app = createApp(config.logLevel, hooks.logStream);
  const limits = new ClientLimits(config.limits);
  const stream = new StreamServer(
    app.server,
    config.stream,
    limits,
    {
      findAccountId: (token) => sequencer.state.findAccountId(hashToken(token)),
      season: () => sequencer.season,
    },
  );
  const { feed } = stream;
  const listener: StateListener = {
    onReady: (state) => {
      feed.onReady(state);
    },
    onApplied: (commands: readonly AppliedCommand[], committedAt) => {
      hooks.onApplied?.(commands, committedAt);
      feed.onApplied(commands);
    },
    onLost: () => {
      feed.onLost();
    },
    onWaking: (isWaking) => {
      stream.setWaking(isWaking);
    },
  };
  const sequencer = new Sequencer({
    ...config,
    listener,
    logger: app.log,
    onFatal: (error) => {
      app.log.fatal({ err: error }, 'The state cannot be trusted');
      hooks.onFatal(error);
    },
  });

  let url: string;
  try {
    registerRoutes(app, sequencer, limits, () => feed.isReady, config);
    registerWebApp(app, webApp);
    url = await app.listen({ host: config.host, port: config.port });
    app.log.info({ url }, 'Listening');
    await sequencer.start();
  } catch (error) {
    await stream.close();
    app.server.closeAllConnections();
    await app.close();
    throw error;
  }
  app.log.info({ url }, 'Ready');

  return {
    url,
    hasWebApp: webApp.length > 0,
    async close() {
      sequencer.stopAccepting();
      // Keep-alive connections become idle only after their last response.
      const closeIdle = setInterval(() => {
        app.server.closeIdleConnections();
      }, IDLE_CHECK_MS);
      try {
        const closed = app.close();
        // Clients still receive the results of the last commands.
        await sequencer.drained();
        await new Promise((resolve) => setImmediate(resolve));
        await stream.close();
        await closed;
      } finally {
        clearInterval(closeIdle);
        await sequencer.close();
      }
      app.log.info('Stopped');
    },
  };
}
