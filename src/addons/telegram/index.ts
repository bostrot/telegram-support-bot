import { Bot, Context as GrammyContext, SessionFlavor, session } from 'grammy';
import { Addon, Context, Messenger, ModeData, SessionData } from '../../interfaces';
import { apiThrottler } from '@grammyjs/transformer-throttler';
import * as middleware from '../../middleware';
import * as permissions from '../../permissions';
import * as inline from '../../inline';
import cache from '../../cache';
import { registerCommonHandlers } from '../../handlers';
import * as log from '../../logger'
import { staffMenu, userMenu } from '../../commandmenu';
import { checkStaffChat } from './staffchat';
import { isParseError, toPlainText } from './plaintext';

type BotContext = GrammyContext & SessionFlavor<SessionData>;

class TelegramAddon implements Addon {
  public bot: Bot<BotContext>;
  public botInfo: Record<string, unknown> = {};

  private static instance: TelegramAddon | null = null;

  private constructor(token: string) {
    this.bot = new Bot<BotContext>(token);
    const throttler = apiThrottler();
    this.bot.api.config.use(throttler);
    // Defer bot info init to avoid unhandled promise in constructor
    this.initBotInfo();
  }

  private async initBotInfo(): Promise<void> {
    try {
      await this.bot.init();
      this.botInfo = this.bot.botInfo as unknown as Record<string, unknown>;
    } catch (err) {
      log.error('Failed to initialize Telegram bot info:', err);
    }
  }

  public static getInstance(token?: string): TelegramAddon {
    if (!TelegramAddon.instance) {
      if (!token) {
        throw new Error(
          'Token must be provided when creating the TelegramAddon for the first time.'
        );
      }
      TelegramAddon.instance = new TelegramAddon(token);
    }
    return TelegramAddon.instance;
  }

  // --- Session Initialization ---
  initSession() {
    const initial = (): SessionData => ({
      admin: null,
      modeData: { ticketid: '', userid: '', name: null, category: '' } as ModeData,
      mode: null,
      lastContactDate: 0,
      groupCategory: null,
      groupTag: '',
      group: '',
      groupAdmin: null,
    });
    // One session per person and chat: grammY's default is one per chat, which everybody
    // in a staff group would share. A button press counts for the person's private chat
    // with the bot, because that is where "Reply private" is continued and ended.
    const getSessionKey = (ctx: GrammyContext): string | undefined => {
      const chatId = ctx.chat?.id;
      // Channel posts have no sender
      if (!ctx.from) return chatId?.toString();
      if (ctx.callbackQuery || chatId === undefined) return `${ctx.from.id}:${ctx.from.id}`;
      return `${ctx.from.id}:${chatId}`;
    };
    return session<SessionData, BotContext>({ initial, getSessionKey });
  }

  /**
   * Confines staff chat traffic to the configured forum topic (staffchat_thread_id, #183):
   * every message sent to the staff chat carries message_thread_id unless the caller set one.
   */
  private withThread(chatId: string | number, options: Record<string, unknown> = {}): Record<string, unknown> {
    const threadId = cache.config.staffchat_thread_id;
    if (
      threadId &&
      String(chatId) === String(cache.config.staffchat_id) &&
      options.message_thread_id === undefined
    ) {
      options.message_thread_id = threadId;
    }
    return options;
  }

  // --- Methods required by the Addon interface ---
  async sendMessage(chatId: string | number, text: string, options: Record<string, unknown> = {}): Promise<string | null> {
    if (typeof chatId !== 'string' && typeof chatId !== 'number') return null;
    // Copy: the caller's options must not change
    options = this.withThread(chatId, { ...options, disable_web_page_preview: true });
    const requestedMode = options.parse_mode;
    // Telegram only supports HTML and MarkdownV2 — convert deprecated Markdown to HTML
    const validModes = ['HTML', 'MarkdownV2'];
    if (options?.parse_mode === 'Markdown') {
      options.parse_mode = 'HTML';
    } else if (options?.parse_mode && !validModes.includes(options.parse_mode as string)) {
      delete options.parse_mode;
    }
    try {
      const response = await this.bot.api.sendMessage(chatId.toString(), text, options);
      return response.message_id.toString();
    } catch (err) {
      if (!options.parse_mode || !isParseError(err)) throw err;
      // Telegram's error description quotes the message, so it is not logged
      log.info('Telegram could not parse the formatting of a message; sending it as plain text instead.');
      delete options.parse_mode;
      const response = await this.bot.api.sendMessage(chatId.toString(), toPlainText(text, requestedMode), options);
      return response.message_id.toString();
    }
  }

  async sendDocument(
    chatId: string | number,
    document: unknown,
    other?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string | null> {
    try {
      const response = await this.bot.api.sendDocument(chatId, document as never, this.withThread(chatId, other) as never, signal as any);
      return response?.message_id?.toString() ?? null;
    } catch (err) {
      log.error('Failed to send document:', err);
      return null;
    }
  }

  async sendPhoto(chatId: string | number, photo: unknown, options?: Record<string, unknown>): Promise<string | null> {
    try {
      const response = await this.bot.api.sendPhoto(chatId, photo as never, this.withThread(chatId, options) as never);
      return response?.message_id?.toString() ?? null;
    } catch (err) {
      log.error('Failed to send photo:', err);
      return null;
    }
  }

  async sendVideo(chatId: string | number, video: unknown, options?: Record<string, unknown>): Promise<string | null> {
    try {
      const response = await this.bot.api.sendVideo(chatId, video as never, this.withThread(chatId, options) as never);
      return response?.message_id?.toString() ?? null;
    } catch (err) {
      log.error('Failed to send video:', err);
      return null;
    }
  }

  async sendSticker(chatId: string | number, sticker: unknown, options?: Record<string, unknown>): Promise<string | null> {
    try {
      const response = await this.bot.api.sendSticker(chatId, sticker as never, this.withThread(chatId, options) as never);
      return response?.message_id?.toString() ?? null;
    } catch (err) {
      log.error('Failed to send sticker:', err);
      return null;
    }
  }

  async sendVoice(chatId: string | number, voice: unknown, options?: Record<string, unknown>): Promise<string | null> {
    try {
      const response = await this.bot.api.sendVoice(chatId, voice as never, this.withThread(chatId, options) as never);
      return response?.message_id?.toString() ?? null;
    } catch (err) {
      log.error('Failed to send voice message:', err);
      return null;
    }
  }

  async sendAudio(chatId: string | number, audio: unknown, options?: Record<string, unknown>): Promise<string | null> {
    try {
      const response = await this.bot.api.sendAudio(chatId, audio as never, this.withThread(chatId, options) as never);
      return response?.message_id?.toString() ?? null;
    } catch (err) {
      log.error('Failed to send audio:', err);
      return null;
    }
  }

  async sendVideoNote(chatId: string | number, videoNote: unknown, options?: Record<string, unknown>): Promise<string | null> {
    try {
      const response = await this.bot.api.sendVideoNote(chatId, videoNote as never, this.withThread(chatId, options) as never);
      return response?.message_id?.toString() ?? null;
    } catch (err) {
      log.error('Failed to send video note:', err);
      return null;
    }
  }

  command(command: string, callback: (ctx: Context) => void): void {
    this.bot.command(command, (gCtx) => callback(gCtx as unknown as Context));
  }

  on(filter: string | string[], ...callbacks: ((ctx: Context) => void)[]): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (this.bot.on as any)(filter, ...(callbacks.map(cb => (gCtx: never) => cb(gCtx as unknown as Context))));
  };

  catch(handler: (error: Error, ctx?: Context) => void): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (this.bot.catch as any)((err: Error, gCtx: BotContext | undefined) => handler(err, gCtx as unknown as Context | undefined));
  }

  hears(trigger: string | string[] | RegExp, callback: (ctx: Context) => void): void {
    this.bot.hears(trigger, (gCtx) => callback(gCtx as unknown as Context));
  }

  /**
   * Fills Telegram's "/" command menu: user commands in private chats, staff
   * commands in the staff chat (register_commands). Off by default so menus set
   * in BotFather are kept.
   */
  async registerCommands(): Promise<void> {
    if (!cache.config.register_commands) return;
    try {
      await this.bot.api.setMyCommands(userMenu(cache.config), {
        scope: { type: 'all_private_chats' },
      });
      if (cache.config.staffchat_type === Messenger.TELEGRAM && cache.config.staffchat_id) {
        await this.bot.api.setMyCommands(staffMenu(cache.config), {
          scope: { type: 'chat', chat_id: cache.config.staffchat_id },
        });
      }
      log.info('Registered the Telegram command menu.');
    } catch (err) {
      log.error('Failed to register the Telegram command menu (is the bot a member of the staff chat?):', err);
    }
  }

  /**
   * Logs a clear error at startup when the bot cannot reach the Telegram staff chat
   * or is not allowed to post there (muted, admins-only group, media blocked).
   */
  async checkStaffChat(): Promise<boolean> {
    if (cache.config.staffchat_type !== Messenger.TELEGRAM) return false;
    return checkStaffChat((chatId) => this.bot.api.getChat(chatId), cache.config.staffchat_id, {
      getBotMember: async (chatId) => this.bot.api.getChatMember(chatId, (await this.bot.api.getMe()).id),
      threadId: cache.config.staffchat_thread_id,
    });
  }

  // --- Start and Configure the Bot ---
  start(): void {
    log.info('Starting Telegram Addon...');

    // Setup session and middleware.
    this.bot.use(this.initSession());
    this.bot.use(async (ctx: BotContext, next) => {
      // Set messenger type on context for downstream handlers
      const typedCtx = ctx as unknown as Context;
      typedCtx.messenger = Messenger.TELEGRAM;
      // grammY calls this answerCallbackQuery. A press Telegram no longer accepts an
      // answer for (it expires quickly) must not stop what the button does.
      typedCtx.answerCbQuery = async (text, showAlert) => {
        try {
          await ctx.answerCallbackQuery({ text, show_alert: showAlert });
        } catch (err) {
          log.error('Could not answer a button press:', err instanceof Error ? err.message : err);
        }
      };

      if (cache.config.dev_mode) {
        await middleware.reply(
          typedCtx,
          `_Dev mode is on: You might notice some delay in messages, no replies or other errors._`
        );
      }
      permissions.checkPermissions(typedCtx, next, cache.config);
    });

    const keys = inline.initInline(this);
    registerCommonHandlers(this, keys);
    this.registerCommands();
    this.checkStaffChat();

    // Start the Bot.
    this.bot.start();
  }
}

export default TelegramAddon;
