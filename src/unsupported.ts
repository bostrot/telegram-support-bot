import cache from './cache';
import { reply } from './middleware';
import { Context } from './interfaces';

/**
 * Telegram message types the bot cannot forward to staff. Until now a user sending one
 * of these (a shared location, a contact card, a poll, a dice roll ...) got no reply at
 * all and kept waiting for an answer that could never come. `message:location` also covers
 * venues, which carry a location. Only new messages are matched, never edits: a live
 * location sends an `edited_message` every few seconds and must not repeat the notice.
 */
export const UNSUPPORTED_MESSAGE_FILTERS = [
  'message:location',
  'message:contact',
  'message:poll',
  'message:dice',
  'message:game',
  'message:checklist',
  'message:story',
  'message:giveaway',
  'message:paid_media',
];

/**
 * Tells a user in a private chat that this kind of message can't reach the support team.
 * Staff chats and groups stay quiet, and an empty `language.unsupportedMessage` turns the
 * notice off (the old silent behaviour). The text is sent as plain text, so it can't break
 * on parse_mode escaping rules (an unescaped "." is an error in MarkdownV2).
 */
export async function handleUnsupportedMessage(ctx: Context): Promise<void> {
  if (ctx.chat?.type !== 'private' || ctx.session?.admin) return;
  const text = cache.config.language?.unsupportedMessage;
  if (!text) return;
  await reply(ctx, text, {});
}
