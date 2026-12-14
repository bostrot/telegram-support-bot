# Improvement log

One line per daily improvement run: `- <date> · <area> · <change> · <PR>`.

- 2026-11-20 · Operator experience · Clear startup error for a missing or invalid `config/config.yaml`, and a warning when no messenger is enabled · https://github.com/bostrot/telegram-support-bot/pull/224
- 2026-11-23 · Bug fix · An invalid `daily_summary_time` no longer sends the daily summary to the staff chat in a loop or breaks startup; it falls back to 09:00 with a clear log error · https://github.com/bostrot/telegram-support-bot/pull/225
- 2026-11-24 · Staff experience · Optional `register_commands` fills Telegram's `/` menu with user commands in private chats and staff commands (incl. canned responses) in the staff chat · https://github.com/bostrot/telegram-support-bot/pull/226
- 2026-11-25 · Operator experience · Startup warnings for sample `staffchat_id`/`owner_id` placeholders and unusable `spam_time`/`spam_cant_msg` values (fallback to 300000/5); a missing `spam_cant_msg` no longer silently drops a user's follow-up messages · https://github.com/bostrot/telegram-support-bot/pull/227
- 2026-11-26 · End-user experience · Optional `autoreply_ignore_case` lets keyword auto-replies match regardless of upper/lower case (`install` also answers "Install?") · https://github.com/bostrot/telegram-support-bot/pull/228
- 2026-11-27 · End-user experience · Voice notes, audio files and round video messages from users reach the staff chat (and staff can answer with them) instead of being dropped without any reply · https://github.com/bostrot/telegram-support-bot/pull/229
- 2026-11-30 · Operator experience · Startup check that the bot can reach the Telegram staff chat, with a fix-it hint for a wrong `staffchat_id`, a bot not in the group, or a group upgraded to a supergroup · https://github.com/bostrot/telegram-support-bot/pull/230
- 2026-12-01 · Feature · `daily_summary_time: off` turns off the daily summary in the staff chat, which until now could not be disabled · https://github.com/bostrot/telegram-support-bot/pull/231
- 2026-12-02 · Bug fix · "Avg first response" in `/stats` and the daily summary now appears: it is computed from staff replies instead of a `first_reply` event that was never recorded · https://github.com/bostrot/telegram-support-bot/pull/232
- 2026-12-08 · End-user experience · Users who send a location, contact, poll, dice or other message type the bot can't forward get a short notice (`language.unsupportedMessage`, `''` = old silence) instead of no reply at all · https://github.com/bostrot/telegram-support-bot/pull/238
- 2026-12-09 · Staff experience · Optional `daily_summary_skip_empty` stops the daily summary from being posted to the staff chat when no user wrote in the last 24 hours · https://github.com/bostrot/telegram-support-bot/pull/239
- 2026-12-10 · Operator experience · Startup check for `auto_close_after_days`, `llm_memory_depth`, `sentiment_alert_threshold` and `web_server_port`: unusable values (e.g. `7 days`, which made auto-close close message-less tickets on every run) are reported and replaced by the default · https://github.com/bostrot/telegram-support-bot/pull/240
- 2026-12-14 · Bug fix · "Tickets today/this week" in `/stats` and the daily summary count tickets (a ticket once, again after it was closed and the user wrote again) instead of every forwarded user message · https://github.com/bostrot/telegram-support-bot/pull/243

## Lessons from reviews

- No `daily-improvement` PRs reviewed yet (first run, 2026-11-20).
- 2026-11-23: #224 (config load errors) was merged without review comments. Small, focused operator-facing fixes with tests are accepted.
- 2026-11-24: #225 (daily summary fallback) merged without review comments.
- 2026-11-25: #226 (command menu) merged without review comments; no `daily-improvement` PR has been closed unmerged so far.
- 2026-11-26: #227 (config value checks) merged without review comments. Five in a row merged as-is: opt-in behaviour changes with tests and sample-config docs are the accepted pattern.
- 2026-11-27: #228 (case-insensitive auto-replies) merged without review comments. Still no PR closed unmerged.
- 2026-11-30: #229 (voice/audio forwarding) merged without review comments; seven of seven merged, none closed unmerged.
- 2026-12-01: #229 (voice/audio forwarding) merged without review comments; #230 (staff chat startup check) open with green CI and no comments yet. Still no PR closed unmerged.
- 2026-12-02: #229 (voice/audio) merged without review comments. #230 and #231 open with green CI and no review yet; no `daily-improvement` PR closed unmerged so far. Kept today's change away from their files (`src/addons/telegram/*`, `src/dailysummary.ts`).
- 2026-12-08: #230, #231 and #232 all merged without review comments; nine of nine merged, none closed unmerged. No open `daily-improvement` PRs today.
- 2026-12-09: #230–#232 merged without review comments; #238 (unsupported-message notice) open with green CI and no review yet. Still none closed unmerged. Today's change only shares the log, README and sample config with #238 (different lines).
- 2026-12-10: #230, #231, #232 merged without review comments. #238 and #239 open with green CI, no review yet; still no `daily-improvement` PR closed unmerged. Kept today's change out of `src/cache.ts`, `src/analytics.ts` and the handler files they touch.
- 2026-12-14: #238, #239 and #240 merged without review comments; twelve of twelve merged, none closed unmerged, no open `daily-improvement` PRs. Bug fixes with a failing-before test remain the accepted pattern.

## Ideas backlog

- **Daily summary time zone** (operator): `daily_summary_time` is interpreted in the server's local time zone, while the docs used to say UTC (UTC only inside the Docker image, which sets no `TZ`). Options: an optional `daily_summary_timezone` (IANA name, default = server zone) or document `TZ` in `docker-compose.yml`. Where: `src/dailysummary.ts`. Open question: whether to keep the old behaviour as default (yes, per the rules).
- **Bot API date-time entities** (staff): Bot API 9.5 added date/time formatting entities (https://core.telegram.org/bots/api-changelog), which would let ticket timestamps in the staff chat show in each staff member's own time zone. Check grammY support first.
- **Command menu follow-ups** (staff/end user, after `register_commands`): register the staff menu in category `group_id` chats too (one `chat` scope per group, tolerate failures per group), and localised descriptions via `setMyCommands(..., { language_code })` from a new `language` key. Where: `src/commandmenu.ts`, `src/addons/telegram/index.ts`.
- **Whole-word auto-reply matching** (end user): `autoreply` questions match as substrings, so `install` also fires on "reinstalled" or "uninstall". An opt-in word-boundary match (`autoreply_match: contains | word`) would cut false auto-replies. Where: `findAutoReply` in `src/users.ts`. Open question: Unicode word boundaries (`\b` is ASCII-only; use `\p{L}` lookarounds).
- **Auto-reply hit stats** (staff): record which `autoreply` entry fired via `db.recordAnalyticsEvent` and show the top entries in `/stats`, so staff see which FAQ answers deflect tickets. Where: `src/users.ts`, `src/analytics.ts`.
- **Voice/audio for Signal, Slack and Discord** (addon parity): Signal voice notes arrive as `audio/aac` attachments; check how `src/addons/signal/mapper.ts` maps them today and whether staff can play them. Discord/Slack upload audio as plain files, which already go through the document path.
- **Forward locations and contacts as text** (end user, follow-up to `unsupportedMessage`): instead of only telling the user, forward a location as a map link and a contact card as name + number to the ticket. Personal data, so it must stay in the staff chat like the rest of the ticket; probably opt-in. Where: `src/unsupported.ts` / `src/files.ts`.
- **Translated default strings** (end user): every built-in `language` default is English; a `language_preset: de|es|...` could ship translated defaults. Big-ish: needs a translation source and review per language.
- **Staff chat permission check** (operator, follow-up to the startup staff chat check): after `getChat`, call `getChatMember(staffchat_id, bot id)` and warn when the bot is restricted from sending messages or, with `staffchat_thread_id`, when the topic is closed. Where: `src/addons/telegram/staffchat.ts`.
- **Same check for category groups** (operator): look up each `categories[].group_id` at startup too, one log line per unreachable group (by category name, not id).
- **Staff chat check for Signal/Slack/Discord** (addon parity): e.g. Slack `conversations.info` / Discord channel fetch when `staffchat_type` is not Telegram.
- **Avg resolution time is skewed** (staff): `getAverageResolutionTime` in `src/analytics.ts` pairs every `ticket_created` (= every user message) with the *latest* `ticket_closed` (events are sorted newest first). Reuse the wait-tracking approach of `firstResponseMinutes` (open at first message after a close, end at the next close).
- **Per-agent response time in `getAgentStats`** (staff): still a TODO; `firstResponseMinutes` could return the replying agent so per-agent averages become possible.
- **"Tickets today" means since midnight** (staff): at the default 09:00 the summary's "Tickets today" only covers the night (00:00–09:00). "Last 24 hours" would be more useful for a morning summary. Where: `generateDailySummary` in `src/analytics.ts`. Open question: rename the line or keep the label and change the window.
- **Web port default mismatch** (operator): `web_server_port` defaults to 3000 in `src/cache.ts` but the sample config and the Docker port mapping use 8080, so a config without the key listens on a port the compose file does not publish. Either default to 8080 or document it. Where: `src/cache.ts`, `docker-compose.yml`.
- **`llm_memory_depth: 0` is ignored in `db.getConversationHistory`** (end user): `src/db.ts` uses `llm_memory_depth || 10`, so 0 becomes 10 there; harmless today because `src/addons/llm.ts` checks `> 0` first, but fragile.
- **"Messages received" next to the ticket count** (staff): Help Scout recommends comparing messages received with conversations; a high ratio hints at tickets that take many rounds (https://www.helpscout.com/blog/help-desk-metrics/). Now that `getTicketCount` counts tickets, the raw `ticket_created` count could be shown as a separate line in `/stats`. Where: `src/analytics.ts`.
- **`ticketCreated` webhook fires per message** (integrators): same per-message block in `processTicket` (`src/users.ts`) as the analytics event. Changing it would alter what webhook consumers get, so it needs an opt-in or a new event name (`ticket.message`). Open question: who relies on the current behaviour.
