import { Injectable, Logger } from '@nestjs/common';
import type { Namespace } from 'socket.io';
import type { MessageView, PresenceView } from './messages.types.js';

/** Wait this long after the last tab closes before announcing "offline" (reloads, flaky networks). */
const offlineGraceMs = () => Number(process.env.PRESENCE_OFFLINE_GRACE_MS) || 5_000;

export const userRoom = (userId: string) => `user:${userId}`;

/** Server → client events. */
export interface ServerToClientEvents {
  'message:new': (payload: { conversationId: string; message: MessageView }) => void;
  'conversation:read': (payload: { conversationId: string; readAt: string; byMe: boolean }) => void;
  typing: (payload: { conversationId: string }) => void;
  presence: (payload: { conversationId: string } & PresenceView) => void;
}

/** Client → server events. */
export interface ClientToServerEvents {
  typing: (payload: { conversationId: string }) => void;
}

/**
 * Pushes messaging events to connected users. Every user's sockets join a
 * private room `user:<id>`, so events only ever reach the two participants.
 *
 * Rooms live in this process's memory: when running several API instances,
 * add the Socket.IO Redis adapter so events reach users on other instances.
 */
@Injectable()
export class MessagesRealtime {
  private readonly logger = new Logger(MessagesRealtime.name);
  private server: Namespace<ClientToServerEvents, ServerToClientEvents> | null = null;
  private readonly connections = new Map<string, number>();
  private readonly lastSeen = new Map<string, Date>();
  private readonly offlineTimers = new Map<string, ReturnType<typeof setTimeout>>();

  attach(server: Namespace<ClientToServerEvents, ServerToClientEvents>): void {
    this.server = server;
  }

  /** Records a new socket. Returns true when the user just came online. */
  userConnected(userId: string): boolean {
    const pending = this.offlineTimers.get(userId);
    if (pending) {
      // Reconnected within the grace period: they never went offline.
      clearTimeout(pending);
      this.offlineTimers.delete(userId);
    }
    const count = (this.connections.get(userId) ?? 0) + 1;
    this.connections.set(userId, count);
    return count === 1 && !pending;
  }

  /** Records a closed socket; calls `onOffline` once the user's last tab is gone. */
  userDisconnected(userId: string, onOffline: () => void): void {
    const count = (this.connections.get(userId) ?? 1) - 1;
    if (count > 0) {
      this.connections.set(userId, count);
      return;
    }
    this.connections.delete(userId);
    this.lastSeen.set(userId, new Date());
    const timer = setTimeout(() => {
      this.offlineTimers.delete(userId);
      if (!this.connections.has(userId)) onOffline();
    }, offlineGraceMs());
    timer.unref?.();
    this.offlineTimers.set(userId, timer);
  }

  presenceOf(userId: string): PresenceView {
    const online = this.connections.has(userId) || this.offlineTimers.has(userId);
    return {
      online,
      lastSeenAt: online ? null : (this.lastSeen.get(userId)?.toISOString() ?? null),
    };
  }

  presenceChanged(recipientId: string, conversationId: string, presence: PresenceView): void {
    this.emit(recipientId, 'presence', { conversationId, ...presence });
  }

  messageCreated(
    conversationId: string,
    senderId: string,
    recipientId: string,
    message: Omit<MessageView, 'fromMe'>,
  ): void {
    // `fromMe` is relative to the viewer, so each side gets its own copy.
    this.emit(senderId, 'message:new', {
      conversationId,
      message: { ...message, fromMe: true },
    });
    this.emit(recipientId, 'message:new', {
      conversationId,
      message: { ...message, fromMe: false },
    });
  }

  conversationRead(conversationId: string, readerId: string, counterpartId: string, readAt: string): void {
    // The counterpart sees the read receipt; the reader's other tabs clear badges.
    this.emit(counterpartId, 'conversation:read', { conversationId, readAt, byMe: false });
    this.emit(readerId, 'conversation:read', { conversationId, readAt, byMe: true });
  }

  typing(conversationId: string, recipientId: string): void {
    this.emit(recipientId, 'typing', { conversationId });
  }

  private emit<E extends keyof ServerToClientEvents>(
    userId: string,
    event: E,
    ...args: Parameters<ServerToClientEvents[E]>
  ): void {
    if (!this.server) return;
    try {
      this.server.to(userRoom(userId)).emit(event, ...args);
    } catch (error) {
      // Realtime is best-effort; the REST API and polling fallback stay correct.
      this.logger.warn(`Failed to emit ${String(event)}: ${String(error)}`);
    }
  }
}
