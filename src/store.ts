import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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
    `);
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

  prune(maxAgeMs = 7 * 24 * 60 * 60 * 1000): void {
    this.db
      .prepare('delete from seen_posts where created_at < ?')
      .run(Date.now() - maxAgeMs);
  }

  close(): void {
    this.db.close();
  }
}
