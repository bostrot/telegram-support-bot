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

/**
 * Looks up the staff chat once and logs an error with a fix when the bot cannot
 * reach it. Never throws: the bot keeps running either way.
 */
export async function checkStaffChat(
  getChat: (chatId: string) => Promise<unknown>,
  staffchatId: unknown,
): Promise<boolean> {
  const chatId = String(staffchatId ?? '').trim();
  // Missing ids and sample placeholders are reported by the config checks.
  if (!/^-?\d+$/.test(chatId)) return false;
  try {
    await getChat(chatId);
    log.info('Staff chat check passed: the bot can reach the Telegram staff chat.');
    return true;
  } catch (err) {
    log.error(`Staff messages cannot be delivered: ${describeStaffChatError(err)}`);
    return false;
  }
}
