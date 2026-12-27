// Drives the real grammY with made-up updates and records what the bot would send.
// Nothing leaves the machine. A test file using it needs:
//   jest.mock('grammy', () => require('./telegram-sim').offlineGrammy());
//   jest.mock('@grammyjs/transformer-throttler', () => ({ apiThrottler: () => (prev, method, payload, signal) => prev(method, payload, signal) }));

export interface ApiCall { method: string; payload: any }

export const calls: ApiCall[] = [];
/** Chats that refuse messages, like people who never started the bot. */
export const unreachable = new Set<string>();
/** Who is in which group, as `group:person`; everybody else has left. */
export const members = new Set<string>();
/** Groups that do not tell the bot who is in them. */
export const hidden = new Set<string>();

const me = {
  id: 1, is_bot: true, first_name: 'Bot', username: 'dummy_bot',
  can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false,
};

export function offlineGrammy(): any {
  const actual = jest.requireActual('grammy');
  class OfflineBot extends actual.Bot {
    constructor(token: string) {
      super(token, { botInfo: me });
      let messageId = 1000;
      (this as any).api.config.use(async (_prev: unknown, method: string, payload: any) => {
        calls.push({ method, payload });
        if (unreachable.has(String(payload.chat_id))) {
          return { ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation with a user" };
        }
        if (method === 'getChatMember') {
          if (hidden.has(String(payload.chat_id))) return { ok: false, error_code: 400, description: 'Bad Request: member list is inaccessible' };
          const isMember = payload.user_id === me.id || members.has(`${payload.chat_id}:${payload.user_id}`);
          return { ok: true, result: { status: isMember ? 'member' : 'left', user: { id: payload.user_id } } };
        }
        if (method === 'getFile') return { ok: true, result: { file_id: payload.file_id, file_path: 'x' } };
        return { ok: true, result: method === 'answerCallbackQuery' ? true : { message_id: ++messageId } };
      });
    }
    async start(): Promise<void> {}
  }
  return { ...actual, Bot: OfflineBot };
}

export const person = (id: number, name: string) => ({ id, is_bot: false, first_name: name, username: name.toLowerCase(), language_code: 'en' });
export const privateChat = (id: number) => ({ id, type: 'private', first_name: 'x' });
export const group = (id: number) => ({ id, type: 'supergroup', title: 'Group' });

let updateId = 1;
/** Feeds one update to the bot and waits until its handlers, which it does not await, are done. */
export async function receive(bot: any, update: Record<string, unknown>): Promise<ApiCall[]> {
  calls.length = 0;
  await bot.handleUpdate({ update_id: updateId++, ...update });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return [...calls];
}

export const message = (from: any, chat: any, content: Record<string, unknown>) => ({
  message: { message_id: updateId, date: 1700000000, from, chat, ...content },
});
/** A press on a button; `onMessage` is what the button of the message really carries, if Telegram tells. */
export const press = (from: any, chat: any, data: string, onMessage?: string) => ({
  callback_query: { id: String(updateId), chat_instance: '1', from, data,
    message: {
      message_id: 5, date: 1700000000, chat,
      ...(onMessage && { reply_markup: { inline_keyboard: [[{ text: 'Reply', callback_data: onMessage }]] } }),
    },
  },
});
