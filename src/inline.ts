import { Context, Messenger, ModeData } from './interfaces';
import TelegramAddon from './addons/telegram';
import cache from './cache';
import * as db from './db';
import { ISupportee } from './db';
import { mayHandle, staffGroups } from './staffgroup';
import * as middleware from './middleware';
import * as team from './team';
import * as log from './logger'

/**
 * Helper function for reply keyboard.
 */
const replyKeyboard = (keys: any[]) => ({
  parse_mode: cache.config.parse_mode,
  reply_markup: { keyboard: keys },
});

/**
 * Helper function to remove keyboard.
 */
const removeKeyboard = () => ({
  parse_mode: cache.config.parse_mode,
  reply_markup: { remove_keyboard: true },
});

/**
 * Creates a handler for category selection (without subgroups).
 *
 * @param category - The category object from config.
 * @returns A function that handles category selection.
 */
const createCategoryHandler = (category: any) => (ctx: Context) => {
  ctx.session.mode = '';
  ctx.session.modeData = {} as ModeData;
  // `msg` is optional; an empty one (`msg:`) counts as not set
  if (category.msg) {
    middleware.reply(ctx, category.msg);
  } else {
    middleware.reply(
      ctx,
      `${cache.config.language.msgForwarding}\n*${category.name}*`,
      removeKeyboard()
    );
  }
  ctx.session.group = category.group_id;
  ctx.session.groupTag = category.tag || '';
  ctx.session.groupCategory = category.name;
};

/**
 * Creates a handler for subcategory selection.
 *
 * @param category - The parent category object.
 * @param subgroup - The subgroup object.
 * @param displayName - The display name for the subcategory.
 * @returns A function that handles subcategory selection.
 */
const createSubcategoryHandler = (category: any, subgroup: any, displayName: string) => (ctx: Context) => {
  ctx.session.mode = '';
  ctx.session.modeData = {} as ModeData;
  middleware.reply(
    ctx,
    `${cache.config.language.msgForwarding}\n*${displayName}*`,
    removeKeyboard()
  );
  ctx.session.group = subgroup.group_id;
  ctx.session.groupCategory = subgroup.name;
};

/**
 * Initializes inline keyboard buttons and event handlers for categories and subgroups.
 *
 * @param bot - Instance of the Telegram addon.
 * @returns An array of keys for the inline keyboard.
 */
function initInline(bot: TelegramAddon) {
  const keys: string[][] = [];
  const { categories, language } = cache.config;

  if (categories === undefined) {
    return keys;
  }
  for (const category of categories) {
    keys.push([category.name]);

    // If there are no subgroups, register category handlers directly.
    if (!Array.isArray(category.subgroups) || category.subgroups.length === 0) {
      // Create a start command string by removing special characters and limiting length.
      const startStr = `/start ${category.name.replace(/[\[\]\:\ "]/g, '').substring(0, 63)}`;
      const handler = createCategoryHandler(category);

      bot.hears(startStr, handler);
      bot.hears(category.name, handler);
      continue;
    }

    // Process subgroups.
    const subKeys: string[][] = [];
    for (const subgroup of category.subgroups) {
      const fullDisplayName = `${category.name}: ${subgroup.name}`;
      // For consistency with original code, wrap display name in an array.
      const fullNameKey = [fullDisplayName];
      subKeys.push(fullNameKey);

      // Generate a start command string for the subcategory.
      const startStr = `/start ${JSON.stringify(fullNameKey)
        .replace(/[\[\]\:\ "]/g, '')
        .substring(0, 63)}`;

      const subHandler = createSubcategoryHandler(category, subgroup, fullDisplayName);
      bot.hears(startStr, subHandler);
      bot.hears(fullNameKey, subHandler);
    }

    // Append a "back" option.
    subKeys.push([language.back]);

    // When the category name is heard, display its subcategories.
    bot.hears(category.name, (ctx: Context) => {
      ctx.session.mode = '';
      ctx.session.modeData = {} as ModeData;
      middleware.reply(ctx, language.whatSubCategory, replyKeyboard(subKeys));
    });
  }
  return keys;
}

interface PrivateButton {
  /** The person the button writes to. */
  userid: string;
  ticketid: string;
  /** Only buttons of version 6.4.0 and earlier have it. */
  name?: string;
}

/** Reads what a "Reply Private" button carries. */
function parsePrivateButton(data = ''): PrivateButton | null {
  const ids = data.match(/^private:(.+):(\d+)$/);
  if (ids) return { userid: ids[1], ticketid: ids[2] };
  // Buttons from before also had the name, which may contain the separator, and the category
  const parts = data.split('---');
  if (parts.length < 4 || !/^\d+$/.test(parts[parts.length - 1])) return null;
  return { userid: parts[0], ticketid: parts[parts.length - 1], name: parts.slice(1, -2).join('---') };
}

/**
 * Whether the message a button belongs to has this button. Telegram leaves the keyboard out
 * when the message is no longer available to the bot.
 */
function isOnMessage({ data, message }: Context['callbackQuery']): boolean {
  const keyboard = message?.reply_markup?.inline_keyboard;
  return !keyboard || keyboard.flat().some((button) => button.callback_data === data);
}

/**
 * Asks Telegram whether a person is in one of the staff groups of a ticket.
 *
 * @returns null when Telegram does not tell, for example because the group hides its members.
 */
async function isInStaffGroup(ticket: ISupportee, userId: string): Promise<boolean | null> {
  let unknown = false;
  for (const groupId of staffGroups(ticket)) {
    try {
      const member = await TelegramAddon.getInstance().bot.api.getChatMember(groupId, Number(userId));
      if (['creator', 'administrator', 'member'].includes(member.status)) return true;
      if (member.status === 'restricted' && member.is_member) return true;
    } catch (err) {
      unknown = true;
      log.error('Could not look up a group member:', err instanceof Error ? err.message : err);
    }
  }
  return unknown ? null : false;
}

/**
 * Checks who may use a "Reply Private" button.
 *
 * - In a group: staff of the ticket, who write to its customer.
 * - In a private chat: the ticket's customer and the staff member for whom the bot opened
 *   the private chat, who write to each other.
 *
 * @returns The id of the staff member, or null when this person may not use the button.
 */
async function privateChatStaff(ctx: Context, button: PrivateButton, ticket: ISupportee): Promise<string | null> {
  const presser = String(ctx.callbackQuery.from.id);
  const customer = String(ticket.userid);
  const toCustomer = button.userid === customer;
  if (toCustomer && mayHandle(ctx, ticket)) return presser;
  if (ctx.chat.type !== 'private' || (!toCustomer && presser !== customer)) return null;

  const staffId = toCustomer ? presser : button.userid;
  const inGroup = await isInStaffGroup(ticket, staffId);
  if (ticket.private_staff?.includes(staffId)) return inGroup === false ? null : staffId;
  // Up to version 6.4.0 the bot did not remember for whom it opened a private chat
  return button.name !== undefined && inGroup ? staffId : null;
}

/** Asks Telegram for the first name of a person. */
async function firstName(userId: string): Promise<string> {
  try {
    const chat = await TelegramAddon.getInstance().bot.api.getChat(userId);
    return chat.first_name ?? '';
  } catch (err) {
    log.error('Could not look up a name:', err instanceof Error ? err.message : err);
    return '';
  }
}

/**
 * Handles callback queries (assignment, private chat, CSAT).
 */
async function callbackQuery(ctx: Context) {
  const data = ctx.callbackQuery.data;

  // Handle assignment callbacks: assign:<staff_id>:<ticketId>
  if (data && data.startsWith('assign:')) {
    const parts = data.split(':');
    const staffId = parts[1];
    const ticketId = parseInt(parts[2]);

    if (!team.canPerformAction(ctx.callbackQuery.from.id.toString(), 'assign')) {
      await ctx.answerCbQuery('You cannot assign tickets.', true);
      return;
    }

    await team.assignTicketCommand(ctx, staffId, ticketId);
    await ctx.answerCbQuery('Ticket assigned!', true);
    return;
  }

  // Handle unassign callback: unassign:<ticketId>
  if (data && data.startsWith('unassign:')) {
    const parts = data.split(':');
    const ticketId = parseInt(parts[1]);

    if (!team.canPerformAction(ctx.callbackQuery.from.id.toString(), 'assign')) {
      await ctx.answerCbQuery('You cannot unassign tickets.', true);
      return;
    }

    await team.unassignTicketCommand(ctx, ticketId);
    await ctx.answerCbQuery('Ticket unassigned.', true);
    return;
  }

  // End callback session if data equals 'R'
  if (data === 'R') {
    ctx.session.mode = '';
    ctx.session.modeData = {} as ModeData;
    middleware.reply(ctx, cache.config.language.prvChatEnded).catch(log.error);
    await ctx.answerCbQuery();
    return;
  }

  const button = isOnMessage(ctx.callbackQuery) ? parsePrivateButton(data) : null;
  const ticket = button && await db.findTicket(Number(button.ticketid));
  const staffId = ticket && await privateChatStaff(ctx, button, ticket);
  if (!staffId) {
    await ctx.answerCbQuery(cache.config.language.prvChatNotAvailable, true);
    return;
  }
  const { userid, ticketid } = button;
  const toCustomer = String(ticket.userid) === userid;

  ctx.session.mode = 'private_reply';
  ctx.session.modeData = {
    ticketid,
    userid,
    name: (toCustomer && ticket.name) || button.name || await firstName(userid),
    category: ticket.category ?? '',
    staff: toCustomer,
  };

  const messageText =
    ctx.chat.type !== 'private'
      ? `${cache.config.language.ticket} #T${ticketid.toString().padStart(6, '0')}\n\n${cache.config.language.prvChatOpened}`
      : cache.config.language.prvChatOpenedCustomer;

  const opened = await middleware.sendMessage(ctx.callbackQuery.from.id, Messenger.TELEGRAM, messageText, {
    parse_mode: cache.config.parse_mode,
    reply_markup: {
      html: '',
      inline_keyboard: [
        [
          {
            text: cache.config.language.prvChatEnd,
            callback_data: 'R',
          },
        ],
      ],
    },
  }).then(() => true, (err) => {
    log.error('Could not open the private chat:', err instanceof Error ? err.message : err);
    return false;
  });

  // Telegram lets a bot write only to people who have started it
  if (opened) {
    await db.addPrivateStaff(ticket.ticketId, staffId).catch(log.error);
  } else {
    ctx.session.mode = '';
    ctx.session.modeData = {} as ModeData;
  }
  const { instructionsSent, prvChatStartFirst } = cache.config.language;
  await ctx.answerCbQuery(opened ? instructionsSent : prvChatStartFirst, true);
}

export { callbackQuery, initInline, replyKeyboard, removeKeyboard };
