import type { Logger } from '../logger.js';
import type { MMUser } from '../types.js';
import type { MMClient } from './client.js';

/**
 * Kanal tanimlarini channel_id'ye cevirir ve cache'ler.
 *
 * Kabul edilen formatlar:
 *   self              -> kendi kendine DM
 *   @kullanici        -> o kullanici ile DM
 *   takim/kanal-adi   -> takim icindeki kanal
 *   <26 karakter id>  -> dogrudan channel_id
 */
export class ChannelResolver {
  private readonly cache = new Map<string, string>();

  constructor(
    private readonly client: MMClient,
    private readonly me: MMUser,
    private readonly logger: Logger,
  ) {}

  async resolve(spec: string): Promise<string> {
    const cached = this.cache.get(spec);
    if (cached) return cached;

    let channelId: string;

    if (spec === 'self') {
      const channel = await this.client.createDirectChannel([this.me.id, this.me.id]);
      channelId = channel.id;
    } else if (spec.startsWith('@')) {
      const username = spec.slice(1);
      const users = await this.client.getUsersByUsernames([username]);
      const user = users[0];
      if (!user) throw new Error(`Kullanici bulunamadi: ${username}`);
      const channel = await this.client.createDirectChannel([this.me.id, user.id]);
      channelId = channel.id;
    } else if (spec.includes('/')) {
      const [teamName, channelName] = spec.split('/', 2);
      if (!teamName || !channelName) {
        throw new Error(`Gecersiz kanal tanimi: ${spec}`);
      }
      const channel = await this.client.getChannelByNameForTeamName(teamName, channelName);
      channelId = channel.id;
    } else if (/^[a-z0-9]{26}$/.test(spec)) {
      const channel = await this.client.getChannel(spec);
      channelId = channel.id;
    } else {
      throw new Error(
        `Kanal tanimi cozulemedi: ${spec} (self | @kullanici | takim/kanal | channel_id)`,
      );
    }

    this.cache.set(spec, channelId);
    this.logger.debug('Kanal cozuldu', { spec, channelId });
    return channelId;
  }

  clear(): void {
    this.cache.clear();
  }

  entries(): Array<{ spec: string; channelId: string }> {
    return [...this.cache.entries()].map(([spec, channelId]) => ({ spec, channelId }));
  }
}
