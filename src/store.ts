import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ActionContext } from './actions.js';

interface MenuRow {
  post_id: string;
  channel_id: string;
  owner_id: string;
  options_json: string;
  created_at: number;
  command_post_id?: string | null;
}

export interface MenuRecord {
  postId: string;
  channelId: string;
  ownerId: string;
  ruleNames: string[];
  createdAt: number;
  /** Bu menuyu acan komut mesajinin id'si (temizlik eslemesi icin). */
  commandPostId?: string;
}

interface ConfirmationRow {
  post_id: string;
  channel_id: string;
  owner_id: string;
  context_json: string;
  created_at: number;
}

export interface ConfirmationRecord {
  postId: string;
  channelId: string;
  ownerId: string;
  context: ActionContext;
  createdAt: number;
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      create table if not exists seen_posts (
        key text primary key,
        post_id text not null,
        rule text not null,
        created_at integer not null
      );
      create index if not exists idx_seen_posts_created_at on seen_posts(created_at);

      create table if not exists channel_state (
        channel_id text primary key,
        last_seen_ms integer not null
      );

      create table if not exists menus (
        post_id text primary key,
        channel_id text not null,
        owner_id text not null,
        options_json text not null,
        created_at integer not null
      );

      create table if not exists confirmations (
        post_id text primary key,
        channel_id text not null,
        owner_id text not null,
        context_json text not null,
        created_at integer not null
      );
    `);
    // Eski veritabanlarinda menuyu acan komut kolonu yoksa ekle.
    const menuCols = this.db.prepare('pragma table_info(menus)').all() as Array<{ name: string }>;
    if (!menuCols.some((col) => col.name === 'command_post_id')) {
      this.db.exec('alter table menus add column command_post_id text');
    }
  }

  hasSeen(key: string): boolean {
    const row = this.db.prepare('select 1 as found from seen_posts where key = ?').get(key);
    return row !== undefined;
  }

  markSeen(key: string, postId: string, rule: string): void {
    this.db
      .prepare(
        'insert or ignore into seen_posts (key, post_id, rule, created_at) values (?, ?, ?, ?)',
      )
      .run(key, postId, rule, Date.now());
  }

  getLastSeen(channelId: string): number | undefined {
    const row = this.db
      .prepare('select last_seen_ms from channel_state where channel_id = ?')
      .get(channelId) as { last_seen_ms: number } | undefined;
    return row?.last_seen_ms;
  }

  setLastSeen(channelId: string, ms: number): void {
    this.db
      .prepare(
        `insert into channel_state (channel_id, last_seen_ms) values (?, ?)
         on conflict(channel_id) do update set last_seen_ms = excluded.last_seen_ms`,
      )
      .run(channelId, ms);
  }

  saveMenu(
    postId: string,
    channelId: string,
    ownerId: string,
    ruleNames: string[],
    commandPostId?: string,
  ): void {
    this.db
      .prepare(
        `insert into menus (post_id, channel_id, owner_id, options_json, created_at, command_post_id)
         values (?, ?, ?, ?, ?, ?)
         on conflict(post_id) do update set
           channel_id = excluded.channel_id,
           owner_id = excluded.owner_id,
           options_json = excluded.options_json,
           created_at = excluded.created_at,
           command_post_id = excluded.command_post_id`,
      )
      .run(postId, channelId, ownerId, JSON.stringify(ruleNames), Date.now(), commandPostId ?? null);
  }

  /** Sure dolmus menuyu siler ve dondurmez. */
  getMenu(postId: string, maxAgeMs = 60 * 60 * 1000): MenuRecord | undefined {
    const row = this.db
      .prepare('select * from menus where post_id = ?')
      .get(postId) as MenuRow | undefined;
    if (!row) return undefined;
    if (Date.now() - row.created_at > maxAgeMs) {
      this.db.prepare('delete from menus where post_id = ?').run(postId);
      return undefined;
    }
    let ruleNames: string[];
    try {
      const parsed: unknown = JSON.parse(row.options_json);
      ruleNames = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch {
      return undefined;
    }
    return {
      postId: row.post_id,
      channelId: row.channel_id,
      ownerId: row.owner_id,
      ruleNames,
      createdAt: row.created_at,
      ...(row.command_post_id ? { commandPostId: row.command_post_id } : {}),
    };
  }

  deleteMenu(postId: string): void {
    this.db.prepare('delete from menus where post_id = ?').run(postId);
  }

  saveConfirmation(postId: string, channelId: string, ownerId: string, context: ActionContext): void {
    this.db
      .prepare(
        `insert into confirmations (post_id, channel_id, owner_id, context_json, created_at)
         values (?, ?, ?, ?, ?)
         on conflict(post_id) do update set
           channel_id = excluded.channel_id,
           owner_id = excluded.owner_id,
           context_json = excluded.context_json,
           created_at = excluded.created_at`,
      )
      .run(postId, channelId, ownerId, JSON.stringify(context), Date.now());
  }

  getConfirmation(postId: string, maxAgeMs = 30 * 60 * 1000): ConfirmationRecord | undefined {
    const row = this.db
      .prepare('select * from confirmations where post_id = ?')
      .get(postId) as ConfirmationRow | undefined;
    if (!row) return undefined;
    if (Date.now() - row.created_at > maxAgeMs) {
      this.db.prepare('delete from confirmations where post_id = ?').run(postId);
      return undefined;
    }
    try {
      const context = JSON.parse(row.context_json) as ActionContext;
      return {
        postId: row.post_id,
        channelId: row.channel_id,
        ownerId: row.owner_id,
        context,
        createdAt: row.created_at,
      };
    } catch {
      return undefined;
    }
  }

  deleteConfirmation(postId: string): void {
    this.db.prepare('delete from confirmations where post_id = ?').run(postId);
  }

  prune(maxAgeMs = 7 * 24 * 60 * 60 * 1000): void {
    const cutoff = Date.now() - maxAgeMs;
    this.db.prepare('delete from seen_posts where created_at < ?').run(cutoff);
    this.db.prepare('delete from menus where created_at < ?').run(cutoff);
    this.db.prepare('delete from confirmations where created_at < ?').run(cutoff);
  }

  close(): void {
    this.db.close();
  }
}
