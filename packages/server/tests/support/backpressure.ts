import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const ACCEPTED = 'net.server.socket';
const PONG = Buffer.concat([Buffer.from([0x8a, 125]), Buffer.alloc(125)]);
/** Less than any buffer limit in the tests, so that filling never exceeds it. */
const PONGS = Buffer.concat(Array.from({ length: 64 }, () => PONG));

/** Opens one connection and also returns the server's end of it. */
export async function withAcceptedSocket<Client>(
  open: () => Promise<Client>,
): Promise<[Client, Socket]> {
  const sockets: Socket[] = [];
  const onSocket = (message: unknown) => {
    sockets.push((message as { socket: Socket }).socket);
  };
  subscribe(ACCEPTED, onSocket);
  try {
    const client = await open();
    const [socket] = sockets;
    if (socket === undefined || sockets.length > 1) {
      throw new Error(`Expected one new connection, not ${sockets.length}`);
    }
    return [client, socket];
  } finally {
    unsubscribe(ACCEPTED, onSocket);
  }
}

/**
 * Writes to a WebSocket whose client has stopped reading until the operating
 * system takes no more. Its buffers hold a few hundred kilobytes on Windows and
 * several megabytes on Linux. Clients ignore pongs that they did not ask for.
 */
export async function fillSystemBuffers(socket: Socket): Promise<void> {
  const isFlushed = async () => {
    for (let attempt = 0; attempt < 20 && socket.writableLength > 0; attempt += 1) {
      await sleep(10);
    }
    return socket.writableLength === 0;
  };
  do {
    socket.write(PONGS);
  } while (await isFlushed());
}
