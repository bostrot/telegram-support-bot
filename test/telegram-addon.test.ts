// Tests for the Telegram addon: staffchat_thread_id injection (#183) and sticker, voice, audio and video note sending
const mockApi = {
  sendMessage: jest.fn().mockResolvedValue({ message_id: 5 }),
  sendPhoto: jest.fn().mockResolvedValue({ message_id: 6 }),
  sendDocument: jest.fn().mockResolvedValue({ message_id: 7 }),
  sendVideo: jest.fn().mockResolvedValue({ message_id: 8 }),
  sendSticker: jest.fn().mockResolvedValue({ message_id: 9 }),
  sendVoice: jest.fn().mockResolvedValue({ message_id: 10 }),
  sendAudio: jest.fn().mockResolvedValue({ message_id: 11 }),
  sendVideoNote: jest.fn().mockResolvedValue({ message_id: 12 }),
  setMyCommands: jest.fn().mockResolvedValue(true),
  getChat: jest.fn().mockResolvedValue({ id: -100123, type: 'supergroup' }),
  getMe: jest.fn().mockResolvedValue({ id: 4242, username: 'dummy_bot' }),
  getChatMember: jest.fn().mockResolvedValue({ status: 'administrator' }),
  config: { use: jest.fn() },
};

jest.mock('grammy', () => ({
  Bot: jest.fn().mockImplementation(() => ({
    init: jest.fn().mockResolvedValue({}),
    api: mockApi,
    botInfo: { username: 'dummy_bot' },
    use: jest.fn(),
    command: jest.fn(),
    on: jest.fn(),
    hears: jest.fn(),
    catch: jest.fn(),
    start: jest.fn(),
  })),
  session: jest.fn(() => (_ctx: unknown, next: () => unknown) => next()),
}));
jest.mock('@grammyjs/transformer-throttler', () => ({ apiThrottler: () => jest.fn() }));
jest.mock('../src/middleware', () => ({ reply: jest.fn() }));
jest.mock('../src/permissions', () => ({ checkPermissions: jest.fn() }));
jest.mock('../src/inline', () => ({ initInline: jest.fn().mockReturnValue([]) }));
jest.mock('../src/handlers', () => ({ registerCommonHandlers: jest.fn() }));
jest.mock('../src/cache', () => ({
  __esModule: true,
  default: {
    config: {
      staffchat_id: '-100123',
      staffchat_type: 'telegram',
      staffchat_thread_id: null,
      dev_mode: false,
      register_commands: false,
    },
  },
}));

import cache from '../src/cache';
import * as log from '../src/logger';
import TelegramAddon from '../src/addons/telegram';

describe('TelegramAddon', () => {
  const addon = TelegramAddon.getInstance('token');

  beforeEach(() => {
    jest.clearAllMocks();
    cache.config.staffchat_thread_id = null;
    cache.config.register_commands = false;
  });

  it('sends plain messages without a thread id by default', async () => {
    const id = await addon.sendMessage('-100123', 'hi', { parse_mode: 'HTML' });
    expect(id).toBe('5');
    expect(mockApi.sendMessage).toHaveBeenCalledWith('-100123', 'hi', expect.not.objectContaining({ message_thread_id: expect.anything() }));
  });

  it('adds message_thread_id for the staff chat when staffchat_thread_id is set (#183)', async () => {
    cache.config.staffchat_thread_id = 42;
    await addon.sendMessage('-100123', 'hi');
    expect(mockApi.sendMessage.mock.calls[0][2]).toMatchObject({ message_thread_id: 42 });

    await addon.sendPhoto('-100123', 'photo', { caption: 'c' });
    expect(mockApi.sendPhoto.mock.calls[0][2]).toMatchObject({ message_thread_id: 42, caption: 'c' });

    await addon.sendDocument('-100123', 'doc', {});
    expect(mockApi.sendDocument.mock.calls[0][2]).toMatchObject({ message_thread_id: 42 });

    await addon.sendVideo('-100123', 'vid', {});
    expect(mockApi.sendVideo.mock.calls[0][2]).toMatchObject({ message_thread_id: 42 });
  });

  it('leaves user chats and explicit thread ids untouched', async () => {
    cache.config.staffchat_thread_id = 42;
    await addon.sendMessage('555', 'hi');
    expect(mockApi.sendMessage.mock.calls[0][2]).not.toHaveProperty('message_thread_id');

    await addon.sendMessage('-100123', 'hi', { message_thread_id: 7 });
    expect(mockApi.sendMessage.mock.calls[1][2]).toMatchObject({ message_thread_id: 7 });
  });

  it('converts legacy Markdown to HTML', async () => {
    await addon.sendMessage('555', 'hi', { parse_mode: 'Markdown' });
    expect(mockApi.sendMessage.mock.calls[0][2]).toMatchObject({ parse_mode: 'HTML' });
  });

  describe('when Telegram cannot parse the formatting', () => {
    const parseError = (detail: string) =>
      Object.assign(new Error('Call to sendMessage failed!'), {
        error_code: 400,
        description: `Bad Request: can't parse entities: ${detail}`,
      });

    it('delivers the message as plain text instead of losing it', async () => {
      const logged = [jest.spyOn(log, 'error'), jest.spyOn(log, 'info')];
      cache.config.staffchat_thread_id = 42;
      mockApi.sendMessage.mockRejectedValueOnce(parseError('Unsupported start tag "timeout" at byte offset 40'));
      const text = 'Ticket #T000001 from Ann\n\nI get <timeout> & a &lt; sign';

      await expect(addon.sendMessage('-100123', text, { parse_mode: 'Markdown' })).resolves.toBe('5');

      expect(mockApi.sendMessage).toHaveBeenCalledTimes(2);
      const [chatId, sentText, options] = mockApi.sendMessage.mock.calls[1];
      expect(chatId).toBe('-100123');
      expect(sentText).toBe(text);
      expect(options).not.toHaveProperty('parse_mode');
      expect(options).toMatchObject({ message_thread_id: 42 });
      // Telegram's error quotes the message, so neither may end up in the log
      expect(logged[1]).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logged.map((spy) => spy.mock.calls))).not.toContain('timeout');
      logged.forEach((spy) => spy.mockRestore());
    });

    it.each([
      ['MarkdownV2', 'Ticket #T000001 from Ann\n\nv1\\.2 \\(new\\) C:\\\\tmp', 'Ticket #T000001 from Ann\n\nv1.2 (new) C:\\tmp'],
      ['HTML', '<b>Ann &amp; Bob &lt;3 &amp;lt;', '<b>Ann & Bob <3 &lt;'],
    ])('removes the %s escaping from the plain text', async (mode, text, expected) => {
      mockApi.sendMessage.mockRejectedValueOnce(parseError('some detail'));
      await addon.sendMessage('555', text, { parse_mode: mode });
      expect(mockApi.sendMessage.mock.calls[1][1]).toBe(expected);
    });

    it('keeps buttons and leaves the options of the caller alone', async () => {
      mockApi.sendMessage.mockRejectedValueOnce(parseError('some detail'));
      const options = { parse_mode: 'HTML', reply_markup: { inline_keyboard: [] as unknown[] } };
      await addon.sendMessage('555', '1 < 2', options);
      expect(mockApi.sendMessage.mock.calls[1][2]).toMatchObject({ reply_markup: { inline_keyboard: [] } });
      expect(options.parse_mode).toBe('HTML');
    });

    it('does not resend after other errors or when no formatting was requested', async () => {
      const blocked = Object.assign(new Error('blocked'), {
        error_code: 403, description: 'Forbidden: bot was blocked by the user',
      });
      mockApi.sendMessage.mockRejectedValueOnce(blocked);
      await expect(addon.sendMessage('555', 'hi', { parse_mode: 'HTML' })).rejects.toBe(blocked);
      expect(mockApi.sendMessage).toHaveBeenCalledTimes(1);

      const unparsable = parseError('some detail');
      mockApi.sendMessage.mockRejectedValueOnce(unparsable);
      await expect(addon.sendMessage('555', 'hi')).rejects.toBe(unparsable);
      expect(mockApi.sendMessage).toHaveBeenCalledTimes(2);
    });
  });

  it('sends stickers and returns the message id (#107)', async () => {
    cache.config.staffchat_thread_id = 42;
    const id = await addon.sendSticker('-100123', 'file-1');
    expect(id).toBe('9');
    expect(mockApi.sendSticker).toHaveBeenCalledWith('-100123', 'file-1', { message_thread_id: 42 });
  });

  it('swallows sticker errors', async () => {
    mockApi.sendSticker.mockRejectedValueOnce(new Error('boom'));
    await expect(addon.sendSticker('555', 'file-1')).resolves.toBeNull();
  });

  it('sends voice notes, audio and round videos to the staff topic and returns the message id', async () => {
    cache.config.staffchat_thread_id = 42;
    expect(await addon.sendVoice('-100123', 'voice-1', { caption: 'c' })).toBe('10');
    expect(mockApi.sendVoice).toHaveBeenCalledWith('-100123', 'voice-1', { caption: 'c', message_thread_id: 42 });
    expect(await addon.sendAudio('-100123', 'audio-1', {})).toBe('11');
    expect(mockApi.sendAudio).toHaveBeenCalledWith('-100123', 'audio-1', { message_thread_id: 42 });
    expect(await addon.sendVideoNote('555', 'note-1')).toBe('12');
    expect(mockApi.sendVideoNote).toHaveBeenCalledWith('555', 'note-1', {});
  });

  it('swallows voice, audio and video note errors', async () => {
    mockApi.sendVoice.mockRejectedValueOnce(new Error('boom'));
    mockApi.sendAudio.mockRejectedValueOnce(new Error('boom'));
    mockApi.sendVideoNote.mockRejectedValueOnce(new Error('boom'));
    await expect(addon.sendVoice('555', 'voice-1')).resolves.toBeNull();
    await expect(addon.sendAudio('555', 'audio-1')).resolves.toBeNull();
    await expect(addon.sendVideoNote('555', 'note-1')).resolves.toBeNull();
  });

  it('leaves the command menu alone unless register_commands is set', async () => {
    await addon.registerCommands();
    expect(mockApi.setMyCommands).not.toHaveBeenCalled();
  });

  it('registers user commands for private chats and staff commands for the staff chat', async () => {
    cache.config.register_commands = true;
    await addon.registerCommands();
    expect(mockApi.setMyCommands).toHaveBeenCalledTimes(2);
    const [userCommands, userOptions] = mockApi.setMyCommands.mock.calls[0];
    expect(userOptions).toEqual({ scope: { type: 'all_private_chats' } });
    expect(userCommands.map((c: { command: string }) => c.command)).toContain('start');
    expect(userCommands.map((c: { command: string }) => c.command)).not.toContain('open');
    const [staffCommands, staffOptions] = mockApi.setMyCommands.mock.calls[1];
    expect(staffOptions).toEqual({ scope: { type: 'chat', chat_id: '-100123' } });
    expect(staffCommands.map((c: { command: string }) => c.command)).toContain('open');
  });

  it('skips the staff scope when the staff chat is not on Telegram', async () => {
    cache.config.register_commands = true;
    (cache.config as any).staffchat_type = 'signal';
    await addon.registerCommands();
    (cache.config as any).staffchat_type = 'telegram';
    expect(mockApi.setMyCommands).toHaveBeenCalledTimes(1);
  });

  it('does not throw when Telegram rejects the command menu', async () => {
    cache.config.register_commands = true;
    mockApi.setMyCommands.mockRejectedValueOnce(new Error('chat not found'));
    await expect(addon.registerCommands()).resolves.toBeUndefined();
  });

  it('looks up the Telegram staff chat on startup', async () => {
    await expect(addon.checkStaffChat()).resolves.toBe(true);
    expect(mockApi.getChat).toHaveBeenCalledWith('-100123');
    expect(mockApi.getChatMember).toHaveBeenCalledWith('-100123', 4242);
  });

  it('reports a staff chat the bot is in but may not post to', async () => {
    mockApi.getChat.mockResolvedValueOnce({ id: -100123, type: 'supergroup', permissions: { can_send_messages: false } });
    mockApi.getChatMember.mockResolvedValueOnce({ status: 'member' });
    await expect(addon.checkStaffChat()).resolves.toBe(false);
  });

  it('skips the staff chat lookup when the staff chat is not on Telegram', async () => {
    (cache.config as any).staffchat_type = 'signal';
    await expect(addon.checkStaffChat()).resolves.toBe(false);
    (cache.config as any).staffchat_type = 'telegram';
    expect(mockApi.getChat).not.toHaveBeenCalled();
  });
});
