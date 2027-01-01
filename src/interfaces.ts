
export interface ModeData {
  ticketid: string;
  userid: string | number;
  name: string | null;
  category: string;
  /** Whether this person is the staff side of the private chat. */
  staff?: boolean;
}

export interface SessionData {
  admin: boolean | null;
  mode: string | null;
  modeData: ModeData;
  lastContactDate: number;
  groupCategory: string | null;
  groupTag: string;
  group: string;
  groupAdmin: string | boolean | null | undefined;
  staffRole?: 'admin' | 'supervisor' | 'agent';
}

export interface Autoreply {
  question: string;
  answer: string;
  /** Overrides `autoreply_ignore_case` for this entry when set to true or false. */
  ignore_case?: boolean;
  /** Overrides `autoreply_whole_word` for this entry when set to true or false. */
  whole_word?: boolean;
}

/** Custom user command defined in config (issue #84). */
export interface UserCommand {
  command: string;
  text: string;
  description?: string;
}

export enum StaffRole {
  AGENT = 'agent',
  SUPERVISOR = 'supervisor',
  ADMIN = 'admin',
}

export enum TicketPriority {
  LOW = 'low',
  NORMAL = 'normal',
  HIGH = 'high',
  URGENT = 'urgent',
}

export interface StaffMemberConfig {
  telegram_id: string;
  role: StaffRole;
  name: string;
}

export interface WebhookConfig {
  url: string;
  events: WebhookEvent[];
  secret?: string;
}

export type WebhookEvent =
  | 'ticket.created'
  | 'ticket.replied'
  | 'ticket.closed'
  | 'ticket.banned'
  | 'csat.rated'
  | 'ticket.escalated';

export interface CannedResponse {
  key: string;
  text: string;
}

export interface EscalationRule {
  after_hours: number;
  action: 'notify_supervisor' | 'tag_urgent';
}

export interface BusinessHoursConfig {
  enabled: boolean;
  start: string;
  end: string;
  timezone: string;
  /** Replaces language.businessHoursClosed when set. */
  offline_message?: string;
  /** Texts outside the hours still go to staff; otherwise they are only answered with the notice. */
  forward_messages?: boolean;
}

export interface WebChatConfig {
  enabled: boolean;
  greeting: string;
  primary_color: string;
  logo_url: string;
  position: 'left' | 'right';
  pre_chat_form: {
    name: boolean;
    email: boolean;
    subject: boolean;
    order_number: boolean;
  };
  business_hours?: BusinessHoursConfig;
}

export interface SlackConfig {
  enabled: boolean;
  bot_token: string;
  channel_id: string;
}

export interface DiscordConfig {
  enabled: boolean;
  bot_token: string;
  channel_id: string;
}

export interface LLMConfig {
  use_llm: boolean;
  llm_api_key: string;
  llm_base_url: string;
  llm_model: string;
  llm_knowledge: string;
  llm_memory_depth: number;
  auto_triage: boolean;
  sentiment_alert_threshold: number;
  staff_assist: boolean;
  translate_enabled: boolean;
  translate_target_language: string;
}

export interface WorkflowConfig {
  canned_responses: CannedResponse[];
  escalation_rules: EscalationRule[];
  auto_close_after_days: number;
  business_hours?: BusinessHoursConfig;
}

export interface Language {
  startCommandText: string;
  faqCommandText: string;
  helpCommandText: string;
  confirmationMessage: string;
  contactMessage: string; // left for backward compatibility
  blockedSpam: string;
  ticket: string;
  closed: string;
  acceptedBy: string;
  dear: string;
  regards: string;
  from: string;
  language: string;
  msg_sent: string;
  /** Tells the sender of an answer that it did not arrive. */
  msg_not_sent: string;
  /** Tells users that their message or file did not reach staff. */
  notDelivered: string;
  file_sent: string;
  /** Tells staff that a file did not reach the user. */
  file_not_sent: string;
  usr_with_ticket: string;
  banned: string;
  replyPrivate: string;
  services: string;
  customer: string;
  msgForwarding: string;
  back: string;
  whatSubCategory: string;
  prvChatEnded: string;
  prvChatOpened: string;
  prvChatEnd: string;
  prvChatOpenedCustomer: string;
  instructionsSent: string;
  /** Shown when the bot may not write to the staff member who pressed "Reply private". */
  prvChatStartFirst: string;
  /** Shown to people who may not use a "Reply private" button, or when its ticket is gone. */
  prvChatNotAvailable: string;
  openTickets: string;
  support: string;
  prvChatOnly: string;
  ticketClosed: string;
  links: string;
  textFirst: string;
  unsupportedMessage: string; // sent for locations, contacts, polls ...; '' turns it off
  ticketClosedError: string;
  automatedReply: string;
  automatedReplyAuthor: string;
  doesntHelp: string;
  automatedReplySent: string;
  ticketReopened: string;
  yourTicketId: string;
  helpCommandStaffText: string;
  regardsGroup: string;
  autoreply: Autoreply[];
  // CSAT survey strings
  csatRatingRequest: string;
  csatThankYou: string;
  // Triage / priority strings
  triagePriority: string;
  triageSummary: string;
  sentimentAlert: string;
  // Assignment strings
  ticketAssignedTo: string;
  ticketUnassigned: string;
  assignedBy: string;
  // Internal note strings
  internalNote: string;
  noteAddedBy: string;
  // Workflow strings
  offlineMessage: string;
  businessHoursClosed: string;
  escalationNotify: string;
  // Ticket list / details
  replied: string;
  ticketDetails: string;
  // Edited messages
  editedMessage: string;
  // Broadcast
  broadcastSent: string;
  // User-initiated close
  closedByUser: string;
  // Ticket reference code (#211)
  ticketRef: string;
}

export interface Category {
  name: string;
  msg?: string;
  tag?: string;
  group_id: string;
  subgroups?: {
    name: string;
    group_id: string;
  }[];
}

export enum ParseMode {
  HTML = 'HTML',
  Markdown = 'Markdown',
  MarkdownV2 = 'MarkdownV2',
  PLAINTEXT = 'plaintext',
}

export class Config {
  bot_token: string = '';
  spam_cant_msg: number = 0;
  staffchat_id: string | number = '';
  staffchat_type: Messenger = Messenger.TELEGRAM;
  staffchat_parse_mode: ParseMode = ParseMode.MarkdownV2;
  owner_id: string = '';
  spam_time: number = 5;
  parse_mode: string = ParseMode.MarkdownV2;
  allow_private: boolean = false;
  direct_reply: boolean = false;
  auto_close_tickets: boolean = false;
  anonymous_tickets: boolean = false;
  anonymous_replies: boolean = false;
  show_auto_replied: boolean = true;
  signal_enabled: boolean = false;
  signal_number: string = '';
  signal_host: string = 'signal-cli:40153';
  web_server: boolean = false;
  web_server_port: number = 3000;
  web_server_ssl_cert: string = '';
  web_server_ssl_key: string = '';
  dev_mode: boolean = false;
  log_level: 'NONE' | 'ERROR' | 'INFO' = 'NONE';
  show_user_ticket: boolean = false;
  language: Language = {} as Language;
  autoreply_confirmation: boolean = true;
  autoreply: Autoreply[] = [];
  autoreply_ignore_case: boolean = false;
  autoreply_whole_word: boolean = false;
  clean_replies: boolean = false;
  pass_start: boolean = false;
  categories: Category[] = [];
  mongodb_uri: string = 'mongodb://mongodb:27017/support';
  // LLM settings (legacy flat fields for backward compat)
  use_llm: boolean = false;
  llm_api_key: string = '';
  llm_base_url: string = '';
  llm_model: string = '';
  llm_knowledge: string = '';
  // New AI features
  llm_memory_depth: number = 10;
  auto_triage: boolean = false;
  sentiment_alert_threshold: number = 2;
  staff_assist: boolean = false;
  translate_enabled: boolean = false;
  translate_target_language: string = 'en';
  // Team collaboration
  staff_roles: StaffMemberConfig[] = [];
  enable_csat: boolean = false;
  daily_summary_time: string = '09:00';
  daily_summary_skip_empty: boolean = false;
  // Webhooks
  webhooks: WebhookConfig[] = [];
  // Integrations
  slack_enabled: boolean = false;
  slack_bot_token: string = '';
  slack_channel_id: string = '';
  discord_enabled: boolean = false;
  discord_bot_token: string = '';
  discord_channel_id: string = '';
  api_enabled: boolean = false;
  api_token: string = '';
  // Web chat widget
  web_chat: WebChatConfig = {
    enabled: false,
    greeting: 'Hi! How can we help you?',
    primary_color: '#6366f1',
    logo_url: '',
    position: 'right',
    pre_chat_form: { name: true, email: true, subject: false, order_number: false },
  };
  // Workflows & automation
  canned_responses: CannedResponse[] = [];
  escalation_rules: EscalationRule[] = [];
  auto_close_after_days: number = 0;
  // Staff chat topic (forum thread) the bot is confined to (#183)
  staffchat_thread_id: number | null = null;
  // Open a new ticket for every incoming message (#172)
  ticket_per_message: boolean = false;
  // Allow staff to /broadcast a message to all known users (#159)
  allow_broadcast: boolean = false;
  // Forward edited user messages to the staff chat (#147)
  forward_edited_messages: boolean = true;
  // Reply keyboard buttons shown with the /start message (#142)
  start_keyboard: string[] = [];
  // Mark tickets that already received a staff reply in /open (#137)
  show_replied_mark: boolean = false;
  // Allow users to close their own ticket with /close (#112)
  allow_user_close: boolean = false;
  // Forward stickers between users and staff (#107)
  forward_stickers: boolean = false;
  // Custom user commands answered with static text (#84)
  user_commands: UserCommand[] = [];
  // Mirror staff replies from a subcategory group to its parent category group (#79)
  forward_replies_to_parent: boolean = false;
  // Show users a checked ticket reference code and enable the staff /ref lookup (#211)
  ticket_ref_codes: boolean = false;
  // Register the user and staff command lists in Telegram's "/" menu
  register_commands: boolean = false;
}

export interface SocketEmit {
  emit(event: string, data: unknown): void;
}

export interface SocketTo {
  to(roomId: string): SocketEmit;
  sockets?: { adapter: { rooms: Map<string, unknown> } };
}

export interface Cache {
  ticketIDs: Record<string, string | number>;
  ticketStatus: Record<string, boolean>;
  ticketSent: Record<string, number | undefined>;
  html: string;
  noSound: string;
  markdown: string;
  io: SocketTo;
  config: Config;
  // Team collaboration cache
  staffMembers: Map<string, StaffMemberConfig>;
  mutedTickets: Set<string>;
  // Recovery baseline — highest ticket ID discovered from chat history on startup
  recoveryBaseline: number;
}

/**
 * Context
 */
export class Context {
  messenger: Messenger = 'telegram' as Messenger;
  update_id: number = 0;
  /**
   * Command argument (string) or RegExp match (array), depending on the trigger —
   * see `matchArg`/`matchedCommand` in `src/match.ts` for reading it safely.
   */
  match?: string | RegExpMatchArray;
  message: {
    web_msg: boolean;
    message_id: number;
    from: {
      id: string;
      is_bot: false;
      first_name: string;
      username: string;
      language_code: string;
    };
    chat: {
      id: string;
      first_name: string;
      username: string;
      type: string;
    };
    date: number;
    text: string;
    reply_to_message: {
      from: { is_bot: boolean };
      text: string;
      caption: string;
    };
    external_reply?: {
      message_id: number,
    },
    getFile?: any;
    caption: string;
    message_thread_id?: number;
    /** Telegram: the same for all files of an album. */
    media_group_id?: string;
    sticker?: { file_id: string };
  } = {} as Context['message'];
  /** Set for `edited_message` updates (grammY exposes it as ctx.editedMessage). */
  editedMessage?: Context['message'];
  chat: {
    id: string;
    first_name: string;
    username: string;
    type: string;
  } = {} as Context['chat'];
  session: SessionData = {} as SessionData;
  callbackQuery: {
    data: string;
    from: { id: string | number };
    id: string;
    /** The message with the button (Telegram only). */
    message?: { reply_markup?: { inline_keyboard: Array<Array<{ callback_data?: string }>> } };
  } = { data: '', from: { id: '' }, id: '' };
  from: { username: string; id: string | number } = { username: '', id: '' };
  /** The bot's own account (Telegram only). */
  me?: { id: number };
  inlineQuery: unknown = null;
  reply: (text: string, options?: Record<string, unknown>) => Promise<void> = async () => {};
  answerCbQuery: (text?: string, showAlert?: boolean) => Promise<void> = async () => {};
  getChat: () => Promise<{ id: string; first_name: string; username: string; type: string }> = async () => ({ id: '', first_name: '', username: '', type: 'private' });
  getFile: () => Promise<unknown> = async () => {};
}

export interface Addon {
  platform?: string;
  botInfo?: Record<string, unknown>;

  /**
   * Sends a text message.
   * @param chatId The target chat identifier.
   * @param text The text message to send.
   * @param options Optional parameters.
   */
  sendMessage(chatId: string | number, text: string, options?: Record<string, unknown>): void | Promise<void> | Promise<string | null>;

  /**
   * Sends a photo.
   * @param chatId The target chat identifier.
   * @param photo The photo content to send.
   * @param options Optional parameters (e.g. caption, recipients).
   */
  sendPhoto(chatId: string | number, photo: unknown, options?: Record<string, unknown>): Promise<void> | Promise<string | null>;

  /**
   * Sends a sticker (optional — not every platform supports stickers).
   * @param chatId The target chat identifier.
   * @param sticker The sticker file id.
   * @param options Optional parameters.
   */
  sendSticker?(chatId: string | number, sticker: unknown, options?: Record<string, unknown>): Promise<void> | Promise<string | null>;

  /**
   * Sends a voice note (optional — not every platform supports voice notes).
   * @param chatId The target chat identifier.
   * @param voice The voice file id.
   * @param options Optional parameters (e.g. caption).
   */
  sendVoice?(chatId: string | number, voice: unknown, options?: Record<string, unknown>): Promise<void> | Promise<string | null>;

  /**
   * Sends an audio file such as a music track (optional).
   * @param chatId The target chat identifier.
   * @param audio The audio file id.
   * @param options Optional parameters (e.g. caption).
   */
  sendAudio?(chatId: string | number, audio: unknown, options?: Record<string, unknown>): Promise<void> | Promise<string | null>;

  /**
   * Sends a round video message (optional, no caption).
   * @param chatId The target chat identifier.
   * @param videoNote The video note file id.
   * @param options Optional parameters.
   */
  sendVideoNote?(chatId: string | number, videoNote: unknown, options?: Record<string, unknown>): Promise<void> | Promise<string | null>;

  /**
   * Sends a document.
   * @param chatId The target chat identifier.
   * @param document The document content to send.
   * @param options Optional parameters (e.g. caption, recipients).
   */
  sendDocument(chatId: string | number, document: unknown, options?: Record<string, unknown>): Promise<void> | Promise<string | null>;

  /**
   * Sends a video.
   * @param chatId The target chat identifier.
   * @param video The video content to send.
   * @param options Optional parameters (e.g. caption, recipients).
   */
  sendVideo(chatId: string | number, video: unknown, options?: Record<string, unknown>): Promise<void> | Promise<string | null>;

  /**
   * Registers a command handler.
   * @param command The command string (e.g. 'start', 'help').
   * @param callback The function to handle the command.
   */
  command(command: string, callback: (ctx: Context) => void): void;

  /**
   * Registers an event handler.
   * @param event The event name or an array of event names.
   * @param callback The function to handle the event.
   */
  on(event: string | string[], callback: (ctx: Context) => void): void;

  /**
   * Starts the addon (e.g. begin processing incoming messages).
   */
  start(): void;

  /**
   * Sets up an error handler.
   * @param handler The error handler function.
   */
  catch(handler: (error: Error, ctx?: Context) => void): void;

  /**
   * Registers a text/regex handler.
   */
  hears(trigger: string | string[] | RegExp, callback: (ctx: Context) => void): void;
}

export enum Messenger {
  TELEGRAM = 'telegram',
  SIGNAL = 'signal',
  SLACK = 'slack',
  DISCORD = 'discord',
  WEB = 'web',
}


