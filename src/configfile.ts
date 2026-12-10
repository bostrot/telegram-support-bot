import * as fs from 'fs';
import * as YAML from 'yaml';

export const CONFIG_PATH = './config/config.yaml';

export interface ConfigFileResult {
  config: Record<string, unknown>;
  /** Operator-facing explanation when the file could not be used, else undefined. */
  problem?: string;
}

/**
 * Reads and parses the YAML config file. Never throws: problems are returned as a
 * message for the operator. The message names the file and, for syntax errors, the
 * line and column, but never echoes file content (it may contain the bot token).
 */
export function readConfigFile(
  path: string = CONFIG_PATH,
  read: (path: string) => string = (p) => fs.readFileSync(p, 'utf8'),
): ConfigFileResult {
  let content: string;
  try {
    content = read(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return {
        config: {},
        problem: `Config file ${path} not found. Copy config/config-sample.yaml to ` +
          `${path} and set at least bot_token, staffchat_id and owner_id.`,
      };
    }
    const code = (err as NodeJS.ErrnoException)?.code || 'unknown error';
    return { config: {}, problem: `Config file ${path} could not be read (${code}).` };
  }

  let parsed: unknown;
  try {
    parsed = YAML.parse(content);
  } catch (err) {
    // The YAML error message quotes the offending source line after the position,
    // so keep only its first line and drop the quoted snippet.
    const reason = String((err as Error)?.message ?? err).split('\n')[0].replace(/:\s*$/, '');
    return {
      config: {},
      problem: `Config file ${path} is not valid YAML: ${reason}. Check the indentation ` +
        'and quotes on that line (compare with config/config-sample.yaml).',
    };
  }

  // YAML.parse('') and a comments-only file return null: treat as an empty config.
  if (parsed === null || parsed === undefined) {
    return { config: {} };
  }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      config: {},
      problem: `Config file ${path} must contain "key: value" settings at the top level ` +
        `(found ${Array.isArray(parsed) ? 'a list' : 'a single value'}).`,
    };
  }
  return { config: parsed as Record<string, unknown> };
}

/** Sample values from config-sample.yaml that must be replaced before running. */
const PLACEHOLDERS: Record<string, string> = {
  staffchat_id: 'SUPERGROUP_CHAT_ID',
  owner_id: 'YOUR_TELEGRAM_ID',
};

interface NumberRule {
  /** Value used when the configured one is unusable. */
  fallback: number;
  /** How the value should look, completing "<key> must be ...". */
  hint: string;
  min: number;
  max?: number;
  /** Fractions such as 0.5 are allowed (otherwise only whole numbers). */
  fraction?: boolean;
  /**
   * When true, a missing key is fine (the defaults in cache.ts cover it) and only
   * a value that is present but unusable is reported.
   */
  optional?: boolean;
}

/** Numeric settings that are checked, with the value used when they are unusable. */
const NUMBER_RULES: Record<string, NumberRule> = {
  spam_time: {
    fallback: 300000, min: 0,
    hint: 'a plain number of milliseconds, e.g. 300000 for 5 minutes',
  },
  spam_cant_msg: { fallback: 5, min: 0, hint: 'a whole number of messages, e.g. 5' },
  // Text such as "7 days" made the auto-close check compare against an invalid
  // date, which closed tickets without stored messages on every run and never
  // closed the others.
  auto_close_after_days: {
    fallback: 0, min: 0, fraction: true, optional: true,
    hint: 'a plain number of days, e.g. 7 (0 turns auto-close off)',
  },
  llm_memory_depth: {
    fallback: 10, min: 0, optional: true,
    hint: 'a whole number of messages, e.g. 10 (0 turns the history off)',
  },
  sentiment_alert_threshold: {
    fallback: 2, min: 1, max: 5, fraction: true, optional: true,
    hint: 'a number from 1 to 5, e.g. 2',
  },
  web_server_port: {
    fallback: 3000, min: 1, max: 65535, optional: true,
    hint: 'a port number from 1 to 65535, e.g. 8080',
  },
};

export const NUMBER_DEFAULTS: Record<string, number> = Object.fromEntries(
  Object.entries(NUMBER_RULES).map(([key, rule]) => [key, rule.fallback]),
);

/** Returns the value as a number when it is usable for the rule, else undefined. */
function toNumber(value: unknown, rule: NumberRule): number | undefined {
  const pattern = rule.fraction ? /^\s*\d+(\.\d+)?\s*$/ : /^\s*\d+\s*$/;
  const number = typeof value === 'string' && pattern.test(value) ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) return undefined;
  if (!rule.fraction && !Number.isInteger(number)) return undefined;
  if (number < rule.min || (rule.max !== undefined && number > rule.max)) return undefined;
  return number;
}

/**
 * Checks config values that commonly go wrong when editing the sample file.
 * Quoted numbers ('300000') are converted in place; values that are not usable
 * numbers (e.g. `5 * 60 * 1000`, which YAML reads as text) are replaced by their
 * default. Returns one warning per problem for the operator. Like readConfigFile,
 * it never echoes the configured values.
 */
export function checkConfigValues(config: Record<string, unknown>): string[] {
  const warnings: string[] = [];

  for (const [key, placeholder] of Object.entries(PLACEHOLDERS)) {
    if (String(config[key] ?? '').trim() !== placeholder) continue;
    let warning = `${key} is still the sample value '${placeholder}' in ${CONFIG_PATH}.`;
    if (key === 'owner_id') {
      // db.ts derives the collection name from owner_id.
      warning += ' Set it before tickets are stored: changing it later starts with an empty ' +
        'ticket history.';
    }
    warnings.push(warning);
  }

  for (const [key, rule] of Object.entries(NUMBER_RULES)) {
    if (rule.optional && !(key in config)) continue;
    const number = toNumber(config[key], rule);
    if (number !== undefined) {
      config[key] = number;
      continue;
    }
    warnings.push(`${key} must be ${rule.hint}; the configured value is not, ` +
      `so ${rule.fallback} is used.`);
    config[key] = rule.fallback;
  }

  return warnings;
}
