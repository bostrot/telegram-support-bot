import { Context, Config } from './interfaces';
import * as db from './db';
import * as team from './team';
import cache from './cache';
import * as log from './logger'

/**
 * Returns true when a staff chat message is outside the configured forum topic (#183).
 * Without staffchat_thread_id every topic of the staff chat is accepted.
 */
function isOutsideStaffThread(ctx: Context, staffchatId: string | number): boolean {
  const threadId = cache.config?.staffchat_thread_id;
  if (!threadId || ctx.chat.id.toString() !== staffchatId.toString()) return false;
  const msg = ctx.message?.message_id ? ctx.message : ctx.editedMessage;
  // Callback queries and other non-message updates carry no thread id; leave them alone
  if (!msg) return false;
  const messageThreadId = msg.message_thread_id;
  // Compare as strings: YAML may hand us the id as either a number or a string
  return messageThreadId == null || String(messageThreadId) !== String(threadId);
}

/**
 * Checks permissions for group and admin.
 */
async function checkRights(
  ctx: Context,
  config: { categories: Array<{ group_id: number | string; name?: string; subgroups?: Array<{ group_id: number | string; name: string }> }>; staffchat_id: string | number },
): Promise<boolean> {
  const { categories, staffchat_id: staffchatId } = config;

  // Decided anew for every update: button presses share the session of the private chat
  ctx.session.groupAdmin = undefined;
  if (categories && ctx.chat.type !== 'private') {
    for (const category of categories) {
      if (!category.subgroups) {
        // Ids may be quoted in the config, as in the sample
        if (String(category.group_id) === String(ctx.chat.id)) {
          ctx.session.groupAdmin = category.name;
          break;
        }
      } else {
        for (const subgroup of category.subgroups) {
          if (String(subgroup.group_id) === String(ctx.chat.id)) {
            ctx.session.groupAdmin = subgroup.name;
            break;
          }
        }
        if (ctx.session.groupAdmin) break;
      }
    }
  }

  let hasPermission =
    ctx.chat.id.toString() === staffchatId.toString() || Boolean(ctx.session.groupAdmin);
  if (hasPermission && isOutsideStaffThread(ctx, staffchatId)) {
    hasPermission = false;
  }
  if (hasPermission) {
    log.info(`Permission granted for @${ctx.from.username ?? '-'} (${ctx.from.id})`);
  }
  return hasPermission;
}

/**
 * Defines user permissions by checking group/admin rights and ban status.
 * Also initializes staff role cache.
 */
async function checkPermissions(ctx: Context, next: () => any, config: Config) {
  ctx.session.admin = false;
  try {
    const access = await checkRights(ctx, config);
    if (access) {
      ctx.session.admin = true;
      const role = team.getStaffRole(ctx.from.id.toString());
      if (role) {
        ctx.session.staffRole = role;
      }
    }
  } catch (error) {
    log.error('Error checking rights:', error);
  } finally {
    const ticket = await db.checkBan(ctx.chat.id, ctx.messenger);
    if (ticket && ticket.status === 'banned') {
      return;
    }
    next();
  }
}

export { checkRights, checkPermissions, isOutsideStaffThread };
