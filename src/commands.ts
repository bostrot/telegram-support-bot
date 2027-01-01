import * as db from './db';
import cache from './cache';
import * as middleware from './middleware';
import { Context } from './interfaces';
import { ISupportee } from './db';
import * as log from './logger'
import * as team from './team';
import * as analytics from './analytics';
import * as workflows from './workflows';
import { extractSupporteeId } from './staff';
import * as webhooks from './webhooks';
import { matchArg } from './match';
import { resetSpamLimit } from './spam';
import { encodeRefCode, parseRefCode } from './refcode';
import { isMainStaffChat, isTrustedReply, mayHandle, ownCategories } from './staffgroup';

const escapeRegex = (str: string): string => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const MAIN_CHAT_ONLY = 'This command works only in the main staff chat.';

/**
 * Extracts ticket ID from the reply text.
 */
const extractTicketId = (replyText: string): string | undefined => {
  const { language } = cache.config;
  let match = replyText.match(new RegExp(`#T(.*) ${escapeRegex(language.from)}`));
  if (!match) {
    match = replyText.match(new RegExp(`#T(.*)\\n${escapeRegex(language.from)}`));
  }
  return match ? match[1] : undefined;
};

/**
 * The text of the message a command replies to; photos and files have it as caption. Without
 * one, tells the sender how to use the command and returns null.
 */
const repliedText = (ctx: Context, command: string): string | null => {
  const replied = ctx.message.reply_to_message;
  const text = replied?.text || replied?.caption;
  if (text) return text;
  middleware.reply(ctx, `Reply to a ticket message with /${command}.`, {});
  return null;
};

/**
 * Attempts to find a ticket from a replied message using multiple fallback strategies:
 * 1. Regex extraction of #T ID from text
 * 2. Extract supportee's Telegram ID from forwarded message → DB lookup by user
 * Returns the ticket or null if all methods fail or the ticket is not for this group.
 */
async function resolveTicketFromReply(
  ctx: Context,
  replyText: string,
): Promise<{ ticket: ISupportee; ticketIdStr: string } | null> {
  if (!isTrustedReply(ctx)) return null;

  // Strategy 1: regex extraction from forwarded text
  const extractedId = extractTicketId(replyText);
  if (extractedId) {
    const ticketId = parseInt(extractedId, 10);
    if (ticketId) {
      const ticket = await db.findTicket(ticketId);
      if (ticket) return mayHandle(ctx, ticket) ? { ticket, ticketIdStr: extractedId } : null;
    }
  }

  // Strategy 2: extract supportee Telegram ID from forwarded message → lookup by user
  const supporteeId = extractSupporteeId(replyText);
  if (supporteeId) {
    const ticket = await db.getTicketByUserId(supporteeId, null);
    if (ticket && mayHandle(ctx, ticket)) return { ticket, ticketIdStr: ticket.ticketId.toString() };
  }

  return null;
}

/**
 * The category a change to a person's tickets is limited to: from the main staff chat it
 * applies to all of them, from a category group only to those of the category.
 */
const ownCategory = (ctx: Context, ticket: ISupportee): string =>
  isMainStaffChat(ctx) ? '' : ticket.category ?? '';

/**
 * Display help text depending on whether the user is an admin.
 */
const helpCommand = (ctx: Context): void => {
  const { language, parse_mode } = cache.config;
  let text = ctx.session.admin ? language.helpCommandStaffText : language.helpCommandText;

  // Append new staff commands to help if available
  if (ctx.session.admin) {
    text += `\n\n*Team & Analytics:*\n`;
    text += `/assign <user_id> — Assign ticket to staff member\n`;
    text += `/unassign — Unassign current ticket\n`;
    text += `/tag <tags> — Add tags (comma-separated)\n`;
    text += `/untag <tag> — Remove a tag\n`;
    text += `/priority <low|normal|high|urgent> — Set priority\n`;
    text += `/mute — Mute ticket notifications\n`;
    text += `/unmute — Unmute ticket notifications\n`;
    text += `/note <text> — Add internal note\n`;
    text += `/notes — Show all internal notes\n`;
    text += `/staff — List staff members\n`;
    text += `/stats — Show analytics stats\n`;
    text += `/templates — List canned responses\n`;
    text += `/ticket <id> — Show ticket details\n`;
    if (cache.config.ticket_ref_codes) {
      text += `/ref <code> — Look up a ticket by reference code\n`;
    }
    if (cache.config.allow_broadcast && isMainStaffChat(ctx)) {
      text += `/broadcast <text> — Message all users\n`;
    }
  }

  // Custom user commands from config (#84)
  const userCommands = cache.config.user_commands || [];
  if (userCommands.length > 0) {
    text += '\n\n' + userCommands
      .map((c) => `/${c.command}${c.description ? ` — ${c.description}` : ''}`)
      .join('\n');
  }

  middleware.reply(ctx, text, { parse_mode });
};

/**
 * Looks up a custom user command from config (#84).
 */
const findUserCommand = (command: string) => {
  const userCommands = cache.config.user_commands || [];
  const normalized = command.replace(/^\//, '').toLowerCase();
  return userCommands.find((c) => c.command.replace(/^\//, '').toLowerCase() === normalized) ?? null;
};

/**
 * Close all open tickets.
 *
 * @param ctx - The bot context.
 */
const clearCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  if (!isMainStaffChat(ctx)) {
    middleware.reply(ctx, MAIN_CHAT_ONLY);
    return;
  }
  await db.closeAll();
  // Reset the ticket caches
  Object.keys(cache.ticketIDs).forEach(k => delete cache.ticketIDs[k]);
  Object.keys(cache.ticketStatus).forEach(key => delete cache.ticketStatus[key]);
  Object.keys(cache.ticketSent).forEach(key => delete cache.ticketSent[key]);
  middleware.reply(ctx, 'All tickets closed.');
};

/**
 * Display open tickets.
 *
 * @param ctx - The bot context.
 */
const openCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  const { language } = cache.config;
  const groups = ownCategories(ctx.chat.id);

  const userList = await db.open(groups);
  let openTickets = '';
  userList.forEach(ticket => {
    if (ticket.userid != null) {
      let ticketInfo = '';
      const uidStr = ticket.userid.toString();
      if (uidStr.includes('WEB')) {
        ticketInfo = '(web)';
      } else if (uidStr.includes('SIGNAL')) {
        ticketInfo = '(signal)';
      }
      // Mark tickets that already got a staff reply (#137)
      const repliedMark =
        cache.config.show_replied_mark !== false && ticket.first_response_at ? ` ${language.replied}` : '';
      openTickets += `#T${(ticket.ticketId ?? 0).toString().padStart(6, '0')} ${ticketInfo}${repliedMark}\n`;
    }
  });
  await middleware.reply(ctx, `*${language.openTickets}\n\n* ${openTickets}`);
};

/**
 * Close a specific ticket.
 *
 * @param ctx - The bot context.
 */
const closeCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) {
    // Users may close their own ticket when allow_user_close is set (#112)
    if (cache.config.allow_user_close && ctx.chat.type === 'private') {
      await userCloseCommand(ctx);
    }
    return;
  }
  const { language } = cache.config;

  const replyText = repliedText(ctx, 'close');
  if (!replyText) return;
  // Only process if the reply is to a bot message
  if (!ctx.message.reply_to_message.from.is_bot) return;

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket in the replied message.');
    return;
  }
  const { ticket, ticketIdStr } = resolved;

  // Close the resolved ticket itself, on the messenger the user wrote from
  const userId = ticket.userid;
  await db.add(userId, 'closed', ticket.category ?? '', ticket.messenger);
  // Without this event the ticket still counts as open in /stats and the daily summary
  await db.recordAnalyticsEvent('ticket_closed', ticket.ticketId, ctx.from.id.toString(), { closed_by: 'staff' });
  const paddedTicket = ticketIdStr.toString().padStart(6, '0');
  await middleware.reply(ctx, `${language.ticket} #T${paddedTicket} ${language.closed}`);
  await middleware.sendMessage(
    userId,
    ticket.messenger,
    `${language.ticket} #T${paddedTicket} ${language.closed}\n\n${language.ticketClosed}`,
  ).catch(log.error);
  delete cache.ticketIDs[userId];
  delete cache.ticketStatus[userId];
  resetSpamLimit(userId);
};

/**
 * Lets a user close their own open ticket (allow_user_close, #112).
 */
const userCloseCommand = async (ctx: Context): Promise<void> => {
  const { language } = cache.config;
  const userId = ctx.from.id.toString();
  const ticket = await db.getTicketByUserId(userId, ctx.session.groupCategory);
  if (!ticket || ticket.status !== 'open') {
    await middleware.reply(ctx, language.ticketClosedError);
    return;
  }
  const ticketId = ticket.ticketId;
  const paddedTicket = ticketId.toString().padStart(6, '0');

  await db.add(ticket.userid, 'closed', ticket.category ?? '', ctx.messenger);
  await db.setClosedAt(ticketId);
  await db.recordAnalyticsEvent('ticket_closed', ticketId, null, { closed_by: 'user' });
  await webhooks.webhooks.ticketClosed(ticketId, userId);

  delete cache.ticketIDs[userId];
  delete cache.ticketStatus[userId];
  resetSpamLimit(userId);

  await middleware.reply(ctx, `${language.ticket} #T${paddedTicket} ${language.closed}`);
  const staffTarget = ctx.session.group && ctx.session.group !== cache.config.staffchat_id
    ? ctx.session.group
    : cache.config.staffchat_id;
  await middleware.sendMessage(
    staffTarget,
    cache.config.staffchat_type,
    `${language.ticket} #T${paddedTicket} ${language.closedByUser}`,
  ).catch(log.error);

  await analytics.sendCSATSurvey(ticket.userid, ticket.messenger, ticketId);
};

/**
 * Ban a user based on a ticket.
 *
 * @param ctx - The bot context.
 */
const banCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  const replyText = repliedText(ctx, 'ban');
  if (!replyText) return;

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket in the replied message.');
    return;
  }
  const { ticket, ticketIdStr } = resolved;

  await db.ban(ticket.ticketId);
  await middleware.sendMessage(
    ctx.chat.id,
    ctx.messenger,
    `${cache.config.language.usr_with_ticket} #T${ticketIdStr.toString().padStart(6, '0')} ${cache.config.language.banned}`,
  ).catch(log.error);
};

/**
 * Reopen a closed ticket.
 *
 * @param ctx - The bot context.
 */
const reopenCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  const replyText = repliedText(ctx, 'reopen');
  if (!replyText) return;

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket in the replied message.');
    return;
  }
  const { ticket, ticketIdStr } = resolved;

  // The user may write from another messenger than staff
  await db.reopen(ticket.userid, ownCategory(ctx, ticket), ticket.messenger);
  await middleware.sendMessage(
    ctx.chat.id,
    ctx.messenger,
    `${cache.config.language.usr_with_ticket} #T${ticketIdStr.toString().padStart(6, '0')} ${cache.config.language.ticketReopened}`,
  ).catch(log.error);
};

/**
 * Unban a user based on a ticket.
 *
 * @param ctx - The bot context.
 */
const unbanCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  const replyText = repliedText(ctx, 'unban');
  if (!replyText) return;

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket in the replied message.');
    return;
  }
  const { ticket, ticketIdStr } = resolved;

  await db.add(ticket.userid, 'closed', ownCategory(ctx, ticket), ticket.messenger);
  await middleware.sendMessage(
    ctx.chat.id,
    ctx.messenger,
    `${cache.config.language.usr_with_ticket} #T${ticketIdStr.toString().padStart(6, '0')} unbanned`,
  ).catch(log.error);
};

// --- Team Collaboration Commands ---

/**
 * Assign a ticket to a staff member: /assign <telegram_id>
 */
const assignCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  const args = matchArg(ctx.match);
  if (!args) {
    middleware.reply(ctx, 'Usage: /assign <staff_telegram_id>');
    return;
  }

  // Check permission to assign
  if (!team.canPerformAction(ctx.from.id.toString(), 'assign')) {
    middleware.reply(ctx, 'You do not have permission to assign tickets.');
    return;
  }

  const replyText = ctx.message.reply_to_message?.text || ctx.message.reply_to_message?.caption;
  if (!replyText) {
    middleware.reply(ctx, 'Reply to a ticket message to assign it.');
    return;
  }

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket ID in the replied message.');
    return;
  }

  await team.assignTicketCommand(ctx, args.trim(), parseInt(resolved.ticketIdStr));
};

/**
 * Unassign a ticket: /unassign
 */
const unassignCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;

  const replyText = ctx.message.reply_to_message?.text || ctx.message.reply_to_message?.caption;
  if (!replyText) {
    middleware.reply(ctx, 'Reply to a ticket message to unassign it.');
    return;
  }

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket ID in the replied message.');
    return;
  }

  await team.unassignTicketCommand(ctx, parseInt(resolved.ticketIdStr));
};

/**
 * Add tags to a ticket: /tag <tag1,tag2,...>
 */
const tagCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  const args = matchArg(ctx.match);
  if (!args) {
    middleware.reply(ctx, 'Usage: /tag <tag1,tag2,...>');
    return;
  }

  const replyText = ctx.message.reply_to_message?.text || ctx.message.reply_to_message?.caption;
  if (!replyText) {
    middleware.reply(ctx, 'Reply to a ticket message to add tags.');
    return;
  }

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket ID in the replied message.');
    return;
  }

  const tags = args.split(',').map((t: string) => t.trim()).filter(Boolean);
  await team.addTagsCommand(ctx, parseInt(resolved.ticketIdStr), tags);
};

/**
 * Remove a tag from a ticket: /untag <tag>
 */
const untagCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  const args = matchArg(ctx.match);
  if (!args) {
    middleware.reply(ctx, 'Usage: /untag <tag>');
    return;
  }

  const replyText = ctx.message.reply_to_message?.text || ctx.message.reply_to_message?.caption;
  if (!replyText) {
    middleware.reply(ctx, 'Reply to a ticket message to remove a tag.');
    return;
  }

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket ID in the replied message.');
    return;
  }

  await team.removeTagCommand(ctx, parseInt(resolved.ticketIdStr), args.trim());
};

/**
 * Set priority: /priority <low|normal|high|urgent>
 */
const priorityCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  const args = matchArg(ctx.match).toLowerCase();
  const validPriorities = ['low', 'normal', 'high', 'urgent'];
  if (!args || !validPriorities.includes(args)) {
    middleware.reply(ctx, `Usage: /priority <${validPriorities.join('|')}>`);
    return;
  }

  const replyText = ctx.message.reply_to_message?.text || ctx.message.reply_to_message?.caption;
  if (!replyText) {
    middleware.reply(ctx, 'Reply to a ticket message to set priority.');
    return;
  }

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket ID in the replied message.');
    return;
  }

  await team.setPriorityCommand(ctx, parseInt(resolved.ticketIdStr, 10), args as import('./interfaces').TicketPriority);
};

/**
 * Mute a ticket: /mute
 */
const muteCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;

  const replyText = ctx.message.reply_to_message?.text || ctx.message.reply_to_message?.caption;
  if (!replyText) {
    middleware.reply(ctx, 'Reply to a ticket message to mute it.');
    return;
  }

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket ID in the replied message.');
    return;
  }

  await team.muteTicketCommand(ctx, parseInt(resolved.ticketIdStr));
};

/**
 * Unmute a ticket: /unmute
 */
const unmuteCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;

  const replyText = ctx.message.reply_to_message?.text || ctx.message.reply_to_message?.caption;
  if (!replyText) {
    middleware.reply(ctx, 'Reply to a ticket message to unmute it.');
    return;
  }

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket ID in the replied message.');
    return;
  }

  await team.unmuteTicketCommand(ctx, parseInt(resolved.ticketIdStr));
};

/**
 * Add internal note: /note <text>
 */
const noteCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  const args = matchArg(ctx.match);
  if (!args) {
    middleware.reply(ctx, 'Usage: /note <internal note text>');
    return;
  }

  const replyText = ctx.message.reply_to_message?.text || ctx.message.reply_to_message?.caption;
  if (!replyText) {
    middleware.reply(ctx, 'Reply to a ticket message to add an internal note.');
    return;
  }

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket ID in the replied message.');
    return;
  }

  await team.addInternalNoteCommand(ctx, parseInt(resolved.ticketIdStr), args);
};

/**
 * Show internal notes: /notes
 */
const notesCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;

  const replyText = ctx.message.reply_to_message?.text || ctx.message.reply_to_message?.caption;
  if (!replyText) {
    middleware.reply(ctx, 'Reply to a ticket message to view its internal notes.');
    return;
  }

  const resolved = await resolveTicketFromReply(ctx, replyText);
  if (!resolved) {
    middleware.reply(ctx, 'Could not find ticket ID in the replied message.');
    return;
  }

  await team.showNotesCommand(ctx, parseInt(resolved.ticketIdStr));
};

/**
 * List staff members: /staff
 */
const listStaffCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  await team.listStaffCommand(ctx);
};

// --- Analytics Commands ---

/**
 * Show analytics stats: /stats
 */
const statsCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;

  // Check permission to view analytics
  if (!team.canPerformAction(ctx.from.id.toString(), 'view_analytics')) {
    middleware.reply(ctx, 'You do not have permission to view analytics.');
    return;
  }

  await analytics.showStatsCommand(ctx);
};

// --- Ticket details & broadcast ---

/**
 * Parses "/ticket 1234", "/ticket #T001234" or "/ticket T1234" into a ticket id.
 */
const parseTicketArg = (arg?: string): number | null => {
  if (!arg) return null;
  const match = arg.trim().match(/^#?T?0*(\d+)$/i);
  return match ? parseInt(match[1], 10) : null;
};

/**
 * Show ticket details: /ticket <id> (or reply to a ticket message) (#85)
 */
const ticketCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;

  let ticket: ISupportee | null = null;
  const requestedId = parseTicketArg(matchArg(ctx.match));
  if (requestedId) {
    ticket = await db.getByTicketId(String(requestedId));
    if (ticket && !mayHandle(ctx, ticket)) ticket = null;
  } else {
    const replyText = ctx.message.reply_to_message?.text || ctx.message.reply_to_message?.caption;
    if (replyText) {
      const resolved = await resolveTicketFromReply(ctx, replyText);
      ticket = resolved?.ticket ?? null;
    }
  }
  if (!ticket) {
    middleware.reply(ctx, 'Usage: /ticket <id> (or reply to a ticket message)');
    return;
  }

  await sendTicketDetails(ctx, ticket);
};

/**
 * Replies with a ticket's details and its last messages (shared by /ticket and /ref).
 */
const sendTicketDetails = async (ctx: Context, ticket: ISupportee): Promise<void> => {
  const { language, parse_mode, anonymous_tickets: anonymousTickets } = cache.config;
  const esc = middleware.strictEscape;

  const ticketId = ticket.ticketId;
  const padded = ticketId.toString().padStart(6, '0');
  const lines: string[] = [];
  lines.push(`*${esc(language.ticketDetails)} #T${padded}*`);
  if (cache.config.ticket_ref_codes) lines.push(`${esc(language.ticketRef)}: ${esc(encodeRefCode(ticketId))}`);
  lines.push(`${esc(language.customer)}: ${anonymousTickets ? esc(ticket.name ?? '-') : `${esc(ticket.name ?? '-')} (${esc(String(ticket.userid))})`}`);
  lines.push(`status: ${esc(ticket.status ?? '-')} · ${esc(String(ticket.messenger ?? '-'))}`);
  if (ticket.category) lines.push(`category: ${esc(ticket.category)}`);
  if (ticket.priority && ticket.priority !== 'normal') lines.push(`priority: ${esc(ticket.priority)}`);
  if (Array.isArray(ticket.tags) && ticket.tags.length > 0) lines.push(`tags: ${esc(ticket.tags.map((t) => `#${t}`).join(' '))}`);
  if (ticket.assigned_to) {
    const member = cache.staffMembers?.get(ticket.assigned_to);
    lines.push(`${esc(language.ticketAssignedTo)}: ${esc(member?.name ?? ticket.assigned_to)}`);
  }
  if (ticket.first_response_at) lines.push(`first response: ${esc(new Date(ticket.first_response_at).toISOString())}`);
  if (ticket.closed_at) lines.push(`closed: ${esc(new Date(ticket.closed_at).toISOString())}`);
  if (ticket.triage_summary) lines.push(`${esc(language.triageSummary)}: ${esc(ticket.triage_summary)}`);

  const notes = await db.getInternalNotes(ticketId);
  if (notes.length > 0) lines.push(`${esc(language.internalNote)}: ${notes.length}`);

  const history = await db.getConversationHistory(ticketId, 5);
  if (history.length > 0) {
    lines.push('');
    for (const entry of [...history].reverse()) {
      const when = entry.timestamp ? new Date(entry.timestamp).toISOString().slice(0, 16).replace('T', ' ') : '';
      const snippet = entry.text.length > 200 ? `${entry.text.slice(0, 200)}…` : entry.text;
      lines.push(`_${esc(when)}_ *${esc(entry.sender)}*: ${esc(snippet)}`);
    }
  }

  middleware.reply(ctx, lines.join('\n'), { parse_mode });
};

/**
 * Look up a ticket by its checked reference code: /ref <code> (ticket_ref_codes, #211)
 * Staff only. The code is informational: it never links users or grants access.
 */
const refCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  if (!cache.config.ticket_ref_codes) {
    middleware.reply(ctx, 'Reference codes are disabled. Set ticket_ref_codes: true in config.yaml to enable them.', {});
    return;
  }
  const arg = matchArg(ctx.match);
  if (!arg) {
    middleware.reply(ctx, 'Usage: /ref <code>', {});
    return;
  }
  const ticketId = parseRefCode(arg);
  if (ticketId === null) {
    middleware.reply(ctx, 'Invalid reference code (check for typos).', {});
    return;
  }
  const ticket = await db.getByTicketId(String(ticketId));
  if (!ticket || !mayHandle(ctx, ticket)) {
    middleware.reply(ctx, `No ticket found for ${arg}.`, {});
    return;
  }
  await sendTicketDetails(ctx, ticket);
};

/**
 * Broadcast a message to every known user: /broadcast <text> (allow_broadcast, #159)
 */
const broadcastCommand = async (ctx: Context): Promise<void> => {
  if (!ctx.session.admin) return;
  if (!isMainStaffChat(ctx)) {
    middleware.reply(ctx, MAIN_CHAT_ONLY);
    return;
  }
  const { language, allow_broadcast: allowBroadcast } = cache.config;
  if (!allowBroadcast) {
    middleware.reply(ctx, 'Broadcast is disabled. Set allow_broadcast: true in config.yaml to enable it.');
    return;
  }
  const text = matchArg(ctx.match);
  if (!text) {
    middleware.reply(ctx, 'Usage: /broadcast <text>');
    return;
  }

  const users = await db.getAllUsers();
  let sent = 0;
  for (const user of users) {
    try {
      // Plain text: unbalanced Markdown in the staff message must not fail per recipient
      await middleware.sendMessage(user.userid, user.messenger, text, {});
      sent++;
    } catch (err) {
      log.error('Broadcast to a user failed:', err);
    }
  }
  log.info(`Broadcast reached ${sent}/${users.length} users`);
  middleware.reply(ctx, `${language.broadcastSent} ${sent}/${users.length}`);
};

// --- Workflow Commands ---

/**
 * List canned responses: /templates
 */
const templatesCommand = (ctx: Context): void => {
  if (!ctx.session.admin) return;
  const output = workflows.listCannedResponses();
  middleware.reply(ctx, output, { parse_mode: cache.config.parse_mode });
};

export {
  banCommand,
  openCommand,
  closeCommand,
  unbanCommand,
  clearCommand,
  reopenCommand,
  helpCommand,
  // Team collaboration commands
  assignCommand,
  unassignCommand,
  tagCommand,
  untagCommand,
  priorityCommand,
  muteCommand,
  unmuteCommand,
  noteCommand,
  notesCommand,
  listStaffCommand,
  // Analytics commands
  statsCommand,
  // Workflow commands
  templatesCommand,
  // Ticket details, broadcast, user close, custom user commands
  ticketCommand,
  refCommand,
  broadcastCommand,
  userCloseCommand,
  findUserCommand,
  parseTicketArg,
};
