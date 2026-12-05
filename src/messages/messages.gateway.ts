import { Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { verifyAccessToken } from '../auth/access-token.js';
import type { AccessTokenPayload } from '../auth/auth.types.js';
import { allowedOrigins } from '../security/security.config.js';
import {
  type ClientToServerEvents,
  MessagesRealtime,
  type ServerToClientEvents,
  userRoom,
} from './messages.realtime.js';
import { MessagesService } from './messages.service.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPING_INTERVAL_MS = 2_000;
const PARTICIPANT_CACHE_MS = 60_000;

interface SocketData {
  user: AccessTokenPayload;
  expiryTimer?: ReturnType<typeof setTimeout>;
  lastTyping: Map<string, number>;
  counterparts: Map<string, { id: string | null; at: number }>;
}

type ChatSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

const isAllowedOrigin = (origin: string | undefined) =>
  !origin || allowedOrigins().includes(origin.replace(/\/+$/, ''));

/**
 * Real-time channel for messaging at `/messages` (Socket.IO namespace).
 *
 * - Handshake must come from an allowed origin and carry a valid access token
 *   (`auth: { token }`); otherwise the connection is refused.
 * - Each socket joins only its own user room, so it can never receive another
 *   user's events. Sending still goes through the REST API (validation, rate
 *   limits); the server pushes the result here.
 * - Sockets are disconnected when their access token expires; the client
 *   refreshes the token and reconnects.
 */
@WebSocketGateway({
  namespace: '/messages',
  cors: {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) =>
      callback(null, isAllowedOrigin(origin)),
    credentials: true,
  },
  maxHttpBufferSize: 4_096,
  // Detect dead connections (sleeping laptops, lost networks) within ~20s so
  // "Active now" doesn't linger.
  pingInterval: 10_000,
  pingTimeout: 10_000,
})
export class MessagesGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(MessagesGateway.name);

  constructor(
    private readonly realtime: MessagesRealtime,
    private readonly messages: MessagesService,
  ) {}

  afterInit(namespace: Namespace<ClientToServerEvents, ServerToClientEvents>): void {
    this.realtime.attach(namespace);

    namespace.use((socket, next) => {
      // WebSocket upgrades are not covered by CORS, so check Origin explicitly.
      if (!isAllowedOrigin(socket.handshake.headers.origin)) {
        return next(new Error('origin_not_allowed'));
      }
      try {
        const user = verifyAccessToken((socket.handshake.auth as { token?: unknown })?.token);
        if (user.role !== 'CUSTOMER' && !(user.role === 'VENDOR' && user.vendorStatus === 'ACTIVE')) {
          return next(new Error('forbidden'));
        }
        const data = socket.data as SocketData;
        data.user = user;
        data.lastTyping = new Map();
        data.counterparts = new Map();
        if (user.exp) {
          const msLeft = user.exp * 1000 - Date.now();
          data.expiryTimer = setTimeout(() => socket.disconnect(true), Math.max(0, msLeft));
        }
        return next();
      } catch {
        return next(new Error('unauthorized'));
      }
    });
  }

  async handleConnection(socket: ChatSocket): Promise<void> {
    const user = socket.data.user;
    if (!user) {
      socket.disconnect(true);
      return;
    }
    await socket.join(userRoom(user.sub));
    if (this.realtime.userConnected(user.sub)) {
      void this.messages.publishPresence(user, true).catch((error: unknown) =>
        this.logger.debug(`presence (online) failed: ${String(error)}`),
      );
    }
  }

  handleDisconnect(socket: ChatSocket): void {
    if (socket.data.expiryTimer) clearTimeout(socket.data.expiryTimer);
    const user = socket.data.user;
    if (!user) return;
    this.realtime.userDisconnected(user.sub, () => {
      void this.messages.publishPresence(user, false).catch((error: unknown) =>
        this.logger.debug(`presence (offline) failed: ${String(error)}`),
      );
    });
  }

  @SubscribeMessage('typing')
  async onTyping(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody() body: unknown,
  ): Promise<void> {
    const conversationId = (body as { conversationId?: unknown })?.conversationId;
    if (typeof conversationId !== 'string' || !UUID_RE.test(conversationId)) return;

    const data = socket.data;
    const now = Date.now();
    if (now - (data.lastTyping.get(conversationId) ?? 0) < TYPING_INTERVAL_MS) return;
    data.lastTyping.set(conversationId, now);
    if (data.lastTyping.size > 200) data.lastTyping.clear();

    let cached = data.counterparts.get(conversationId);
    if (!cached || now - cached.at > PARTICIPANT_CACHE_MS) {
      try {
        cached = { id: await this.messages.counterpartOf(data.user, conversationId), at: now };
      } catch (error) {
        this.logger.debug(`typing lookup failed: ${String(error)}`);
        cached = { id: null, at: now };
      }
      data.counterparts.set(conversationId, cached);
      if (data.counterparts.size > 200) data.counterparts.clear();
    }

    if (cached.id) this.realtime.typing(conversationId, cached.id);
  }
}
