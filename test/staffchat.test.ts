// Tests for the startup staff chat check (wrong staffchat_id, bot not in the group, supergroup upgrade)
jest.mock('../src/logger', () => ({ info: jest.fn(), error: jest.fn() }));

import * as log from '../src/logger';
import { checkStaffChat, describeStaffChatAccess, describeStaffChatError } from '../src/addons/telegram/staffchat';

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

describe('describeStaffChatAccess', () => {
  const group = (permissions: object = {}, extra: object = {}) =>
    ({ type: 'supergroup', permissions: { can_send_messages: true, ...permissions }, ...extra });

  it('finds nothing wrong for an admin bot, even in an admins-only group', () => {
    expect(describeStaffChatAccess(group({ can_send_messages: false }), { status: 'administrator' }))
      .toEqual({ errors: [], warnings: [] });
  });

  it('finds nothing wrong for a member bot in a group where members may post', () => {
    expect(describeStaffChatAccess(group(), { status: 'member' })).toEqual({ errors: [], warnings: [] });
  });

  it('reports an admins-only group when the bot is a regular member', () => {
    const { errors } = describeStaffChatAccess(group({ can_send_messages: false }), { status: 'member' });
    expect(errors).toEqual([expect.stringMatching(/Only admins may send messages.*Make the bot an admin/)]);
  });

  it('reports a muted bot', () => {
    const { errors } = describeStaffChatAccess(group(), {
      status: 'restricted', is_member: true, can_send_messages: false,
    });
    expect(errors).toEqual([expect.stringMatching(/The bot is muted in the staff chat/)]);
  });

  it('reports a restricted bot that is no longer in the group as not a member', () => {
    const { errors } = describeStaffChatAccess(group(), { status: 'restricted', is_member: false });
    expect(errors).toEqual([expect.stringMatching(/not a member of the staff chat/)]);
  });

  it('reports a bot that left or was removed', () => {
    expect(describeStaffChatAccess(group(), { status: 'left' }).errors)
      .toEqual([expect.stringMatching(/not a member/)]);
    expect(describeStaffChatAccess(group(), { status: 'kicked' }).errors)
      .toEqual([expect.stringMatching(/not a member/)]);
  });

  it('warns about blocked media types, naming them', () => {
    const { errors, warnings } = describeStaffChatAccess(
      group({ can_send_photos: false, can_send_voice_notes: false }), { status: 'member' });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/may not send photos, voice notes in the staff chat/)]);
  });

  it('applies both the restricted bot\'s own permissions and the group defaults', () => {
    const { warnings } = describeStaffChatAccess(group({ can_send_documents: false }), {
      status: 'restricted', is_member: true, can_send_messages: true, can_send_documents: true,
      can_send_videos: false,
    });
    expect(warnings).toEqual([expect.stringMatching(/may not send videos, documents in/)]);
  });

  it('reports an admins-only group even when the restricted bot may send messages itself', () => {
    const { errors } = describeStaffChatAccess(group({ can_send_messages: false }), {
      status: 'restricted', is_member: true, can_send_messages: true,
    });
    expect(errors).toEqual([expect.stringMatching(/Only admins may send messages/)]);
  });

  it('reports a channel where the bot is not allowed to post', () => {
    expect(describeStaffChatAccess({ type: 'channel' }, { status: 'member' }).errors)
      .toEqual([expect.stringMatching(/channel, where only admins can post/)]);
    expect(describeStaffChatAccess({ type: 'channel' }, { status: 'administrator', can_post_messages: false }).errors)
      .toHaveLength(1);
    expect(describeStaffChatAccess({ type: 'channel' }, { status: 'administrator', can_post_messages: true }).errors)
      .toEqual([]);
  });

  it('warns when staffchat_thread_id is set but the group has no topics', () => {
    expect(describeStaffChatAccess(group(), { status: 'administrator' }, 42).warnings)
      .toEqual([expect.stringMatching(/staffchat_thread_id is set, but the staff group has no topics/)]);
    expect(describeStaffChatAccess(group({}, { is_forum: true }), { status: 'administrator' }, 42).warnings)
      .toEqual([]);
    expect(describeStaffChatAccess(group(), { status: 'administrator' }, null).warnings).toEqual([]);
  });
});

describe('checkStaffChat with the bot\'s permissions', () => {
  beforeEach(() => jest.clearAllMocks());
  const getChat = () => jest.fn().mockResolvedValue({
    id: -100123, type: 'supergroup', permissions: { can_send_messages: false },
  });

  it('logs an error and returns false when the bot may not post', async () => {
    const getBotMember = jest.fn().mockResolvedValue({ status: 'member' });
    await expect(checkStaffChat(getChat(), '-100123', { getBotMember })).resolves.toBe(false);
    expect(getBotMember).toHaveBeenCalledWith('-100123');
    expect(log.error).toHaveBeenCalledWith(expect.stringMatching(/^Staff messages cannot be delivered: Only admins/));
    expect(log.info).not.toHaveBeenCalled();
  });

  it('passes for an admin bot', async () => {
    const getBotMember = jest.fn().mockResolvedValue({ status: 'administrator' });
    await expect(checkStaffChat(getChat(), '-100123', { getBotMember })).resolves.toBe(true);
    expect(log.info).toHaveBeenCalledWith(expect.stringMatching(/Staff chat check passed/));
    expect(log.error).not.toHaveBeenCalled();
  });

  it('logs warnings but still passes when only media or topics are affected', async () => {
    const chat = jest.fn().mockResolvedValue({ type: 'supergroup', permissions: { can_send_photos: false } });
    const getBotMember = jest.fn().mockResolvedValue({ status: 'member' });
    await expect(checkStaffChat(chat, '-100123', { getBotMember, threadId: 7 })).resolves.toBe(true);
    expect(log.info).toHaveBeenCalledWith(expect.stringMatching(/Staff chat check passed/));
    expect(log.error).toHaveBeenCalledWith(expect.stringMatching(/^Staff chat check: The bot may not send photos/));
    expect(log.error).toHaveBeenCalledWith(expect.stringMatching(/^Staff chat check: staffchat_thread_id is set/));
  });

  it('keeps passing when the permission lookup itself fails', async () => {
    const getBotMember = jest.fn().mockRejectedValue(new Error('Network request failed'));
    await expect(checkStaffChat(getChat(), '-100123', { getBotMember })).resolves.toBe(true);
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(expect.stringMatching(/Could not check the bot's permissions/));
  });
});
