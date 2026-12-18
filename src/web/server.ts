import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isMap, isSeq, parseDocument } from 'yaml';
import { validateRulesText, type Rule } from '../config.js';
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

function summarize(rule: Rule) {
  return {
    name: rule.name,
    enabled: rule.enabled,
    channels: rule.match.channels,
    keywords: rule.match.keywords,
    regex: rule.match.regex ?? null,
    actionType: rule.action.type,
    target: rule.action.target,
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
