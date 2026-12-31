// Mock dependencies with better structure
const mockReply = jest.fn().mockResolvedValue(undefined);
const mockSendMessage = jest.fn().mockResolvedValue(undefined);
const mockCloseAll = jest.fn().mockResolvedValue(undefined);

jest.mock('../src/middleware', () => ({
  reply: mockReply,
  sendMessage: mockSendMessage,
}));

// Mock the entire db module with all needed functions
jest.mock('../src/db', () => ({
  closeAll: mockCloseAll,
  open: jest.fn().mockResolvedValue([]), // Mock the open function (async)
  getByTicketId: jest.fn().mockResolvedValue({ userid: 'user123', id: { toString: () => 'ticket1' } }),
  findTicket: jest.fn().mockResolvedValue({ userid: 'user123', id: { toString: () => 'ticket1' }, category: null }),
  ban: jest.fn().mockResolvedValue(undefined),
  reopen: jest.fn().mockResolvedValue(undefined), // Add reopen mock (async)
  add: jest.fn().mockResolvedValue(undefined),    // Add add mock (async)
  touch: jest.fn(), addTicketMessage: jest.fn().mockResolvedValue(undefined),
  recordAnalyticsEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/cache', () => ({
  config: {
    staffchat_id: '-100123',
    language: {
      helpCommandText: 'Help: /start, /help',
      helpCommandStaffText: 'Staff: /clear, /open, /close',
      from: 'From:',
      openTickets: 'Open Tickets',
      ticket: 'Ticket',
      closed: 'closed',
      ticketClosed: 'Your ticket has been closed.',
      banned: 'banned',
      usr_with_ticket: 'User with ticket',
    },
    parse_mode: 'MarkdownV2',
  },
  ticketIDs: {},
  ticketStatus: {},
  ticketSent: {},
}));

import * as commands from '../src/commands';
import * as db from '../src/db';
import { Context, Messenger } from '../src/interfaces';
import cache from '../src/cache';

describe('Commands Module', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Reset cache objects
    Object.keys(cache.ticketIDs).forEach(k => delete cache.ticketIDs[k]);
    Object.keys(cache.ticketStatus).forEach(k => delete cache.ticketStatus[k]);
    Object.keys(cache.ticketSent).forEach(k => delete cache.ticketSent[k]);
  });

  const createMockContext = (isAdmin: boolean = false): Context => ({
    message: {
      text: '/help',
      from: {
        id: 'user123',
        first_name: 'John',
        username: 'john_doe',
        is_bot: false,
        language_code: 'en',
      },
      chat: {
        id: 'chat123',
        first_name: 'John',
        username: 'john_doe',
        type: 'private',
      },
      message_id: 1,
      date: 1640995200,
      web_msg: false,
      reply_to_message: {
        from: { is_bot: false },
        text: '#T001001 From: John Doe',
        caption: '',
      },
      external_reply: { message_id: 0 },
      caption: '',
      getFile: jest.fn(),
    },
    messenger: Messenger.TELEGRAM,
    session: {
      lastContactDate: 0,
      admin: isAdmin,
      mode: null,
      modeData: {
        ticketid: '',
        userid: '',
        name: '',
        category: 'support',
      },
      groupCategory: 'support',
      groupTag: 'SUPPORT',
      group: '',
      groupAdmin: null,
      getSessionKey: () => '',
    },
    // Staff write in the main staff chat
    chat: {
      id: isAdmin ? cache.config.staffchat_id : 'chat123',
      first_name: 'John',
      username: 'john_doe',
      type: 'private',
    },
    update_id: 1,
    callbackQuery: { data: '', from: { id: '' }, id: '' },
    from: { username: 'john_doe', id: 'user123' },
    inlineQuery: () => {},
    answerCbQuery: () => {},
    reply: () => {},
    getChat: () => {},
    getFile: () => {},
  });

  describe('helpCommand', () => {
    it('should show help text for regular users', () => {
      const ctx = createMockContext(false);
      
      commands.helpCommand(ctx);

      expect(mockReply).toHaveBeenCalledWith(
        ctx,
        'Help: /start, /help',
        { parse_mode: 'MarkdownV2' }
      );
    });

    it('should show staff help text for admin users', () => {
      const ctx = createMockContext(true);

      commands.helpCommand(ctx);

      expect(mockReply).toHaveBeenCalledWith(
        ctx,
        expect.stringContaining('/clear'),
        { parse_mode: 'MarkdownV2' }
      );
    });
  });

  describe('clearCommand', () => {
    it('should clear all tickets for admin users', async () => {
      const ctx = createMockContext(true);

      await commands.clearCommand(ctx);

      expect(mockCloseAll).toHaveBeenCalled();
      expect(Object.keys(cache.ticketIDs)).toHaveLength(0);
      expect(mockReply).toHaveBeenCalledWith(ctx, 'All tickets closed.');
    });

    it('should reject non-admin users', async () => {
      const ctx = createMockContext(false);

      await commands.clearCommand(ctx);

      expect(mockCloseAll).not.toHaveBeenCalled();
      expect(mockReply).not.toHaveBeenCalled();
    });
  });

  describe('openCommand', () => {
    it('should process open tickets for admin users', async () => {
      const ctx = createMockContext(true);

      await commands.openCommand(ctx);

      // The function should call db.open and then reply
      expect(mockReply).toHaveBeenCalled();
    });

    it('should reject non-admin users', async () => {
      const ctx = createMockContext(false);

      await commands.openCommand(ctx);

      expect(db.open).not.toHaveBeenCalled();
      expect(mockReply).not.toHaveBeenCalled();
    });
  });

  describe('closeCommand', () => {
    it('should handle ticket closing for admin users', async () => {
      const ctx = createMockContext(true);
      ctx.message.reply_to_message.from.is_bot = true;

      await commands.closeCommand(ctx);

      expect(db.add).toHaveBeenCalledWith('user123', 'closed', '', undefined);
      expect(mockReply).toHaveBeenCalledWith(ctx, 'Ticket #T001001 closed');
    });

    it('closes nothing when the reply is not to a bot message', async () => {
      const ctx = createMockContext(true);

      await commands.closeCommand(ctx);

      expect(db.add).not.toHaveBeenCalled();
      expect(mockReply).not.toHaveBeenCalled();
    });

    it('records the close, so /stats and the daily summary see the ticket as resolved', async () => {
      (db.findTicket as jest.Mock).mockResolvedValueOnce({
        userid: 'user123', ticketId: 7, category: null, messenger: Messenger.TELEGRAM,
      });
      const ctx = createMockContext(true);
      ctx.from = { ...ctx.from, id: 'staff1' };
      ctx.message.reply_to_message = {
        from: { is_bot: true },
        text: 'Ticket #T000007 From: Ann',
        caption: '',
      };

      await commands.closeCommand(ctx);

      expect(db.add).toHaveBeenCalledWith('user123', 'closed', '', ctx.messenger);
      expect(db.recordAnalyticsEvent).toHaveBeenCalledTimes(1);
      expect(db.recordAnalyticsEvent).toHaveBeenCalledWith('ticket_closed', 7, 'staff1', { closed_by: 'staff' });
    });

    it('closes the replied ticket and tells its user, not the user of another open ticket', async () => {
      const ann = { userid: 'ann', ticketId: 7, category: null, messenger: Messenger.SIGNAL };
      const bob = { userid: 'bob', ticketId: 8, category: null, messenger: Messenger.TELEGRAM };
      (db.findTicket as jest.Mock).mockResolvedValueOnce(ann);
      (db.open as jest.Mock).mockResolvedValueOnce([ann, bob]);
      const ctx = createMockContext(true);
      ctx.from = { ...ctx.from, id: 'staff1' };
      ctx.message.reply_to_message = {
        from: { is_bot: true },
        text: 'Ticket #T000007 From: Ann',
        caption: '',
      };

      await commands.closeCommand(ctx);
      (db.open as jest.Mock).mockReset().mockResolvedValue([]);

      expect(db.add).toHaveBeenCalledTimes(1);
      expect(db.add).toHaveBeenCalledWith('ann', 'closed', '', Messenger.SIGNAL);
      expect(mockSendMessage).toHaveBeenCalledTimes(1);
      expect(mockSendMessage).toHaveBeenCalledWith('ann', Messenger.SIGNAL, expect.stringContaining('#T000007'));
    });
  });

  describe('reopenCommand', () => {
    it('should handle ticket reopening for admin users', async () => {
      (db.findTicket as jest.Mock).mockResolvedValueOnce({
        userid: 'user123', ticketId: 1001, category: 'support', messenger: Messenger.SIGNAL,
      });
      const ctx = createMockContext(true);

      await commands.reopenCommand(ctx);

      // The ticket's messenger, not the one staff write from: db.reopen only finds tickets of the given one
      expect(db.reopen).toHaveBeenCalledWith('user123', '', Messenger.SIGNAL);
      expect(mockSendMessage).toHaveBeenCalledWith(ctx.chat.id, ctx.messenger, expect.stringContaining('#T001001'));
    });
  });

  describe('banCommand', () => {
    it('should handle user banning for admin users', async () => {
      (db.findTicket as jest.Mock).mockResolvedValueOnce({
        userid: 'user123', ticketId: 1001, category: 'support', messenger: Messenger.SIGNAL,
      });
      const ctx = createMockContext(true);

      await commands.banCommand(ctx);

      expect(db.ban).toHaveBeenCalledWith(1001);
      expect(mockSendMessage).toHaveBeenCalledWith(ctx.chat.id, ctx.messenger, expect.stringContaining('#T001001 banned'));
    });
  });

  describe('unbanCommand', () => {
    it('should handle user unbanning for admin users', async () => {
      (db.findTicket as jest.Mock).mockResolvedValueOnce({
        userid: 'user123', ticketId: 1001, category: 'support', messenger: Messenger.SIGNAL,
      });
      const ctx = createMockContext(true);

      await commands.unbanCommand(ctx);

      expect(db.add).toHaveBeenCalledWith('user123', 'closed', '', Messenger.SIGNAL);
      expect(mockSendMessage).toHaveBeenCalledWith(ctx.chat.id, ctx.messenger, expect.stringContaining('#T001001 unbanned'));
    });
  });

  describe('Error handling', () => {
    it('should handle missing reply message gracefully', async () => {
      const ctx = createMockContext(true);
      ctx.message.reply_to_message = {
        from: { is_bot: false },
        text: '',
        caption: '',
      };

      await expect(commands.closeCommand(ctx)).resolves.not.toThrow();
      await expect(commands.reopenCommand(ctx)).resolves.not.toThrow();
    });
  });
});
