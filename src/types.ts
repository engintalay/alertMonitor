export interface MMUser {
  id: string;
  username: string;
  email?: string;
  nickname?: string;
  first_name?: string;
  last_name?: string;
  auth_service?: string;
  mfa_active?: boolean;
  roles?: string;
}

export interface MMTeam {
  id: string;
  name: string;
  display_name: string;
}

export interface MMChannel {
  id: string;
  name: string;
  display_name: string;
  type: 'O' | 'P' | 'D' | 'G';
  team_id?: string;
}

export interface MMPost {
  id: string;
  create_at: number;
  update_at: number;
  delete_at: number;
  user_id: string;
  channel_id: string;
  root_id: string;
  message: string;
  type?: string;
  props?: Record<string, unknown>;
  file_ids?: string[];
}

export interface MMPostList {
  order: string[];
  posts: Record<string, MMPost>;
  next_post_id?: string;
  prev_post_id?: string;
}

export interface WSMessage {
  event: string;
  data?: Record<string, unknown>;
  broadcast?: Record<string, unknown>;
  seq?: number;
  status?: string;
}

export interface PostedEventData {
  channel_name?: string;
  channel_display_name?: string;
  channel_type?: string;
  team_id?: string;
  sender_name?: string;
  post?: string;
  mentions?: string;
}

export interface ReactionEventData {
  /** Mattermost bu alani JSON metin olarak gonderir; bazı surumlerde nesnedir. */
  reaction?: string | ReactionInfo;
  post?: string;
  channel_id?: string;
  user_id?: string;
  post_id?: string;
  emoji_name?: string;
}

export interface ReactionInfo {
  userId?: string;
  postId?: string;
  emojiName?: string;
  channelId?: string;
  // Mattermost olayindaki ham alan adlari.
  user_id?: string;
  post_id?: string;
  emoji_name?: string;
}
