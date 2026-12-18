import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isMap, isSeq, parseDocument } from 'yaml';
import { validateRulesText, RuleSchema, type Rule } from '../config.js';
import type { Logger } from '../logger.js';
import type { StatusBoard } from '../status.js';

export interface WebServerOptions {
  host: string;
  port: number;
  rulesPath: string;
  status: StatusBoard;
  /** Kaydedilen kurallari hemen devreye alir (watcher'a ek olarak). */
  onRulesSaved: () => Promise<void>;
  logger: Logger;
}

export interface WebServer {
  url: string;
  close(): void;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function startWebServer(options: WebServerOptions): WebServer {
  const html = readFileSync(new URL('./ui.html', import.meta.url), 'utf8');

  const server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      options.logger.error('Web istegi hatasi', {
        url: req.url,
        error: (error as Error).message,
      });
      sendJson(res, 500, { error: (error as Error).message });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const hostHeader = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!ALLOWED_HOSTS.has(hostHeader)) {
      sendJson(res, 403, { error: 'Sadece localhost erisimine izin var' });
      return;
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (method === 'GET' && (path === '/' || path === '/index.html')) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    if (method === 'GET' && path === '/api/status') {
      sendJson(res, 200, options.status.snapshot());
      return;
    }

    if (method === 'GET' && path === '/api/rules') {
      const raw = readFileSync(options.rulesPath, 'utf8');
      const result = validateRulesText(raw);
      if (!result.ok) {
        sendJson(res, 200, { raw, rules: [], errors: result.errors });
        return;
      }
      sendJson(res, 200, { raw, rules: result.rules.map(summarize), errors: [] });
      return;
    }

    if (method === 'POST' && path === '/api/rules/validate') {
      const body = await readJson<{ raw?: string }>(req);
      const result = validateRulesText(String(body.raw ?? ''));
      if (!result.ok) {
        sendJson(res, 400, { error: result.errors.join('; '), errors: result.errors });
        return;
      }
      sendJson(res, 200, { ok: true, rules: result.rules.map(summarize) });
      return;
    }

    if (method === 'POST' && path === '/api/rules/add') {
      const body = await readJson<{ rule?: unknown }>(req);
      const parsed = RuleSchema.safeParse(body.rule);
      if (!parsed.success) {
        const errors = parsed.error.issues.map(
          (issue) => `${issue.path.join('.') || '(kok)'}: ${issue.message}`,
        );
        sendJson(res, 400, { error: errors.join('; '), errors });
        return;
      }
      const rule = parsed.data;
      const raw = readFileSync(options.rulesPath, 'utf8');
      const doc = parseDocument(raw);
      let seq = doc.get('rules');
      if (!isSeq(seq)) {
        doc.set('rules', doc.createNode([]));
        seq = doc.get('rules');
      }
      if (!isSeq(seq)) throw new Error('rules listesi olusturulamadi');
      const exists = seq.items.some((item) => isMap(item) && item.get('name') === rule.name);
      if (exists) {
        sendJson(res, 409, { error: `Bu isimde kural zaten var: ${rule.name}` });
        return;
      }
      seq.items.push(doc.createNode(toRuleNode(rule)));
      const nextRaw = doc.toString();
      const result = validateRulesText(nextRaw);
      if (!result.ok) {
        sendJson(res, 400, { error: result.errors.join('; '), errors: result.errors });
        return;
      }
      writeRulesFile(options.rulesPath, nextRaw);
      await options.onRulesSaved();
      options.logger.info('Kural eklendi', { rule: rule.name });
      sendJson(res, 200, { ok: true, raw: nextRaw, rules: result.rules.map(summarize) });
      return;
    }

    if (method === 'POST' && path === '/api/rules/update') {
      const body = await readJson<{ originalName?: string; rule?: unknown }>(req);
      const originalName = String(body.originalName ?? '');
      const parsed = RuleSchema.safeParse(body.rule);
      if (!parsed.success) {
        const errors = parsed.error.issues.map(
          (issue) => `${issue.path.join('.') || '(kok)'}: ${issue.message}`,
        );
        sendJson(res, 400, { error: errors.join('; '), errors });
        return;
      }
      const rule = parsed.data;
      const raw = readFileSync(options.rulesPath, 'utf8');
      const doc = parseDocument(raw);
      const seq = doc.get('rules');
      if (!isSeq(seq)) throw new Error('rules listesi bulunamadi');
      const index = seq.items.findIndex((item) => isMap(item) && item.get('name') === originalName);
      if (index < 0) throw new Error(`Kural bulunamadi: ${originalName}`);
      const nameTaken = seq.items.some(
        (item, i) => i !== index && isMap(item) && item.get('name') === rule.name,
      );
      if (nameTaken) {
        sendJson(res, 409, { error: `Bu isimde kural zaten var: ${rule.name}` });
        return;
      }
      // Dugumu yerinde guncelle: kuralin uzerindeki yorumlar korunur.
      const node = seq.items[index];
      if (!isMap(node)) throw new Error('Kural dugumu bulunamadi');
      const next = toRuleNode(rule);
      node.items = [];
      for (const [key, value] of Object.entries(next)) {
        node.set(key, doc.createNode(value));
      }
      const nextRaw = doc.toString();
      const result = validateRulesText(nextRaw);
      if (!result.ok) {
        sendJson(res, 400, { error: result.errors.join('; '), errors: result.errors });
        return;
      }
      writeRulesFile(options.rulesPath, nextRaw);
      await options.onRulesSaved();
      options.logger.info('Kural guncellendi', { rule: rule.name, originalName });
      sendJson(res, 200, { ok: true, raw: nextRaw, rules: result.rules.map(summarize) });
      return;
    }

    if (method === 'PUT' && path === '/api/rules') {
      const body = await readJson<{ raw?: string }>(req);
      const raw = String(body.raw ?? '');
      const result = validateRulesText(raw);
      if (!result.ok) {
        sendJson(res, 400, { error: result.errors.join('; '), errors: result.errors });
        return;
      }
      writeRulesFile(options.rulesPath, raw);
      await options.onRulesSaved();
      options.logger.info('Kurallar web arayuzunden kaydedildi', {
        count: result.rules.length,
      });
      sendJson(res, 200, { ok: true, rules: result.rules.map(summarize) });
      return;
    }

    if (method === 'POST' && path === '/api/rules/toggle') {
      const body = await readJson<{ name?: string; enabled?: boolean }>(req);
      const name = String(body.name ?? '');
      const enabled = Boolean(body.enabled);
      const raw = readFileSync(options.rulesPath, 'utf8');
      const doc = parseDocument(raw);
      const seq = doc.get('rules');
      if (!isSeq(seq)) throw new Error('rules listesi bulunamadi');
      let found = false;
      for (const item of seq.items) {
        if (isMap(item) && item.get('name') === name) {
          item.set('enabled', enabled);
          found = true;
        }
      }
      if (!found) throw new Error(`Kural bulunamadi: ${name}`);
      const nextRaw = doc.toString();
      const result = validateRulesText(nextRaw);
      if (!result.ok) throw new Error(result.errors.join('; '));
      writeRulesFile(options.rulesPath, nextRaw);
      await options.onRulesSaved();
      options.logger.info('Kural durumu degistirildi', { rule: name, enabled });
      sendJson(res, 200, { ok: true, raw: nextRaw, rules: result.rules.map(summarize) });
      return;
    }

    if (method === 'POST' && path === '/api/rules/delete') {
      const body = await readJson<{ name?: string }>(req);
      const name = String(body.name ?? '');
      const raw = readFileSync(options.rulesPath, 'utf8');
      const doc = parseDocument(raw);
      const seq = doc.get('rules');
      if (!isSeq(seq)) throw new Error('rules listesi bulunamadi');
      const before = seq.items.length;
      seq.items = seq.items.filter((item) => !(isMap(item) && item.get('name') === name));
      if (seq.items.length === before) throw new Error(`Kural bulunamadi: ${name}`);
      const nextRaw = doc.toString();
      const result = validateRulesText(nextRaw);
      if (!result.ok) throw new Error(result.errors.join('; '));
      writeRulesFile(options.rulesPath, nextRaw);
      await options.onRulesSaved();
      options.logger.info('Kural silindi', { rule: name });
      sendJson(res, 200, { ok: true, raw: nextRaw, rules: result.rules.map(summarize) });
      return;
    }

    sendJson(res, 404, { error: 'Bulunamadi' });
  }

  server.listen(options.port, options.host, () => {
    options.logger.info('Web arayuzu hazir', {
      url: `http://${options.host}:${options.port}`,
    });
  });

  server.on('error', (error) => {
    options.logger.error('Web sunucusu hatasi', { error: error.message });
  });

  return {
    url: `http://${options.host}:${options.port}`,
    close() {
      server.close();
    },
  };
}

/** Varsayilan degerleri dosyaya yazmadan sade bir YAML dugumu uretir. */
function toRuleNode(rule: Rule): Record<string, unknown> {
  const match: Record<string, unknown> = { channels: rule.match.channels };
  if (rule.match.keywords.length) match.keywords = rule.match.keywords;
  if (rule.match.regex) match.regex = rule.match.regex;
  if (rule.match.from_users.length) match.from_users = rule.match.from_users;
  if (rule.match.mention_me) match.mention_me = true;
  if (!rule.match.ignore_own) match.ignore_own = false;
  if (rule.match.case_sensitive) match.case_sensitive = true;

  const action: Record<string, unknown> = { type: rule.action.type };
  if (rule.action.target !== 'same') action.target = rule.action.target;
  if (rule.action.type === 'reply' || rule.action.type === 'post') {
    action.message = rule.action.message;
  }
  if (rule.action.type === 'exec' && rule.action.message) {
    action.message = rule.action.message;
  }
  if (rule.action.type === 'react') action.react = rule.action.react;
  if (rule.action.http) action.http = rule.action.http;
  if (rule.action.exec) action.exec = rule.action.exec;

  return { name: rule.name, enabled: rule.enabled, ...(rule.confirm ? { confirm: true } : {}), match, action };
}

function summarize(rule: Rule) {  return {
    name: rule.name,
    enabled: rule.enabled,
    confirm: rule.confirm,
    channels: rule.match.channels,
    keywords: rule.match.keywords,
    regex: rule.match.regex ?? null,
    fromUsers: rule.match.from_users,
    mentionMe: rule.match.mention_me,
    ignoreOwn: rule.match.ignore_own,
    caseSensitive: rule.match.case_sensitive,
    actionType: rule.action.type,
    target: rule.action.target,
    message: rule.action.message,
    react: rule.action.react,
    http: rule.action.http ?? null,
    exec: rule.action.exec ?? null,
  };
}

function writeRulesFile(path: string, raw: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, raw, 'utf8');
  renameSync(tmp, path);
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJson<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Istek govdesi cok buyuk'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) {
        resolve({} as T);
        return;
      }
      try {
        resolve(JSON.parse(text) as T);
      } catch {
        reject(new Error('Gecersiz JSON'));
      }
    });
    req.on('error', reject);
  });
}
