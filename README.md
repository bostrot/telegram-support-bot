<h1 align="center">Welcome to Telegram Support Bot 👋</h1>
<h2 align="center">Telegram · Signal · Web chat · AI-assisted</h2>

[![Bot API Version](https://img.shields.io/badge/Bot%20API-v9-f36caf.svg?style=for-the-badge)](https://core.telegram.org/bots/api)
[![NPM Version](https://img.shields.io/npm/v/grammy.svg?style=for-the-badge)](https://www.npmjs.com/package/grammy)
![node](https://img.shields.io/badge/node-%3E%3D24-brightgreen.svg?style=for-the-badge)
![js-google-style](https://img.shields.io/badge/code%20style-google-brightgreen.svg?style=for-the-badge)
[![Documentation](https://img.shields.io/badge/DOCUMENTATION-WIKI-green?style=for-the-badge)](https://github.com/bostrot/telegram-support-bot/wiki)

> TSB is a support bot for Telegram and Signal. Users write to the bot, every message becomes a ticket in your staff group, and staff answer by simply replying.  
> Optional LLM support (OpenAI or any OpenAI-compatible API) answers common questions automatically, triages tickets and drafts translations.

<table>
<tr>
<th><img src="https://i.imgur.com/du5KZ1C.jpg" /></th>
<th><img src="https://i.imgur.com/N2002b0.jpg" /></th>
</tr>
</table>

> 🚀 **Hosted solution**: Get it [here at botspace](https://botspace.bostrot.com)!

## ✨ Features

When a user sends a message to the support bot it creates a ticket which is forwarded to the staff group. Any admin in the staff group can answer that ticket by replying to it. Salutation is added automatically. Photos, files, voice notes, audio and round video messages are forwarded too. Messages that can't be forwarded (locations, contacts, polls, dice …) get a short reply telling the user what to send instead (`language.unsupportedMessage`, `''` to turn it off).

If Telegram can't parse the formatting of a text message (for example because a user wrote `<timeout>` or `load < 10`), the bot sends it again as plain text, so it still arrives. A caption that gets too long with the ticket header follows the file as a text message, and a text that gets too long is sent in several messages. If a message or file reaches neither the staff chat nor the category group, the user is told (`language.notDelivered`) instead of getting the confirmation message. Staff get `language.msg_sent` only when their answer arrived, otherwise `language.msg_not_sent`; the ticket then stays open, also with `auto_close_tickets`.

**Ticketing**
- [x] File forwarding from and to user. Staff send a file by replying to the ticket with it; other files posted in the staff chat stay there, and a caption starting with `!note` (also `!note:`) is saved as an internal note (an album as a whole, whichever file has the caption)
- [x] MongoDB-backed open/closed tickets, reopen, ban/unban, anti-spam
- [x] Categories and sub-categories routed to different staff groups
- [x] Private 1:1 reply tunnel, anonymous tickets / anonymous replies. "Reply in private" (`allow_private`) opens it in the private chat between the bot and the person who pressed the button: what they write or send there goes to the user until they press "End". The staff chat itself is not affected. The button works for staff of the ticket (members of the staff chat or of the group of its category) and, in private chats, for the customer and the staff member who write to each other. People who leave these groups can no longer use it
- [x] Configurable confirmation message, ticket ids shown to users (optional)
- [x] Keyword auto-replies (`autoreply`), optionally matched regardless of upper/lower case (`autoreply_ignore_case`) or only as whole words (`autoreply_whole_word`), globally or per entry (`ignore_case` / `whole_word`)
- [x] Edited user messages are re-posted to staff marked as edited, stickers are forwarded (`forward_stickers`), users may close their own ticket (`allow_user_close`)
- [x] Run the bot inside a single forum topic of your staff group (`staffchat_thread_id`) or open a new ticket per message (`ticket_per_message`)

**Team collaboration (v5)**
- [x] Assign tickets to staff, priorities (`low`…`urgent`), tags, mute/unmute
- [x] Internal notes that never reach the user (`/note`, or prefix a reply with `!note`)
- [x] Staff roles (`admin`, `supervisor`, `agent`) and `/staff` overview
- [x] Canned responses: define a `key` once, send it with `/key` as a reply
- [x] `/ticket <id>` shows a ticket's details and last messages, `/open` marks tickets that were already answered (`show_replied_mark`)
- [x] Optional checked reference codes (`ticket_ref_codes`, e.g. `TR-016J-D`) a user can quote when switching channels; staff look them up with `/ref <code>`, typos are rejected. The code is informational only and never links users or grants access
- [x] `/broadcast` to all users (`allow_broadcast`), replies mirrored to the parent category group (`forward_replies_to_parent`)
- [x] Custom user commands (`user_commands`) and reply-keyboard buttons on `/start` (`start_keyboard`)
- [x] Escalation rules for unanswered tickets, auto-close of stale tickets, business hours with offline message (`web_chat.business_hours`, for every messenger). By default, texts sent outside the hours are only answered with that message; with `forward_messages: true` staff get them too

**Analytics & integrations (v5)**
- [x] `/stats`, daily summary of the last 24 hours and the week posted to the staff chat (`daily_summary_time`, default `'09:00'`; `off` turns it off; `daily_summary_skip_empty: true` skips quiet days), CSAT rating survey on close
- [x] Webhooks (`ticket.created`, `ticket.replied`, `ticket.closed`, `ticket.banned`, `csat.rated`, `ticket.escalated`) with HMAC signature. `ticket.created` comes once per ticket, whether it starts with a text or a file, and again when the user writes after it was closed
- [x] Staff groups on Telegram _or_ Signal; embeddable web chat widget. Files are only passed on when user and staff use the same messenger; otherwise the sender is told that the file did not arrive
- [x] Experimental Slack and Discord addons (text only)

**AI**
- [x] LLM auto-replies from your own knowledge base (OpenAI or any OpenAI-compatible endpoint, e.g. LiteLLM)
- [x] Conversation memory, AI triage (category, priority, summary, sentiment alerts), translation of staff replies

**Operations**
- [x] Multi-stage Docker image, `docker compose` stack with MongoDB 8 and signal-cli
- [x] `log_level: NONE | ERROR | INFO` writes `config/debug.log`

## 🤖 LLM integration

The bot can connect to OpenAI or any OpenAI-compatible API (LiteLLM, Ollama, vLLM, …) to answer users automatically from a knowledge base you provide. If the knowledge base does not cover a question, the message is forwarded to staff as a normal ticket.

```yaml
use_llm: true # Will enable show_auto_replied when set to true
llm_api_key: 'API_KEY'
llm_base_url: 'https://api.openai.com/v1'
llm_model: 'gpt-6-luna'
llm_knowledge: >
    Q: What is Botspace?
    A: Botspace is a cloud-based project management tool designed for teams to collaborate, track tasks, and manage workflows efficiently.

    Q: What platforms are supported?
    A: Web, iOS, and Android.

# optional
llm_memory_depth: 10          # messages kept per ticket, for the AI and /ticket (0 = store none)
auto_triage: false            # classify new tickets (category, priority, summary, sentiment)
sentiment_alert_threshold: 2  # alert staff when sentiment score <= this (1-5)
translate_enabled: false      # translate staff replies to translate_target_language
```

> `llm_knowledge` must not be empty — the model is instructed to only answer from it and otherwise stays silent (the bot warns about this at startup).

## 📜 Commands

Staff commands (used in the staff group, mostly as a reply to a ticket, which may be a text, photo or file):

- `/open` – list open tickets · `/close` – close a ticket · `/reopen` – reopen it · `/clear` – close all tickets
- `/ban` / `/unban` – block or unblock a user (reply to the same ticket message, in the staff chat or the group of the category)
- `/assign <telegram_id>` / `/unassign`, `/priority low|normal|high|urgent`, `/tag <tag>` / `/untag <tag>`, `/mute` / `/unmute`
- `/note <text>` and `/notes` – internal notes (or start a reply or the caption of a file with `!note` or `!internal`, in upper or lower case, also with a colon or comma)
- `/templates` – list canned responses, `/<key>` – send one as a reply
- `/ticket <id>` – ticket details and last messages · `/broadcast <text>` – message every user (needs `allow_broadcast`)
- `/ref <code>` – look up a ticket by the reference code a user quoted (needs `ticket_ref_codes`)
- `/staff` – configured staff and roles · `/stats` – analytics · `/id` – your id and the group id

All of this works in the main staff chat (`staffchat_id`) for every ticket. In the group of a
category or sub-category, staff can only answer and change tickets of the categories that name
this group, only as a reply to a message of the bot itself, and `/clear` and `/broadcast` are not
available. Every member of such a group has these rights, so check who is in it. Give each
category and sub-category its own name: a ticket is matched to its group by that name.

User commands:

- `/start` – tells the user how to use this bot
- `/help` – overview of the commands
- `/faq` – shows the FAQ
- `/id` – returns your Telegram or Signal id and the group chat id
- `/close` – closes the user's own ticket (needs `allow_user_close`)
- any command defined in `user_commands`

With `register_commands: true` the bot fills Telegram's `/` menu on startup: users see the user
commands in their private chat, the staff chat sees the staff commands (including canned
responses), each limited to what is enabled. This replaces a command list set in BotFather.

All texts are configurable in the `language:` section of `config.yaml`. See the [wiki](https://github.com/bostrot/telegram-support-bot/wiki/Commands) for details.

Commands, canned responses and `user_commands` work on every enabled platform (Telegram, Signal,
Slack, Discord). A few options depend on features only Telegram has and are ignored elsewhere:
`staffchat_thread_id` (forum topics), `start_keyboard` (reply keyboards), `register_commands`
(command menu), `forward_stickers` (stickers) and `forward_edited_messages` (edit events).
Voice notes, audio files and round video messages are forwarded on Telegram only.

## 📦 Install

See the [wiki](https://github.com/bostrot/telegram-support-bot/wiki/Getting-started) for detailed instructions.

```bash
cp config/config-sample.yaml config/config.yaml   # set bot_token, staffchat_id, owner_id
docker compose up -d
```

If `config/config.yaml` is missing or is not valid YAML, the bot exits on startup with a message naming the problem (for syntax errors, the line and column; file contents are never printed). Check it with `docker compose logs supportbot`.

Numbers in the config are checked at startup too: if `spam_time`, `spam_cant_msg`, `auto_close_after_days`, `llm_memory_depth`, `sentiment_alert_threshold` or `web_server_port` is not a usable number (for example `auto_close_after_days: 7 days` or a port above 65535), the bot logs which setting is wrong and uses its default instead. Quoted numbers such as `'7'` are accepted.

With a Telegram staff chat, the bot also looks the chat up once on startup and logs `Staff chat check passed` or an error with the fix: a wrong `staffchat_id`, a bot that is not in the group, or a group Telegram upgraded to a supergroup (which changes its id; send `/id` in the group to get the new one). It also checks that the bot may post there: it reports a bot that is muted or a regular member of a group where only admins may write (make the bot an admin), media types the bot may not send, and a `staffchat_thread_id` in a group without topics.

The compose stack starts the bot, MongoDB 8, signal-cli and (optionally) mongo-express. Only the bot's web port (`8080`) is published; all other services bind to `127.0.0.1`.

Without Docker: Node.js **26+** and a MongoDB **4.4+** instance are required.

```bash
npm ci
npm run build
npm run prod
```

## 📝 Upgrading from older versions

There are some breaking changes in the new versions. Please read the following instructions carefully when updating.

<details>
<summary>click here to show</summary>

### Upgrading from v7.0.0 or older

- Messages, internal notes and statistics are now stored separately for each bot, also when several bots use one database. There is nothing to set.
- A bot that has the database to itself keeps its history. If several bots share it, or the bot cannot tell, the messages, notes and statistics from before the update stay in the database but are no longer used. Tickets and bans are not affected.
- As before, a new `bot_token` or `owner_id` starts with an empty ticket history.

### Upgrading from v6.4.0 or older

- Category groups are limited to their own tickets. Before, their members could use commands such as `/ticket`, `/close` and `/ban` on tickets of other categories, and `/clear` and `/broadcast` for everything. Now they can only do so in the main staff chat (`staffchat_id`). Add people who need every ticket to that chat.
- A `group_id` in quotes now counts as well. If yours are quoted, the members of these groups get staff rights for their category with this update; check who is in them.
- If you rename a category, its existing tickets can only be answered in the main staff chat.

### Upgrading to v6.0.0

- Node.js **26** or newer is required for npm/native installs (`engines` in `package.json`). The Docker image ships Node 26.
- MongoDB server **4.4** or newer is required (Mongoose 9 / MongoDB driver 7). The compose stack already uses MongoDB 8; no data migration is needed.
- The `MONGO_URI` environment variable now overrides `mongodb_uri` in `config.yaml`. `docker-compose.yml` sets `MONGO_URI=mongodb://mongodb:27017/support`, so if you use an external database, put its connection string in `MONGO_URI` in `docker-compose.yml` (or remove that line) — otherwise the bot connects to the bundled MongoDB.
- The Docker image is published for `linux/amd64` and `linux/arm64` only. Node 26 has no 32-bit ARM (`linux/arm/v7`) builds, so on a 32-bit OS (e.g. older Raspberry Pi OS) stay on `bostrot/telegram-support-bot:v5.0.0` or move to a 64-bit OS.
- `forward_edited_messages` defaults to `true`: edited user messages are re-posted to the staff chat marked as edited. Set it to `false` to get the old behaviour.
- New optional settings, all off by default: `staffchat_thread_id`, `ticket_per_message`, `show_replied_mark`, `forward_stickers`, `forward_replies_to_parent`, `allow_user_close`, `allow_broadcast`, `ticket_ref_codes`, `start_keyboard`, `user_commands`.

### Upgrading to v5.0.0

- Node.js **24** or newer is required (`engines` in `package.json`).
- `npm run prod` now runs the compiled `build/index.js`; run `npm run build` first (the Docker image does this for you).
- The `docker-compose.yml` uses MongoDB 8 and binds MongoDB, mongo-express and signal-cli to `127.0.0.1`.
- New optional settings: `log_level`, `staff_roles`, `webhooks`, `canned_responses`, `escalation_rules`, `auto_close_after_days`, `enable_csat`, `daily_summary_time`, the `llm_*` advanced settings, `web_chat.business_hours` and the Slack/Discord addons. All are off by default except the daily summary, which is posted to the staff chat at 09:00 unless you set `daily_summary_time: off` — copy what you need from `config/config-sample.yaml`.
- Language strings: the confirmation sent to users is `language.confirmationMessage`. The old `contactMessage` key is still honoured. All missing strings fall back to built-in defaults.
- The old `ts-node` production path is gone; `fancy-log` output is now mirrored to `config/debug.log` according to `log_level`.

### Upgrading to v4.0.0

Since version v4 this bot uses the grammY Telegram Bot Framework instead of the telegraf framework.

Make sure you add the new settings strings to your config.yaml file. Check the config-sample.yaml for all configs.
Here are some of the new settings that you should add when migrating:

    parse_mode: 'Markdown' # DO NOT CHANGE!
    autoreply: (see config-sample.yaml for an example)

The config-sample.yaml settings now all use markdown instead of HTML so you have to adjust that. e.g. instead of <br/> line break use \n instead. For a full list check the telegram bot API docs.

The old database should work with the new version without changing anything.

### Upgrading to v3.0.0

The latest version uses a new config file in YAML format which would break old versions.

In order to make old versions work with the master you would need to use the new config.yaml file instead of the config.ts file from before. The easiest would be if you copy the config-sample.yaml to config.yaml (both in the config folder) and edit the settings similar to your old config.ts file. There is no need to delete the database file so old tickets can be kept open.

</details>

You might also want to check out the [wiki](https://github.com/bostrot/telegram-support-bot/wiki/Upgrading-the-bot) for more info.

## Author

👤 **Eric Trenkel**

- Website: [erictrenkel.com](https://erictrenkel.com)
- Github: [@bostrot](https://github.com/bostrot)
- LinkedIn: [@erictrenkel](https://linkedin.com/in/erictrenkel)

👥 **Contributors**

[![Contributors](https://contrib.rocks/image?repo=bostrot/telegram-support-bot)](https://github.com/bostrot/telegram-support-bot/graphs/contributors)

## 🤝 Contributing

Contributions, issues and feature requests are welcome!<br />Feel free to check [issues page](https://github.com/bostrot/telegram-support-bot/issues). You can also take a look at the [contributing guide](https://github.com/bostrot/telegram-support-bot/blob/master/CONTRIBUTING.md).

## Show your support

Give a ⭐️ if this project helped you!

## Chat
Questions or ideas? Join the Matrix room for all bostrot projects: [#bostrot:matrix.aachen.dev](https://matrix.to/#/#bostrot:matrix.aachen.dev). Please report bugs as issues.

## 📝 License

Copyright © 2026 [Eric Trenkel](https://github.com/bostrot).  
This project is [GPL-3.0](https://github.com/bostrot/telegram-support-bot/blob/master/LICENSE) licensed.

---

_Not found what you were looking for? Check out the [Wiki](https://github.com/bostrot/telegram-support-bot/wiki)_

If you need help or need a hosted solution of this check out [Botspace](https://botspace.bostrot.com) for a one-click setup.
