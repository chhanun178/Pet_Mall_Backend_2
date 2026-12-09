import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthRepository } from '../auth/auth.repository.js';
import type { AccessTokenPayload } from '../auth/auth.types.js';
import { ProductsService } from '../products/products.service.js';
import type {
  MessageQueryDto,
  SendMessageDto,
  StartConversationDto,
} from './messages.dto.js';
import { MessagesRealtime } from './messages.realtime.js';
import { MessagesRepository } from './messages.repository.js';
import type {
  ConversationRecord,
  ConversationSummaryRecord,
  ConversationView,
  MessageRecord,
  MessageView,
  ParticipantRole,
} from './messages.types.js';

const DEFAULT_PAGE_SIZE = 50;

@Injectable()
export class MessagesService {
  constructor(
    private readonly repo: MessagesRepository,
    private readonly authRepo: AuthRepository,
    private readonly products: ProductsService,
    private readonly realtime: MessagesRealtime,
  ) {}

  async startConversation(
    actor: AccessTokenPayload,
    dto: StartConversationDto,
  ): Promise<ConversationView> {
    if (actor.role !== 'CUSTOMER') {
      throw new ForbiddenException('Only customers can start a conversation.');
    }
    await this.requireActiveParticipant(actor.sub, 'CUSTOMER');

    const seller = await this.products.findPublicSeller(dto.productId);
    if (!seller) {
      throw new NotFoundException('This listing is not available for messages.');
    }

    const conversation = await this.repo.upsertConversation(
      actor.sub,
      seller.vendorId,
      seller.productId,
    );

    if (dto.body) {
      const message = await this.repo.insertMessage(
        conversation,
        actor.sub,
        'CUSTOMER',
        dto.body,
      );
      this.publishMessage(conversation, actor.sub, message);
    }

    const summary = (await this.repo.listConversations(actor.sub, 'CUSTOMER')).find(
      (c) => c.id === conversation.id,
    );
    if (!summary) throw new NotFoundException('Conversation not found.');
    return this.toConversationView(summary, actor.sub, 'CUSTOMER');
  }

  async listConversations(actor: AccessTokenPayload): Promise<ConversationView[]> {
    const role = this.participantRole(actor);
    const rows = await this.repo.listConversations(actor.sub, role);
    return rows
      // Vendors only see threads once the customer has actually written.
      .filter((row) => role === 'CUSTOMER' || row.lastMessageBody !== null)
      .map((row) => this.toConversationView(row, actor.sub, role));
  }

  async listMessages(
    actor: AccessTokenPayload,
    conversationId: string,
    query: MessageQueryDto,
  ): Promise<{ messages: MessageView[]; counterpartLastReadAt: string | null }> {
    const role = this.participantRole(actor);
    const conversation = await this.requireParticipant(actor, conversationId, role);
    const rows = await this.repo.listMessages(conversationId, {
      after: query.after ? new Date(query.after) : undefined,
      before: query.before ? new Date(query.before) : undefined,
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
    });
    const counterpartReadAt =
      role === 'CUSTOMER'
        ? conversation.vendorLastReadAt
        : conversation.customerLastReadAt;
    return {
      messages: rows.map((m) => this.toMessageView(m, actor.sub)),
      counterpartLastReadAt: counterpartReadAt?.toISOString() ?? null,
    };
  }

  async sendMessage(
    actor: AccessTokenPayload,
    conversationId: string,
    dto: SendMessageDto,
  ): Promise<MessageView> {
    const role = this.participantRole(actor);
    const conversation = await this.requireParticipant(actor, conversationId, role);

    // Tokens live for 15 minutes; re-check that both sides can still trade.
    await this.requireActiveParticipant(actor.sub, role);
    const counterpartId =
      role === 'CUSTOMER' ? conversation.vendorId : conversation.customerId;
    const counterpartRole: ParticipantRole =
      role === 'CUSTOMER' ? 'VENDOR' : 'CUSTOMER';
    if (!(await this.isActiveParticipant(counterpartId, counterpartRole))) {
      throw new ForbiddenException(
        role === 'CUSTOMER'
          ? 'This seller is not accepting messages right now.'
          : 'This customer account is no longer active.',
      );
    }

    const message = await this.repo.insertMessage(
      conversation,
      actor.sub,
      role,
      dto.body,
    );
    this.publishMessage(conversation, actor.sub, message);
    return this.toMessageView(message, actor.sub);
  }

  async markRead(
    actor: AccessTokenPayload,
    conversationId: string,
  ): Promise<{ readAt: string }> {
    const role = this.participantRole(actor);
    const conversation = await this.requireParticipant(actor, conversationId, role);
    const readAt = (await this.repo.markRead(conversationId, role)).toISOString();
    const counterpartId =
      role === 'CUSTOMER' ? conversation.vendorId : conversation.customerId;
    this.realtime.conversationRead(conversationId, actor.sub, counterpartId, readAt);
    return { readAt };
  }

  async listNotifications(actor: AccessTokenPayload, unreadOnly: boolean, offset: number) {
    return this.repo.listNotifications(actor.sub, this.participantRole(actor), unreadOnly, offset);
  }

  async unreadCount(actor: AccessTokenPayload): Promise<{ unread: number }> {
    const role = this.participantRole(actor);
    return { unread: await this.repo.countUnread(actor.sub, role) };
  }

  /** The other participant's user id, or null if the actor is not in the conversation. */
  async counterpartOf(
    actor: AccessTokenPayload,
    conversationId: string,
  ): Promise<string | null> {
    const role = this.participantRole(actor);
    const conversation = await this.repo.findConversation(conversationId);
    if (!conversation) return null;
    if (role === 'CUSTOMER') {
      return conversation.customerId === actor.sub ? conversation.vendorId : null;
    }
    return conversation.vendorId === actor.sub ? conversation.customerId : null;
  }

  /**
   * Tells everyone this user has a conversation with that they came online or
   * went offline. Presence is never shared with strangers.
   */
  async publishPresence(actor: AccessTokenPayload, online: boolean): Promise<void> {
    let role: ParticipantRole;
    try {
      role = this.participantRole(actor);
    } catch {
      return;
    }
    const presence = online
      ? { online: true, lastSeenAt: null }
      : this.realtime.presenceOf(actor.sub);
    const pairs = await this.repo.listConversationPairs(actor.sub, role);
    for (const pair of pairs) {
      const counterpartId = role === 'CUSTOMER' ? pair.vendorId : pair.customerId;
      this.realtime.presenceChanged(counterpartId, pair.id, presence);
    }
  }

  private publishMessage(
    conversation: ConversationRecord,
    senderId: string,
    message: MessageRecord,
  ): void {
    const recipientId =
      senderId === conversation.customerId
        ? conversation.vendorId
        : conversation.customerId;
    const { fromMe: _fromMe, ...view } = this.toMessageView(message, senderId);
    this.realtime.messageCreated(conversation.id, senderId, recipientId, view);
  }

  private participantRole(actor: AccessTokenPayload): ParticipantRole {
    if (actor.role === 'CUSTOMER') return 'CUSTOMER';
    if (actor.role === 'VENDOR') {
      if (actor.vendorStatus !== 'ACTIVE') {
        throw new ForbiddenException(
          'Vendor store is suspended. Contact Pet Mall Admin.',
        );
      }
      return 'VENDOR';
    }
    throw new ForbiddenException('Messaging is available to customers and vendors.');
  }

  /**
   * Loads a conversation the actor belongs to. Responds 404 (not 403) for
   * conversations owned by others so ids cannot be probed.
   */
  private async requireParticipant(
    actor: AccessTokenPayload,
    conversationId: string,
    role: ParticipantRole,
  ): Promise<ConversationRecord> {
    const conversation = await this.repo.findConversation(conversationId);
    const ownerId =
      role === 'CUSTOMER' ? conversation?.customerId : conversation?.vendorId;
    if (!conversation || ownerId !== actor.sub) {
      throw new NotFoundException('Conversation not found.');
    }
    return conversation;
  }

  private async requireActiveParticipant(
    userId: string,
    role: ParticipantRole,
  ): Promise<void> {
    if (!(await this.isActiveParticipant(userId, role))) {
      throw new ForbiddenException('Your account cannot send messages right now.');
    }
  }

  private async isActiveParticipant(
    userId: string,
    role: ParticipantRole,
  ): Promise<boolean> {
    const user = await this.authRepo.findUserById(userId);
    if (!user?.isActive || user.role !== role) return false;
    if (role === 'VENDOR') return user.vendorProfile?.vendorStatus === 'ACTIVE';
    return Boolean(user.customerProfile);
  }

  private toConversationView(
    row: ConversationSummaryRecord,
    viewerId: string,
    role: ParticipantRole,
  ): ConversationView {
    const counterpartReadAt =
      role === 'CUSTOMER' ? row.vendorLastReadAt : row.customerLastReadAt;
    return {
      id: row.id,
      counterpart:
        role === 'CUSTOMER'
          ? { name: row.storeName, role: 'VENDOR' }
          : { name: row.customerName, role: 'CUSTOMER' },
      product:
        row.productId && row.productName
          ? { id: row.productId, name: row.productName }
          : null,
      lastMessage:
        row.lastMessageBody !== null
          ? { body: row.lastMessageBody, fromMe: row.lastMessageSenderId === viewerId }
          : null,
      lastMessageAt: row.lastMessageAt.toISOString(),
      unreadCount: Number(row.unreadCount) || 0,
      counterpartLastReadAt: counterpartReadAt?.toISOString() ?? null,
      counterpartPresence: this.realtime.presenceOf(
        role === 'CUSTOMER' ? row.vendorId : row.customerId,
      ),
    };
  }

  private toMessageView(message: MessageRecord, viewerId: string): MessageView {
    return {
      id: message.id,
      body: message.body,
      fromMe: message.senderId === viewerId,
      createdAt: message.createdAt.toISOString(),
    };
  }
}
