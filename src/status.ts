export interface StatusSnapshot {
  startedAt: string;
  uptimeSec: number;
  wsConnected: boolean;
  lastEventAt: string | null;
  lastPostAt: string | null;
  actionCount: number;
  errorCount: number;
  lastError: string | null;
  rules: string[];
  channels: Array<{ spec: string; channelId: string }>;
  dryRun: boolean;
}

/** Servisin canli durumunu web arayuzune tasiyan basit bellek ici kayit. */
export class StatusBoard {
  readonly startedAt = Date.now();
  wsConnected = false;
  lastEventAt?: number;
  lastPostAt?: number;
  actionCount = 0;
  errorCount = 0;
  lastError?: string;
  rules: string[] = [];
  channels: Array<{ spec: string; channelId: string }> = [];
  dryRun = false;

  markEvent(): void {
    this.lastEventAt = Date.now();
  }

  markPost(): void {
    this.lastPostAt = Date.now();
  }

  markAction(): void {
    this.actionCount += 1;
  }

  markError(message: string): void {
    this.errorCount += 1;
    this.lastError = message;
  }

  snapshot(): StatusSnapshot {
    return {
      startedAt: new Date(this.startedAt).toISOString(),
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      wsConnected: this.wsConnected,
      lastEventAt: this.lastEventAt ? new Date(this.lastEventAt).toISOString() : null,
      lastPostAt: this.lastPostAt ? new Date(this.lastPostAt).toISOString() : null,
      actionCount: this.actionCount,
      errorCount: this.errorCount,
      lastError: this.lastError ?? null,
      rules: [...this.rules],
      channels: [...this.channels],
      dryRun: this.dryRun,
    };
  }
}
