import cache from './cache';
import { Context, Messenger } from './interfaces';
import { ISupportee } from './db';

/** Whether an update comes from the main staff chat, which may do everything. */
export function isMainStaffChat(ctx: Context): boolean {
  return String(ctx.chat.id) === String(cache.config.staffchat_id);
}

/**
 * The names of all categories and sub-categories whose group a chat is. Several of them
 * may share one group, and ids may be quoted in the config or not.
 */
export function ownCategories(chatId: string | number): string[] {
  const { categories } = cache.config;
  if (!Array.isArray(categories)) return [];
  return categories
    .flatMap((category) => category.subgroups ?? [category])
    .filter((group) => String(group.group_id) === String(chatId))
    .map((group) => String(group.name));
}

/** Whether staff in this chat may see and change a ticket: a category group only its own. */
export function mayHandle(ctx: Context, ticket: ISupportee): boolean {
  if (isMainStaffChat(ctx)) return true;
  return Boolean(ticket.category) && ownCategories(ctx.chat.id).includes(String(ticket.category));
}

/** The Telegram groups whose members are staff of a ticket. */
export function staffGroups(ticket: ISupportee): Array<string | number> {
  const { categories, staffchat_id: staffchatId, staffchat_type: staffchatType } = cache.config;
  const own = (Array.isArray(categories) ? categories : [])
    .flatMap((category) => category.subgroups ?? [category])
    .filter((group) => group.group_id && ticket.category && String(group.name) === String(ticket.category))
    .map((group) => group.group_id);
  return staffchatType === Messenger.TELEGRAM ? [staffchatId, ...own] : own;
}

/**
 * Whether the message staff reply to may name a ticket. Outside the main staff chat only
 * the bot's own messages count: anybody can type a ticket number.
 */
export function isTrustedReply(ctx: Context): boolean {
  if (isMainStaffChat(ctx)) return true;
  const author = ctx.message.reply_to_message?.from as { id?: string | number; is_bot: boolean } | undefined;
  // Telegram names the bot itself; Signal only marks messages of the bot's number
  return ctx.me ? String(author?.id) === String(ctx.me.id) : author?.is_bot === true;
}
