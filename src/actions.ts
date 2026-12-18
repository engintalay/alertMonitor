import { spawn } from 'node:child_process';
import type { Rule } from './config.js';
import type { Logger } from './logger.js';
import type { MMClient } from './mm/client.js';
import type { ChannelResolver } from './mm/resolve.js';
import type { MMPost, MMUser } from './types.js';

export interface ActionContext {
  post: MMPost;
  channelId: string;
  username: string;
  matched: string[];
  rule: Rule;
}

export interface ActionDeps {
  client: MMClient;
  resolver: ChannelResolver;
  me: MMUser;
  logger: Logger;
  dryRun: boolean;
  allowExec: boolean;
}

const GENERATED_PROPS = { alertmonitor: { generated: true } };

export async function runAction(context: ActionContext, deps: ActionDeps): Promise<void> {
  const { rule } = context;
  const action = rule.action;
  const message = render(action.message || '{{message}}', context);

  if (deps.dryRun) {
    deps.logger.info('DRY_RUN: aksiyon atlandi', {
      rule: rule.name,
      type: action.type,
      target: action.target,
      message,
      postId: context.post.id,
    });
    return;
  }

  switch (action.type) {
    case 'reply': {
      const post = await deps.client.createPost({
        channel_id: context.channelId,
        message,
        root_id: context.post.root_id || context.post.id,
        props: GENERATED_PROPS,
      });
      deps.logger.info('Thread cevabi gonderildi', {
        rule: rule.name,
        postId: post.id,
        rootId: post.root_id,
      });
      return;
    }

    case 'post': {
      const targetChannelId =
        action.target === 'same'
          ? context.channelId
          : await deps.resolver.resolve(action.target);
      const post = await deps.client.createPost({
        channel_id: targetChannelId,
        message,
        props: GENERATED_PROPS,
      });
      deps.logger.info('Mesaj gonderildi', {
        rule: rule.name,
        postId: post.id,
        channelId: targetChannelId,
      });
      return;
    }

    case 'react': {
      await deps.client.addReaction(deps.me.id, context.post.id, action.react);
      deps.logger.info('Reaksiyon eklendi', {
        rule: rule.name,
        postId: context.post.id,
        emoji: action.react,
      });
      return;
    }

    case 'http': {
      if (!action.http) throw new Error('http aksiyonu eksik');
      const url = render(action.http.url, context);
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(action.http.headers)) {
        headers[key] = render(value, context);
      }
      const body =
        action.http.body === undefined ? undefined : render(action.http.body, context);

      const response = await fetch(url, {
        method: action.http.method,
        headers,
        body,
        signal: AbortSignal.timeout(action.http.timeout_ms),
      });
      deps.logger.info('HTTP aksiyonu tamamlandi', {
        rule: rule.name,
        url,
        status: response.status,
      });
      if (!response.ok) {
        deps.logger.warn('HTTP aksiyonu basarisiz', {
          rule: rule.name,
          url,
          status: response.status,
        });
      }
      return;
    }

    case 'exec': {
      if (!deps.allowExec) {
        throw new Error('exec aksiyonu icin ALLOW_EXEC=true gerekli');
      }
      if (!action.exec) throw new Error('exec aksiyonu eksik');
      const args = action.exec.args.map((arg) => render(arg, context));
      const result = await runCommand(action.exec.command, args, {
        timeoutMs: action.exec.timeout_ms,
        env: {
          AM_RULE: rule.name,
          AM_POST_ID: context.post.id,
          AM_CHANNEL_ID: context.channelId,
          AM_USERNAME: context.username,
          AM_MESSAGE: context.post.message,
          AM_MATCH: context.matched.join(','),
        },
      });
      deps.logger.info('Komut calistirildi', {
        rule: rule.name,
        command: action.exec.command,
        code: result.code,
        stdout: result.stdout.slice(0, 500),
        stderr: result.stderr.slice(0, 500),
      });

      if (action.exec.reply_output) {
        const MAX_OUTPUT = 4000;
        const raw = result.code === 0 ? result.stdout : [result.stderr, result.stdout].filter(Boolean).join('\n');
        const output = (raw.trim() || '(komut cikti vermedi)').slice(0, MAX_OUTPUT);
        const header = result.code === 0 ? '' : `Komut basarisiz (code ${result.code})\n`;
        const body = render(action.message || '{{output}}', context).replaceAll(
          '{{output}}',
          header + output,
        );
        const reply = await deps.client.createPost({
          channel_id: context.channelId,
          message: body,
          root_id: context.post.root_id || context.post.id,
          props: GENERATED_PROPS,
        });
        deps.logger.info('Komut ciktisi gonderildi', {
          rule: rule.name,
          postId: reply.id,
          code: result.code,
        });
      }
      return;
    }

    default: {
      const exhaustive: never = action.type;
      throw new Error(`Bilinmeyen aksiyon tipi: ${String(exhaustive)}`);
    }
  }
}

export function render(template: string, context: ActionContext): string {
  return template
    .replaceAll('{{message}}', context.post.message ?? '')
    .replaceAll('{{username}}', context.username)
    .replaceAll('{{channel}}', context.channelId)
    .replaceAll('{{post_id}}', context.post.id)
    .replaceAll('{{rule}}', context.rule.name)
    .replaceAll('{{match}}', context.matched.join(', '));
}

function runCommand(
  command: string,
  args: string[],
  options: { timeoutMs: number; env: Record<string, string> },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...options.env },
      timeout: options.timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < 10_000) stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 10_000) stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}
