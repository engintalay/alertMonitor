export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export class Logger {
  constructor(
    private readonly level: LogLevel = 'info',
    private readonly scope = 'alertmonitor',
  ) {}

  child(scope: string): Logger {
    return new Logger(this.level, `${this.scope}:${scope}`);
  }

  debug(msg: string, extra?: Record<string, unknown>): void {
    this.write('debug', msg, extra);
  }

  info(msg: string, extra?: Record<string, unknown>): void {
    this.write('info', msg, extra);
  }

  warn(msg: string, extra?: Record<string, unknown>): void {
    this.write('warn', msg, extra);
  }

  error(msg: string, extra?: Record<string, unknown>): void {
    this.write('error', msg, extra);
  }

  private write(level: LogLevel, msg: string, extra?: Record<string, unknown>): void {
    if (LEVELS[level] < LEVELS[this.level]) return;
    const line = {
      ts: new Date().toISOString(),
      level,
      scope: this.scope,
      msg,
      ...(extra ?? {}),
    };
    const out = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
    out.write(`${JSON.stringify(line)}\n`);
  }
}
