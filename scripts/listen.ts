import { loadConfig } from '../src/config.js';
import { Logger } from '../src/logger.js';
import { MMWebSocket } from '../src/mm/ws.js';
import { createTokenProvider } from '../src/token/index.js';
import type { PostedEventData, WSMessage } from '../src/types.js';

const seconds = Number(process.argv[2] ?? '30');
const config = loadConfig();
const logger = new Logger(config.logLevel, 'listen');
const tokens = createTokenProvider(config, logger);

const ws = new MMWebSocket({
  url: config.wsUrl,
  tokens,
  logger: logger.child('ws'),
  onEvent: (message: WSMessage) => {
    if (message.event === 'hello') {
      console.log('HELLO');
      return;
    }
    if (message.event !== 'posted') {
      if (message.event?.startsWith('reaction_')) {
        console.log('EVENT', message.event, JSON.stringify(message.data));
      } else {
        console.log('EVENT', message.event);
      }
      return;
    }
    const data = message.data as PostedEventData | undefined;
    if (!data?.post) return;
    const post = JSON.parse(data.post) as {
      id: string;
      channel_id: string;
      user_id: string;
      message: string;
      root_id: string;
    };
    console.log(
      JSON.stringify({
        event: 'posted',
        channel: data.channel_name,
        channelType: data.channel_type,
        sender: data.sender_name,
        postId: post.id,
        rootId: post.root_id,
        message: post.message,
      }),
    );
  },
});

ws.start();
console.log(`Dinleniyor (${seconds} sn)...`);
setTimeout(() => {
  ws.stop();
  setTimeout(() => process.exit(0), 200);
}, seconds * 1000);
