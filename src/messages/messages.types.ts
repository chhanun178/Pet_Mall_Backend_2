export type ParticipantRole = 'CUSTOMER' | 'VENDOR';

export interface ConversationRecord {
  id: string;
  customerId: string;
  vendorId: string;
  productId: string | null;
  customerLastReadAt: Date | null;
  vendorLastReadAt: Date | null;
  lastMessageAt: Date;
  createdAt: Date;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  senderId: string;
  body: string;
  createdAt: Date;
}

export interface ConversationSummaryRecord extends ConversationRecord {
  customerName: string;
  storeName: string;
  productName: string | null;
  lastMessageBody: string | null;
  lastMessageSenderId: string | null;
  unreadCount: number;
}

/** Shape returned to clients. Internal user ids are never exposed. */
export interface ConversationView {
  id: string;
  counterpart: { name: string; role: ParticipantRole };
  product: { id: string; name: string } | null;
  lastMessage: { body: string; fromMe: boolean } | null;
  lastMessageAt: string;
  unreadCount: number;
  counterpartLastReadAt: string | null;
  /** Messenger-style active status of the other participant. */
  counterpartPresence: PresenceView;
}

export interface PresenceView {
  online: boolean;
  /** When they were last connected; null if unknown since the server started. */
  lastSeenAt: string | null;
}

export interface MessageView {
  id: string;
  body: string;
  fromMe: boolean;
  createdAt: string;
}
