import { once } from 'node:events';
import { connect, createServer, type Socket } from 'node:net';
import { onTestFinished } from 'vitest';

interface Link {
  readonly client: Socket;
  readonly upstream: Socket;
  held: 'nothing' | 'requests' | 'responses';
  readonly buffer: Buffer[];
}

interface Control {
  refusing: boolean;
  isForwarded: (direction: 'request' | 'response', data: Buffer) => boolean;
}

/**
 * Sits between a server and PostgreSQL to produce network failures at exact
 * points. Holding affects the connections that exist at that moment.
 */
export class DatabaseProxy {
  /**
   * Sees everything before it is forwarded. If it returns false, that part is lost.
   */
  onData: ((direction: 'request' | 'response', data: Buffer) => boolean) | null = null;
  readonly url: string;
  readonly #links: Set<Link>;
  readonly #control: Control;

  private constructor(url: string, links: Set<Link>, control: Control) {
    this.url = url;
    this.#links = links;
    this.#control = control;
    control.isForwarded = (direction, data) => this.onData?.(direction, data) ?? true;
  }

  static async start(databaseUrl: string): Promise<DatabaseProxy> {
    const target = new URL(databaseUrl);
    const links = new Set<Link>();
    const control: Control = { refusing: false, isForwarded: () => true };

    const server = createServer((client) => {
      if (control.refusing) {
        client.destroy();
        return;
      }
      const upstream = connect(Number(target.port), target.hostname);
      const link: Link = { client, upstream, held: 'nothing', buffer: [] };
      links.add(link);
      const forward = (from: Socket, to: Socket, direction: Link['held']) => {
        from.on('data', (chunk) => {
          const kind = direction === 'requests' ? 'request' : 'response';
          if (!control.isForwarded(kind, chunk as Buffer)) {
            return;
          }
          if (link.held === direction) {
            link.buffer.push(Buffer.from(chunk as Buffer));
          } else {
            to.write(chunk);
          }
        });
        from.on('error', () => undefined);
        from.on('close', () => {
          links.delete(link);
          to.destroy();
        });
      };
      forward(client, upstream, 'requests');
      forward(upstream, client, 'responses');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Proxy has no port');
    }
    const url = new URL(databaseUrl);
    url.port = String(address.port);
    const proxy = new DatabaseProxy(url.href, links, control);
    onTestFinished(() => {
      proxy.cut();
      server.close();
    });
    return proxy;
  }

  /** PostgreSQL still receives statements, but its answers do not arrive. */
  holdResponses(): void {
    for (const link of this.#links) {
      link.held = 'responses';
    }
  }

  /** Statements no longer reach PostgreSQL. */
  holdRequests(): void {
    for (const link of this.#links) {
      link.held = 'requests';
    }
  }

  /** Delivers everything that was held and forwards normally again. */
  release(): void {
    for (const link of this.#links) {
      const target = link.held === 'requests' ? link.upstream : link.client;
      link.held = 'nothing';
      for (const chunk of link.buffer.splice(0)) {
        target.write(chunk);
      }
    }
  }

  /** Breaks every connection. Whatever was held is lost. */
  cut(): void {
    for (const { client, upstream } of this.#links) {
      client.destroy();
      upstream.destroy();
    }
  }

  refuseConnections(refusing: boolean): void {
    this.#control.refusing = refusing;
  }
}
