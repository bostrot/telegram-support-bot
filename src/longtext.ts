import { Messenger } from './interfaces';
import { sendMessage, strictEscape } from './middleware';

/** The most characters Telegram accepts in one message. */
export const MAX_TEXT = 4096;

/**
 * Splits a text into parts between words where possible.
 *
 * @param text - The text to split.
 * @param size - The most characters of a part, counted after escaping.
 * @param escape - How the text is escaped later. It works on single characters.
 */
export function splitText(text: string, size: number, escape = (part: string) => part): string[] {
  const parts: string[] = [];
  let rest = text;
  while (escape(rest).length > size) {
    let end = 0;
    let used = 0;
    // By characters as people see them, so that no emoji is cut in half
    for (const char of rest) {
      used += escape(char).length;
      if (used > size) break;
      end += char.length;
    }
    const space = Math.max(rest.lastIndexOf(' ', end), rest.lastIndexOf('\n', end));
    if (space > 0) end = space;
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return [...parts, rest];
}

/** Where a part of a split text belongs. A text that fits is the first and the last part. */
export interface Position {
  first: boolean;
  last: boolean;
}

/**
 * Sends a text that may be too long for Telegram once a header or a greeting is added, in as
 * many messages as needed.
 *
 * @param format - Turns a part of the text into the message to send, escaping it.
 * @param extra - Options as for sendMessage; the buttons go with the last part.
 * @returns The id of the first message, or null when any part could not be sent.
 */
export async function sendLongText(
  chatId: string | number,
  messenger: string,
  text: string,
  format: (part: string, position: Position) => string,
  extra?: Record<string, unknown>,
): Promise<string | null> {
  const whole = { first: true, last: true };
  const tooLong = messenger === Messenger.TELEGRAM && format(text, whole).length > MAX_TEXT;
  const parts = tooLong ? splitText(text, MAX_TEXT - format('', whole).length, strictEscape) : [text];
  let firstId: string | null = null;
  for (const [i, part] of parts.entries()) {
    const position = { first: i === 0, last: i === parts.length - 1 };
    const { reply_markup: _buttons, ...withoutButtons } = extra ?? {};
    const options = extra && !position.last ? withoutButtons : extra;
    const id = await sendMessage(chatId, messenger, format(part, position), ...(options ? [options] : []));
    if (id === null) return null;
    firstId ??= id;
  }
  return firstId ?? '';
}
