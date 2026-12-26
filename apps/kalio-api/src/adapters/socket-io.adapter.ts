import { Logger } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { ServerOptions } from 'socket.io';
import { refuseForeignRequest } from '../common/request-origin-policy';
import { resolveCorsOrigins } from '../cors-origins';

/**
 * Custom Socket.IO adapter.
 *
 * Refuses handshakes from other websites on both transports: browsers do not apply CORS to WebSocket, so the
 * server has to check the Origin itself (docs/spec/request-origin-policy.md).
 *
 * It also enables connection state recovery.
 * When a client disconnects briefly (e.g. hot-reload, network hiccup), the server
 * stores missed events for up to maxDisconnectionDuration and replays them on
 * reconnect — the client's `socket.recovered` flag will be `true` and no manual
 * state reset is needed on the frontend.
 */
export class SocketIoAdapter extends IoAdapter {
  private readonly logger = new Logger(SocketIoAdapter.name);

  createIOServer(port: number, options?: ServerOptions): ReturnType<IoAdapter['createIOServer']> {
    const serverOptions: Partial<ServerOptions> = {
      ...options,
      cors: { origin: resolveCorsOrigins(process.env['CORS_ORIGIN']) },
      allowRequest: (request, callback) => {
        const refusal = refuseForeignRequest(request, { stateful: true });
        if (refusal) this.logger.warn(`Refused a socket: ${refusal} (host=${String(request.headers.host).slice(0, 120)}, origin=${String(request.headers.origin).slice(0, 120)})`);
        callback(refusal, !refusal);
      },
      connectionStateRecovery: {
        // Store missed packets for up to 30 s — covers typical HMR restart time
        maxDisconnectionDuration: 30_000,
        skipMiddlewares: true,
      },
    };
    return super.createIOServer(port, serverOptions as ServerOptions);
  }
}
