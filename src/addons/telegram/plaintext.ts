/**
 * Plain-text fallback for messages whose formatting Telegram cannot parse.
 *
 * Telegram refuses a whole message when it contains, for example, a "<" that is
 * not part of a supported HTML tag. User and staff messages may contain anything,
 * so such a message is sent again without formatting instead of being lost.
 */

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': '\'',
};

/** Whether Telegram refused a message because of its formatting. */
export function isParseError(err: unknown): boolean {
  const { error_code: code, description } = (err ?? {}) as { error_code?: number; description?: string };
  return code === 400 && /can't parse entities/i.test(description ?? '');
}

/**
 * Undoes the escaping done by `strictEscape` in middleware.ts, so the plain text
 * reads "v1.2" instead of "v1\.2".
 *
 * @param text - The message text as it was built for `parseMode`.
 * @param parseMode - The configured parse mode; legacy 'Markdown' text is not escaped.
 */
export function toPlainText(text: string, parseMode: unknown): string {
  switch (parseMode) {
    case 'MarkdownV2':
      return text.replace(/\\([[\]()_*~`>#+\-=|{}.!\\])/g, '$1');
    case 'HTML':
      return text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => HTML_ENTITIES[entity]);
    default:
      return text;
  }
}
