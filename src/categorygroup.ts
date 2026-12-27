import cache from './cache';
import { Context } from './interfaces';

/**
 * The group of the category the user picked, or null when there is none or when it is
 * the staff chat itself, which gets every ticket anyway.
 */
export function categoryGroup(ctx: Context): string | null {
  const { group } = ctx.session;
  return group && String(group) !== String(cache.config.staffchat_id) ? group : null;
}
