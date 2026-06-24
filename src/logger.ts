import type { LogLevel } from "./types";

const LEVELS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export class Logger {
  private level: LogLevel;
  private prefix = "[Loadstone]";

  constructor(level: LogLevel) {
    this.level = level;
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  private should(level: LogLevel): boolean {
    return LEVELS[level] >= LEVELS[this.level];
  }

  debug(...args: unknown[]): void {
    if (this.should("debug")) console.debug(this.prefix, ...args);
  }

  info(...args: unknown[]): void {
    if (this.should("info")) console.info(this.prefix, ...args);
  }

  warn(...args: unknown[]): void {
    if (this.should("warn")) console.warn(this.prefix, ...args);
  }

  error(...args: unknown[]): void {
    if (this.should("error")) console.error(this.prefix, ...args);
  }
}
