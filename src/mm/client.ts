import type { Logger } from '../logger.js';
import type { TokenProvider } from '../token/types.js';
import type {
  MMChannel,
  MMPost,
  MMPostList,
  MMTeam,
  MMUser,
} from '../types.js';

interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string | number | undefined>;
}

export class MMClient {
  constructor(
    private readonly baseUrl: string,
    private readonly tokens: TokenProvider,
    private readonly logger: Logger,
  ) {}

  async getMe(): Promise<MMUser> {
    return this.request<MMUser>('/api/v4/users/me');
  }

  async getUser(userId: string): Promise<MMUser> {
    return this.request<MMUser>(`/api/v4/users/${encodeURIComponent(userId)}`);
  }

  async getTeams(): Promise<MMTeam[]> {
    return this.request<MMTeam[]>('/api/v4/users/me/teams');
  }

  async getTeamByName(name: string): Promise<MMTeam> {
    return this.request<MMTeam>(`/api/v4/teams/name/${encodeURIComponent(name)}`);
  }

  async getChannel(channelId: string): Promise<MMChannel> {
    return this.request<MMChannel>(`/api/v4/channels/${encodeURIComponent(channelId)}`);
  }

  async getChannelByName(teamId: string, name: string): Promise<MMChannel> {
    return this.request<MMChannel>(
      `/api/v4/teams/${encodeURIComponent(teamId)}/channels/name/${encodeURIComponent(name)}`,
    );
  }

  async getChannelByNameForTeamName(teamName: string, channelName: string): Promise<MMChannel> {
    return this.request<MMChannel>(
      `/api/v4/teams/name/${encodeURIComponent(teamName)}/channels/name/${encodeURIComponent(channelName)}`,
    );
  }

  async getUsersByUsernames(usernames: string[]): Promise<MMUser[]> {
    return this.request<MMUser[]>('/api/v4/users/usernames', {
      method: 'POST',
      body: usernames,
    });
  }

  async createDirectChannel(userIds: string[]): Promise<MMChannel> {
    return this.request<MMChannel>('/api/v4/channels/direct', {
      method: 'POST',
      body: userIds,
    });
  }

  async getPostsSince(channelId: string, sinceMs: number, perPage = 200): Promise<MMPostList> {
    return this.request<MMPostList>(
      `/api/v4/channels/${encodeURIComponent(channelId)}/posts`,
      { query: { since: sinceMs, per_page: perPage } },
    );
  }

  async getPost(postId: string): Promise<MMPost> {
    return this.request<MMPost>(`/api/v4/posts/${encodeURIComponent(postId)}`);
  }

  async getPostsPage(
    channelId: string,
    options: { beforeId?: string; perPage?: number } = {},
  ): Promise<MMPostList> {
    return this.request<MMPostList>(`/api/v4/channels/${encodeURIComponent(channelId)}/posts`, {
      query: { per_page: options.perPage ?? 100, ...(options.beforeId ? { before: options.beforeId } : {}) },
    });
  }

  async deletePost(postId: string): Promise<void> {
    await this.request(`/api/v4/posts/${encodeURIComponent(postId)}`, { method: 'DELETE' });
  }

  async createPost(input: {
    channel_id: string;
    message: string;
    root_id?: string;
    props?: Record<string, unknown>;
  }): Promise<MMPost> {
    return this.request<MMPost>('/api/v4/posts', {
      method: 'POST',
      body: input,
    });
  }

  async addReaction(userId: string, postId: string, emojiName: string): Promise<unknown> {
    return this.request('/api/v4/reactions', {
      method: 'POST',
      body: { user_id: userId, post_id: postId, emoji_name: emojiName },
    });
  }

  private async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    let attempt = 0;
    let authRetried = false;

    for (;;) {
      attempt += 1;
      const token = await this.tokens.getToken();
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        ...(options.headers ?? {}),
      };
      if (options.body !== undefined) headers['Content-Type'] = 'application/json';

      const response = await fetch(url, {
        method: options.method ?? 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });

      if (response.status === 401 && !authRetried) {
        authRetried = true;
        this.tokens.invalidate();
        this.logger.warn('401 alindi, token yenileniyor', { path });
        continue;
      }

      if (response.status === 429 && attempt <= 3) {
        const retryAfter = Number(response.headers.get('retry-after') ?? '1');
        const waitMs = Math.max(1000, retryAfter * 1000);
        this.logger.warn('Rate limit, bekleniyor', { path, waitMs });
        await sleep(waitMs);
        continue;
      }

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new Error(
          `Mattermost API hatasi ${response.status} ${options.method ?? 'GET'} ${path}: ${body.slice(0, 300)}`,
        );
      }

      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
