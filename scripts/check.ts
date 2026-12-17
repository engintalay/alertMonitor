import { loadConfig } from '../src/config.js';
import { Logger } from '../src/logger.js';
import { MMClient } from '../src/mm/client.js';
import { ChannelResolver } from '../src/mm/resolve.js';
import { createTokenProvider } from '../src/token/index.js';

const config = loadConfig();
const logger = new Logger(config.logLevel, 'check');
const tokens = createTokenProvider(config, logger);
const client = new MMClient(config.baseUrl, tokens, logger.child('api'));

const me = await client.getMe();
console.log(
  JSON.stringify(
    {
      ok: true,
      user: {
        id: me.id,
        username: me.username,
        email: me.email,
        auth_service: me.auth_service ?? 'email',
        mfa_active: me.mfa_active ?? false,
      },
    },
    null,
    2,
  ),
);

const teams = await client.getTeams();
console.log(
  'Takimlar:',
  teams.map((team) => `${team.name} (${team.display_name})`).join(', ') || '(yok)',
);

const resolver = new ChannelResolver(client, me, logger.child('resolve'));
const selfChannel = await resolver.resolve('self');
console.log('Self-DM channel_id:', selfChannel);
