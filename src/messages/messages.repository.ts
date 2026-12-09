import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { AuthRepository } from '../auth/auth.repository.js';
import { DrizzleService } from '../database/drizzle.service.js';
import {
  conversations,
  customerProfiles,
  messages,
  products,
  vendorProfiles,
} from '../database/schema.js';
import type {
  ConversationRecord,
  ConversationSummaryRecord,
  MessageRecord,
  ParticipantRole,
} from './messages.types.js';

export interface MessagePageQuery {
  after?: Date;
  before?: Date;
  limit: number;
}

/**
 * Persistence for conversations and messages. Uses PostgreSQL through Drizzle
 * when DATABASE_URL is configured, otherwise an in-memory store (dev / tests).
 */
@Injectable()
export class MessagesRepository {
  private readonly memoryConversations = new Map<string, ConversationRecord>();
  private readonly memoryMessages = new Map<string, MessageRecord[]>();

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly authRepo: AuthRepository,
  ) {}

  private get db() {
    return this.drizzle.isEnabled ? this.drizzle.db : null;
  }

  async upsertConversation(
    customerId: string,
    vendorId: string,
    productId: string,
  ): Promise<ConversationRecord> {
    const db = this.db;
    if (!db) {
      const existing = [...this.memoryConversations.values()].find(
        (c) => c.customerId === customerId && c.vendorId === vendorId,
      );
      if (existing) {
        existing.productId = productId;
        return existing;
      }
      const now = new Date();
      const created: ConversationRecord = {
        id: randomUUID(),
        customerId,
        vendorId,
        productId,
        customerLastReadAt: now,
        vendorLastReadAt: null,
        lastMessageAt: now,
        createdAt: now,
      };
      this.memoryConversations.set(created.id, created);
      this.memoryMessages.set(created.id, []);
      return created;
    }

    const [row] = await db
      .insert(conversations)
      .values({ customerId, vendorId, productId, customerLastReadAt: new Date() })
      .onConflictDoUpdate({
        target: [conversations.customerId, conversations.vendorId],
        set: { productId },
      })
      .returning();
    return row!;
  }

  /** Conversations the user takes part in, with both participant ids. */
  async listConversationPairs(
    userId: string,
    role: ParticipantRole,
  ): Promise<Array<{ id: string; customerId: string; vendorId: string }>> {
    const db = this.db;
    if (!db) {
      return [...this.memoryConversations.values()]
        .filter((c) => (role === 'CUSTOMER' ? c.customerId : c.vendorId) === userId)
        .map(({ id, customerId, vendorId }) => ({ id, customerId, vendorId }));
    }
    const own = role === 'CUSTOMER' ? conversations.customerId : conversations.vendorId;
    return db
      .select({
        id: conversations.id,
        customerId: conversations.customerId,
        vendorId: conversations.vendorId,
      })
      .from(conversations)
      .where(eq(own, userId))
      .limit(500);
  }

  async findConversation(id: string): Promise<ConversationRecord | null> {
    const db = this.db;
    if (!db) return this.memoryConversations.get(id) ?? null;

    const [row] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, id));
    return row ?? null;
  }

  async listConversations(
    userId: string,
    role: ParticipantRole,
  ): Promise<ConversationSummaryRecord[]> {
    const db = this.db;
    if (!db) return this.listConversationsInMemory(userId, role);

    const ownColumn =
      role === 'CUSTOMER' ? conversations.customerId : conversations.vendorId;
    const readColumn =
      role === 'CUSTOMER'
        ? conversations.customerLastReadAt
        : conversations.vendorLastReadAt;

    return db
      .select({
        id: conversations.id,
        customerId: conversations.customerId,
        vendorId: conversations.vendorId,
        productId: conversations.productId,
        customerLastReadAt: conversations.customerLastReadAt,
        vendorLastReadAt: conversations.vendorLastReadAt,
        lastMessageAt: conversations.lastMessageAt,
        createdAt: conversations.createdAt,
        customerName: customerProfiles.fullName,
        storeName: vendorProfiles.storeName,
        productName: products.name,
        lastMessageBody: sql<string | null>`(
          select m.body from ${messages} m
          where m.conversation_id = ${conversations.id}
          order by m.created_at desc, m.id desc limit 1)`,
        lastMessageSenderId: sql<string | null>`(
          select m.sender_id from ${messages} m
          where m.conversation_id = ${conversations.id}
          order by m.created_at desc, m.id desc limit 1)`,
        unreadCount: sql<number>`(
          select count(*)::int from ${messages} m
          where m.conversation_id = ${conversations.id}
            and m.sender_id <> ${userId}
            and m.created_at > coalesce(${readColumn}, 'epoch'::timestamptz))`,
      })
      .from(conversations)
      .innerJoin(
        customerProfiles,
        eq(customerProfiles.userId, conversations.customerId),
      )
      .innerJoin(vendorProfiles, eq(vendorProfiles.userId, conversations.vendorId))
      .leftJoin(products, eq(products.id, conversations.productId))
      .where(eq(ownColumn, userId))
      .orderBy(desc(conversations.lastMessageAt))
      .limit(200);
  }

  async listMessages(
    conversationId: string,
    { after, before, limit }: MessagePageQuery,
  ): Promise<MessageRecord[]> {
    const db = this.db;
    if (!db) {
      const all = this.memoryMessages.get(conversationId) ?? [];
      if (after) {
        return all.filter((m) => m.createdAt >= after).slice(0, limit);
      }
      const older = before ? all.filter((m) => m.createdAt < before) : all;
      return older.slice(-limit);
    }

    const filters: SQL[] = [eq(messages.conversationId, conversationId)];
    if (after) {
      filters.push(gte(messages.createdAt, after));
      return db
        .select()
        .from(messages)
        .where(and(...filters))
        .orderBy(asc(messages.createdAt), asc(messages.id))
        .limit(limit);
    }

    if (before) filters.push(lt(messages.createdAt, before));
    const newestFirst = await db
      .select()
      .from(messages)
      .where(and(...filters))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(limit);
    return newestFirst.reverse();
  }

  async insertMessage(
    conversation: ConversationRecord,
    senderId: string,
    senderRole: ParticipantRole,
    body: string,
  ): Promise<MessageRecord> {
    const createdAt = new Date();
    const db = this.db;
    if (!db) {
      const message: MessageRecord = {
        id: randomUUID(),
        conversationId: conversation.id,
        senderId,
        body,
        createdAt,
      };
      this.memoryMessages.get(conversation.id)?.push(message);
      const stored = this.memoryConversations.get(conversation.id);
      if (stored) {
        stored.lastMessageAt = createdAt;
        if (senderRole === 'CUSTOMER') stored.customerLastReadAt = createdAt;
        else stored.vendorLastReadAt = createdAt;
      }
      return message;
    }

    return db.transaction(async (tx) => {
      const [message] = await tx
        .insert(messages)
        .values({ conversationId: conversation.id, senderId, body, createdAt })
        .returning();
      await tx
        .update(conversations)
        .set(
          senderRole === 'CUSTOMER'
            ? { lastMessageAt: createdAt, customerLastReadAt: createdAt }
            : { lastMessageAt: createdAt, vendorLastReadAt: createdAt },
        )
        .where(eq(conversations.id, conversation.id));
      return message!;
    });
  }

  async markRead(conversationId: string, role: ParticipantRole): Promise<Date> {
    const now = new Date();
    const db = this.db;
    if (!db) {
      const stored = this.memoryConversations.get(conversationId);
      if (stored) {
        if (role === 'CUSTOMER') stored.customerLastReadAt = now;
        else stored.vendorLastReadAt = now;
      }
      return now;
    }

    await db
      .update(conversations)
      .set(
        role === 'CUSTOMER'
          ? { customerLastReadAt: now }
          : { vendorLastReadAt: now },
      )
      .where(eq(conversations.id, conversationId));
    return now;
  }

  /** One alert per conversation, ordered by the most recent incoming message. */
  async listNotifications(userId: string, role: ParticipantRole, unreadOnly: boolean, offset: number) {
    const pageSize = 25;
    const customer = role === 'CUSTOMER';
    const db = this.db;
    if (!db) {
      const alerts = [];
      for (const thread of this.memoryConversations.values()) {
        if ((customer ? thread.customerId : thread.vendorId) !== userId) continue;
        const latest = this.memoryMessages.get(thread.id)?.findLast(m => m.senderId !== userId);
        if (!latest) continue;
        const readAt = customer ? thread.customerLastReadAt : thread.vendorLastReadAt;
        const unread = !readAt || latest.createdAt > readAt;
        if (unreadOnly && !unread) continue;
        const sender = await this.authRepo.findUserById(latest.senderId);
        const name = customer ? sender?.vendorProfile?.storeName : sender?.customerProfile?.fullName;
        alerts.push({ conversationId: thread.id, sender: name ?? (customer ? 'Store' : 'Customer'),
          preview: latest.body.slice(0, 160), createdAt: latest.createdAt, unread });
      }
      alerts.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.conversationId.localeCompare(a.conversationId));
      return { items: alerts.slice(offset, offset + pageSize), hasMore: alerts.length > offset + pageSize };
    }

    const latest = db.select({ body: messages.body, createdAt: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.conversationId, conversations.id), ne(messages.senderId, userId)))
      .orderBy(desc(messages.createdAt), desc(messages.id)).limit(1).as('incoming');
    const readAt = customer ? conversations.customerLastReadAt : conversations.vendorLastReadAt;
    const unread = sql<boolean>`${latest.createdAt} > coalesce(${readAt}, 'epoch'::timestamptz)`;
    const rows = await db.select({
      conversationId: conversations.id,
      sender: customer ? vendorProfiles.storeName : customerProfiles.fullName,
      preview: sql<string>`left(${latest.body}, 160)`,
      createdAt: latest.createdAt,
      unread,
    }).from(conversations)
      .innerJoinLateral(latest, sql`true`)
      .innerJoin(customerProfiles, eq(customerProfiles.userId, conversations.customerId))
      .innerJoin(vendorProfiles, eq(vendorProfiles.userId, conversations.vendorId))
      .where(and(eq(customer ? conversations.customerId : conversations.vendorId, userId), unreadOnly ? unread : undefined))
      .orderBy(desc(latest.createdAt), desc(conversations.id))
      .offset(offset).limit(pageSize + 1);
    return { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
  }

  async countUnread(userId: string, role: ParticipantRole): Promise<number> {
    const db = this.db;
    if (!db) {
      const summaries = await this.listConversationsInMemory(userId, role);
      return summaries.reduce((sum, c) => sum + c.unreadCount, 0);
    }

    const ownColumn =
      role === 'CUSTOMER' ? conversations.customerId : conversations.vendorId;
    const readColumn =
      role === 'CUSTOMER'
        ? conversations.customerLastReadAt
        : conversations.vendorLastReadAt;

    const [row] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(
        and(
          eq(ownColumn, userId),
          sql`${messages.senderId} <> ${userId}`,
          or(
            sql`${readColumn} is null`,
            sql`${messages.createdAt} > ${readColumn}`,
          ),
        ),
      );
    return row?.total ?? 0;
  }

  private async listConversationsInMemory(
    userId: string,
    role: ParticipantRole,
  ): Promise<ConversationSummaryRecord[]> {
    const own = [...this.memoryConversations.values()].filter((c) =>
      role === 'CUSTOMER' ? c.customerId === userId : c.vendorId === userId,
    );

    const summaries = await Promise.all(
      own.map(async (c) => {
        const [customer, vendor] = await Promise.all([
          this.authRepo.findUserById(c.customerId),
          this.authRepo.findUserById(c.vendorId),
        ]);
        const thread = this.memoryMessages.get(c.id) ?? [];
        const last = thread.at(-1) ?? null;
        const readAt =
          role === 'CUSTOMER' ? c.customerLastReadAt : c.vendorLastReadAt;
        return {
          ...c,
          customerName: customer?.customerProfile?.fullName ?? 'Customer',
          storeName: vendor?.vendorProfile?.storeName ?? 'Store',
          productName: null,
          lastMessageBody: last?.body ?? null,
          lastMessageSenderId: last?.senderId ?? null,
          unreadCount: thread.filter(
            (m) => m.senderId !== userId && (!readAt || m.createdAt > readAt),
          ).length,
        };
      }),
    );

    return summaries.sort(
      (a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime(),
    );
  }
}
