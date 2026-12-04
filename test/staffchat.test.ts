// Tests for the startup staff chat check (wrong staffchat_id, bot not in the group, supergroup upgrade)
jest.mock('../src/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

import * as log from '../src/logger';
import { checkStaffChat, describeStaffChatError } from '../src/addons/telegram/staffchat';

const telegramError = (error_code: number, description: string, parameters?: object) =>
  Object.assign(new Error(description), { error_code, description, parameters });

describe('describeStaffChatError', () => {
  it('explains a group that was upgraded to a supergroup', () => {
    const err = telegramError(400, 'Bad Request: group chat was upgraded to a supergroup chat', {
      migrate_to_chat_id: -1001234567890,
    });
    const hint = describeStaffChatError(err);
    expect(hint).toMatch(/upgraded to a supergroup/);
    expect(hint).toMatch(/\/id/);
    // The new id stays out of the log
    expect(hint).not.toContain('1234567890');
  });

  it('explains an unknown chat id', () => {
    expect(describeStaffChatError(telegramError(400, 'Bad Request: chat not found')))
      .toMatch(/does not know the chat in staffchat_id/);
  });

  it('explains a bot that was removed from the group', () => {
    expect(describeStaffChatError(telegramError(403, 'Forbidden: bot was kicked from the supergroup chat')))
      .toMatch(/not a member of the staff chat/);
  });

  it('tells network problems apart from Telegram answers', () => {
    expect(describeStaffChatError(new Error('Network request for \'getChat\' failed!')))
      .toMatch(/Could not reach Telegram/);
    expect(describeStaffChatError(telegramError(400, 'Bad Request: something else')))
      .toMatch(/Telegram rejected the staff chat lookup \(Bad Request: something else\)/);
  });
});

describe('checkStaffChat', () => {
  beforeEach(() => jest.clearAllMocks());

  it('logs success when the staff chat is reachable', async () => {
    const getChat = jest.fn().mockResolvedValue({ id: -100123, type: 'supergroup' });
    await expect(checkStaffChat(getChat, -100123)).resolves.toBe(true);
    expect(getChat).toHaveBeenCalledWith('-100123');
    expect(log.info).toHaveBeenCalledWith(expect.stringMatching(/Staff chat check passed/));
    expect(log.error).not.toHaveBeenCalled();
  });

  it('logs an actionable error instead of throwing when the lookup fails', async () => {
    const getChat = jest.fn().mockRejectedValue(telegramError(400, 'Bad Request: chat not found'));
    await expect(checkStaffChat(getChat, '-100123')).resolves.toBe(false);
    expect(log.error).toHaveBeenCalledWith(expect.stringMatching(/^Staff messages cannot be delivered: .*staffchat_id/));
  });

  it('skips missing ids and sample placeholders, which the config checks report', async () => {
    const getChat = jest.fn();
    await expect(checkStaffChat(getChat, 'SUPERGROUP_CHAT_ID')).resolves.toBe(false);
    await expect(checkStaffChat(getChat, undefined)).resolves.toBe(false);
    expect(getChat).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });
});
