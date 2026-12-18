/**
 * Startup check that the bot can reach the Telegram staff chat.
 *
 * A wrong staffchat_id, a bot that was never added to (or was removed from) the
 * group, or a group that Telegram upgraded to a supergroup (new id) otherwise
 * only shows up when the first ticket fails to reach staff.
 */

import * as log from '../../logger';

interface TelegramApiError {
  error_code?: number;
  description?: string;
  parameters?: { migrate_to_chat_id?: number };
  message?: string;
}

/**
 * Turns a getChat error into a hint the operator can act on. Never includes the
 * chat id itself.
 */
export function describeStaffChatError(err: unknown): string {
  const e = (err ?? {}) as TelegramApiError;
  const description = String(e.description ?? e.message ?? err ?? '');
  const lower = description.toLowerCase();

  if (e.parameters?.migrate_to_chat_id || lower.includes('upgraded to a supergroup')) {
    return 'The staff group was upgraded to a supergroup and now has a new id. ' +
      'Send /id in the staff group and put the "Group ID" into staffchat_id in config/config.yaml.';
  }
  if (lower.includes('kicked') || lower.includes('not a member') || e.error_code === 403) {
    return 'The bot is not a member of the staff chat (it was removed or never added). ' +
      'Add the bot to the staff group again.';
  }
  if (lower.includes('chat not found')) {
    return 'Telegram does not know the chat in staffchat_id, or the bot is not in it. ' +
      'Add the bot to the staff group, send /id there and copy the "Group ID" ' +
      '(group ids start with "-", supergroup ids with "-100") into staffchat_id.';
  }
  if (e.error_code === undefined) {
    // Network problem (grammY HttpError) rather than an answer from Telegram.
    return `Could not reach Telegram to check the staff chat (${description || 'unknown error'}).`;
  }
  return `Telegram rejected the staff chat lookup (${description || 'unknown error'}). Check staffchat_id.`;
}

/** The parts of Telegram's ChatMember / Chat objects this check reads. */
interface StaffChatMember {
  status?: string;
  can_send_messages?: boolean;
  can_post_messages?: boolean;
  [permission: string]: unknown;
}

interface StaffChatInfo {
  type?: string;
  is_forum?: boolean;
  permissions?: Record<string, unknown>;
}

/** Media permissions the bot needs to forward files, with the word used in the log. */
const MEDIA_PERMISSIONS: [string, string][] = [
  ['can_send_photos', 'photos'],
  ['can_send_videos', 'videos'],
  ['can_send_documents', 'documents'],
  ['can_send_audios', 'audio files'],
  ['can_send_voice_notes', 'voice notes'],
  ['can_send_video_notes', 'round videos'],
  ['can_send_other_messages', 'stickers'],
];

export interface StaffChatAccess {
  /** Problems that stop staff messages from arriving at all. */
  errors: string[];
  /** Problems that only affect some messages or settings. */
  warnings: string[];
}

/**
 * Works out from the staff chat and the bot's membership in it whether the bot
 * may post there. Admins and the owner may always post; a regular member is
 * bound by the group's default permissions, a restricted member by both its own
 * and the group's (an exception can only take rights away, not add them).
 */
export function describeStaffChatAccess(
  chat: StaffChatInfo,
  member: StaffChatMember,
  threadId?: unknown,
): StaffChatAccess {
  const errors: string[] = [];
  const warnings: string[] = [];
  const status = member?.status;
  const permissions = chat?.permissions ?? {};

  if (status === 'left' || status === 'kicked' || (status === 'restricted' && member.is_member === false)) {
    errors.push('The bot is not a member of the staff chat (it was removed or never added). ' +
      'Add the bot to the staff group again.');
  } else if (chat?.type === 'channel') {
    if (status !== 'creator' && !(status === 'administrator' && member.can_post_messages !== false)) {
      errors.push('The staff chat is a channel, where only admins can post. ' +
        'Make the bot an admin with the "Post messages" right, or use a group as staff chat.');
    }
  } else if (status === 'member' || status === 'restricted') {
    // The group's defaults apply to everyone; a restricted member's own limits come on top.
    const allowed = (key: string): boolean =>
      permissions[key] !== false && (status !== 'restricted' || member[key] !== false);
    if (!allowed('can_send_messages')) {
      errors.push(permissions.can_send_messages !== false ?
        'The bot is muted in the staff chat. Lift the restriction for the bot in the group settings, ' +
          'or make the bot an admin.' :
        'Only admins may send messages in the staff chat. Make the bot an admin of the staff group, ' +
          'or allow members to send messages.');
    } else {
      const blocked = MEDIA_PERMISSIONS.filter(([key]) => !allowed(key)).map(([, name]) => name);
      if (blocked.length) {
        warnings.push(`The bot may not send ${blocked.join(', ')} in the staff chat, so users' ` +
          'files of these kinds will not reach staff. Allow them for the bot (or all members) in the ' +
          'group settings, or make the bot an admin.');
      }
    }
  }

  if (threadId !== null && threadId !== undefined && threadId !== '' && chat?.type !== 'channel' &&
    chat?.is_forum !== true) {
    warnings.push('staffchat_thread_id is set, but the staff group has no topics enabled. ' +
      'Turn on topics in the group settings, or set staffchat_thread_id: null.');
  }

  return { errors, warnings };
}

export interface StaffChatCheckOptions {
  /** Looks up the bot's own membership in the chat; without it only getChat runs. */
  getBotMember?: (chatId: string) => Promise<unknown>;
  /** The configured staffchat_thread_id. */
  threadId?: unknown;
}

/**
 * Looks up the staff chat once and logs an error with a fix when the bot cannot
 * reach it or is not allowed to post there. Returns whether staff messages can
 * be delivered. Never throws: the bot keeps running either way.
 */
export async function checkStaffChat(
  getChat: (chatId: string) => Promise<unknown>,
  staffchatId: unknown,
  options: StaffChatCheckOptions = {},
): Promise<boolean> {
  const chatId = String(staffchatId ?? '').trim();
  // Missing ids and sample placeholders are reported by the config checks.
  if (!/^-?\d+$/.test(chatId)) return false;
  let chat: StaffChatInfo;
  try {
    chat = ((await getChat(chatId)) ?? {}) as StaffChatInfo;
  } catch (err) {
    log.error(`Staff messages cannot be delivered: ${describeStaffChatError(err)}`);
    return false;
  }

  if (options.getBotMember) {
    let member: StaffChatMember | null;
    try {
      member = ((await options.getBotMember(chatId)) ?? {}) as StaffChatMember;
    } catch (err) {
      // The chat itself is reachable; don't turn a failed extra lookup into an error.
      log.error(`Could not check the bot's permissions in the staff chat: ${describeStaffChatError(err)}`);
      member = null;
    }
    if (member) {
      const { errors, warnings } = describeStaffChatAccess(chat, member, options.threadId);
      warnings.forEach((w) => log.error(`Staff chat check: ${w}`));
      if (errors.length) {
        errors.forEach((e) => log.error(`Staff messages cannot be delivered: ${e}`));
        return false;
      }
    }
  }

  log.info('Staff chat check passed: the bot can reach the Telegram staff chat.');
  return true;
}
