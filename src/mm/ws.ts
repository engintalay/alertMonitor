import type { Logger } from '../logger.js';
import type { TokenProvider } from '../token/types.js';
import type { WSMessage } from '../types.js';

export interface MMWebSocketOptions {
  url: string;
  tokens: TokenProvider;
  logger: Logger;
  onEvent: (message: WSMessage) => void;
  onConnect?: () => void | Promise<void>;
  onDisconnect?: () => void;
  maxBackoffMs?: number;
}

export class MMWebSocket {
  private socket?: WebSocket;
  private stopped = true;
  private backoffMs = 1000;
  private reconnectTimer?: NodeJS.Timeout;
  private openedAt = 0;
  private authFailures = 0;

  constructor(private readonly options: MMWebSocketOptions) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.socket?.close();
    this.socket = undefined;
  }

  /** Baglantiyi zorla kapatir; reconnect dongusu devreye girer. */
  reconnect(): void {
    this.socket?.close();
  }

  isOpen(): boolean {
    return this.socket?.readyState === 1;
  }

  private connect(): void {
    if (this.stopped) return;
    this.options.logger.info('WebSocket baglaniyor', { url: this.options.url });

    const socket = new WebSocket(this.options.url);
    this.socket = socket;

    socket.onopen = async () => {
      this.openedAt = Date.now();
      try {
        const token = await this.options.tokens.getToken();
        socket.send(
          JSON.stringify({
            seq: 1,
            action: 'authentication_challenge',
            data: { token },
          }),
        );
      } catch (error) {
        this.options.logger.error('WebSocket token alinamadi', {
          error: (error as Error).message,
        });
        socket.close();
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      let message: WSMessage;
      try {
        message = JSON.parse(String(event.data)) as WSMessage;
      } catch {
        return;
      }

      if (message.event === 'hello') {
        this.backoffMs = 1000;
        this.authFailures = 0;
        this.options.logger.info('WebSocket baglandi');
        void Promise.resolve(this.options.onConnect?.()).catch((error: unknown) => {
          this.options.logger.error('onConnect hatasi', {
            error: (error as Error).message,
          });
        });
      }

      this.options.onEvent(message);
    };

    socket.onerror = () => {
      // ayrinti onclose'da ele alinir
    };

    socket.onclose = (event: CloseEvent) => {
      if (this.socket === socket) this.socket = undefined;
      if (this.stopped) return;

      this.options.onDisconnect?.();

      const livedMs = this.openedAt ? Date.now() - this.openedAt : 0;
      if (livedMs < 5000) {
        this.authFailures += 1;
        if (this.authFailures >= 2) {
          this.options.tokens.invalidate();
          this.authFailures = 0;
        }
      }

      this.scheduleReconnect(event.code, event.reason);
    };
  }

  private scheduleReconnect(code: number, reason: string): void {
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, this.options.maxBackoffMs ?? 60_000);
    this.options.logger.warn('WebSocket kapandi, yeniden baglanilacak', {
      code,
      reason,
      delayMs: delay,
    });
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }
}
