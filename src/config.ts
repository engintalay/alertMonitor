import { readFileSync, statSync, watchFile, unwatchFile } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { LogLevel } from './logger.js';

const boolFromEnv = z.preprocess((value) => {
  if (typeof value !== 'string') return value;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}, z.boolean());

const EnvSchema = z.object({
  MM_URL: z.string().url(),
  AUTH_MODE: z.enum(['browser', 'login']).default('browser'),
  MM_TOKEN: z.string().min(1).optional(),
  CHROME_PROFILE_DIR: z
    .string()
    .default(resolve(homedir(), '.config/google-chrome/Default')),
  MM_LOGIN_ID: z.string().min(1).optional(),
  MM_PASSWORD: z.string().min(1).optional(),
  MM_PASSWORD_FILE: z.string().min(1).optional(),
  RULES_FILE: z.string().default('config/rules.yaml'),
  DB_PATH: z.string().default('data/alertmonitor.db'),
  DRY_RUN: boolFromEnv.default(false),
  ALLOW_EXEC: boolFromEnv.default(false),
  CATCHUP_ON_START: boolFromEnv.default(false),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  WS_HEALTH_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  WS_MAX_BACKOFF_MS: z.coerce.number().int().positive().default(60_000),
  WEB_ENABLED: boolFromEnv.default(true),
  WEB_HOST: z.string().default('127.0.0.1'),
  WEB_PORT: z.coerce.number().int().positive().default(8787),
});

export type AppConfig = z.infer<typeof EnvSchema> & {
  baseUrl: string;
  wsUrl: string;
  rulesPath: string;
  dbPath: string;
  logLevel: LogLevel;
};

export function loadConfig(cwd = process.cwd()): AppConfig {
  try {
    // Node >= 20.12
    (process as unknown as { loadEnvFile?: (path: string) => void }).loadEnvFile?.(
      resolve(cwd, '.env'),
    );
  } catch {
    // .env yoksa sorun degil
  }

  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Gecersiz ortam degiskenleri: ${issues}`);
  }

  const env = parsed.data;
  const baseUrl = env.MM_URL.replace(/\/+$/, '');
  const wsUrl = `${baseUrl.replace(/^http/, 'ws')}/api/v4/websocket`;

  return {
    ...env,
    baseUrl,
    wsUrl,
    rulesPath: isAbsolute(env.RULES_FILE) ? env.RULES_FILE : resolve(cwd, env.RULES_FILE),
    dbPath: isAbsolute(env.DB_PATH) ? env.DB_PATH : resolve(cwd, env.DB_PATH),
    logLevel: env.LOG_LEVEL,
  };
}

const HttpActionSchema = z.object({
  url: z.string().url(),
  method: z.string().default('POST'),
  headers: z.record(z.string(), z.string()).default({}),
  body: z.string().optional(),
  timeout_ms: z.number().int().positive().default(10_000),
});

const ExecActionSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  timeout_ms: z.number().int().positive().default(10_000),
  // Komut ciktisini mesajin thread'ine cevap olarak gonder.
  reply_output: z.boolean().default(true),
});

export const RuleSchema = z
  .object({
    name: z.string().min(1),
    enabled: z.boolean().default(true),
    // Bu kuralin calistirilmasi icin onay reaksiyonu istenir.
    confirm: z.boolean().default(false),
    match: z.object({
      channels: z.array(z.string().min(1)).min(1),
      keywords: z.array(z.string()).default([]),
      regex: z.string().optional(),
      from_users: z.array(z.string()).default([]),
      mention_me: z.boolean().default(false),
      ignore_own: z.boolean().default(true),
      case_sensitive: z.boolean().default(false),
    }),
    action: z.object({
      type: z.enum(['reply', 'post', 'react', 'http', 'exec']),
      target: z.string().default('same'),
      message: z.string().default(''),
      react: z.string().default('eyes'),
      http: HttpActionSchema.optional(),
      exec: ExecActionSchema.optional(),
    }),
  })
  .superRefine((rule, ctx) => {
    if (rule.action.type === 'http' && !rule.action.http) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['action', 'http'],
        message: 'type=http icin action.http zorunlu',
      });
    }
    if (rule.action.type === 'exec' && !rule.action.exec) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['action', 'exec'],
        message: 'type=exec icin action.exec zorunlu',
      });
    }
    if (rule.match.regex) {
      try {
        const pattern = rule.match.regex.startsWith('(?i)')
          ? rule.match.regex.slice(4)
          : rule.match.regex;
        new RegExp(pattern, rule.match.case_sensitive ? '' : 'i');
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['match', 'regex'],
          message: `gecersiz regex: ${(error as Error).message}`,
        });
      }
    }
  });

export type Rule = z.infer<typeof RuleSchema>;

const RulesFileSchema = z.object({
  rules: z.array(RuleSchema).default([]),
});

export function loadRules(path: string): Rule[] {
  return parseRulesText(readFileSync(path, 'utf8'), path);
}

export function parseRulesText(raw: string, source = 'rules'): Rule[] {
  const doc = parseYaml(raw);
  const parsed = RulesFileSchema.safeParse(doc ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Gecersiz kural dosyasi (${source}): ${issues}`);
  }
  return parsed.data.rules;
}

export type ValidationResult =
  | { ok: true; rules: Rule[] }
  | { ok: false; errors: string[] };

/** YAML metnini dosyaya yazmadan dogrular (web arayuzu icin). */
export function validateRulesText(raw: string): ValidationResult {
  try {
    const doc = parseYaml(raw);
    const parsed = RulesFileSchema.safeParse(doc ?? {});
    if (!parsed.success) {
      return {
        ok: false,
        errors: parsed.error.issues.map(
          (issue) => `${issue.path.join('.') || '(kok)'}: ${issue.message}`,
        ),
      };
    }
    return { ok: true, rules: parsed.data.rules };
  } catch (error) {
    return { ok: false, errors: [(error as Error).message] };
  }
}

export interface RulesWatcher {
  close(): void;
}

export function watchRules(
  path: string,
  onChange: (rules: Rule[]) => void,
  onError: (error: Error) => void,
): RulesWatcher {
  let lastMtime = 0;
  try {
    lastMtime = statSync(path).mtimeMs;
  } catch {
    // dosya henuz yok
  }

  let timer: NodeJS.Timeout | undefined;
  const listener = (curr: { mtimeMs: number }) => {
    if (curr.mtimeMs === lastMtime) return;
    lastMtime = curr.mtimeMs;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        onChange(loadRules(path));
      } catch (error) {
        onError(error as Error);
      }
    }, 300);
  };

  watchFile(path, { interval: 1000 }, listener);

  return {
    close() {
      if (timer) clearTimeout(timer);
      unwatchFile(path, listener);
    },
  };
}
