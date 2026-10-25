import { App, Modal, type DataAdapter } from "obsidian";
import type { SyncResult } from "./types";

const MAX_LOG_BYTES = 256 * 1024;

/**
 * Persistent, per-device record of every change a sync made. Lives in the
 * plugin folder (never synced) so deletions can be audited after the fact.
 */
export class SyncLog {
  constructor(
    private adapter: DataAdapter,
    readonly path: string,
  ) {}

  async record(result: SyncResult, note?: string): Promise<void> {
    const lines = [`## ${new Date().toISOString()}${note ? ` (${note})` : ""}`];
    const section = (label: string, paths: string[]) => {
      for (const p of paths) lines.push(`${label}\t${p}`);
    };
    section("DELETED LOCAL", result.deletedLocal);
    section("DELETED REMOTE", result.deletedRemote);
    section("CONFLICT", result.conflicts);
    section("CONFLICT COPY", result.conflictCopies);
    section("PULLED", result.pulled);
    section("PUSHED", result.pushed);
    for (const f of result.failed) lines.push(`FAILED\t${f.path}\t${f.error}`);
    if (lines.length === 1) lines.push("up to date");
    await this.append(lines.join("\n") + "\n\n");
  }

  async recordError(message: string): Promise<void> {
    await this.append(`## ${new Date().toISOString()}\nERROR\t${message}\n\n`);
  }

  async read(): Promise<string> {
    return (await this.adapter.exists(this.path)) ? this.adapter.read(this.path) : "";
  }

  private async append(text: string): Promise<void> {
    try {
      const existing = await this.read();
      let next = existing + text;
      if (next.length > MAX_LOG_BYTES) {
        next = next.slice(next.length - MAX_LOG_BYTES / 2);
        next = next.slice(Math.max(0, next.indexOf("\n## ") + 1));
      }
      await this.adapter.write(this.path, next);
    } catch (e) {
      console.warn("[Loadstone] Could not write sync log", e);
    }
  }
}

export class SyncLogModal extends Modal {
  constructor(
    app: App,
    private text: string,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("s3sync-log-modal");
    contentEl.createEl("h2", { text: "Sync log" });
    if (!this.text) {
      contentEl.createEl("p", { text: "No syncs recorded yet." });
      return;
    }
    // Newest run first.
    const runs = this.text.split("\n## ").filter((r) => r.trim().length > 0);
    const newestFirst = runs.reverse().map((r) => (r.startsWith("## ") ? r : `## ${r}`));
    contentEl.createEl("pre", { text: newestFirst.join("\n").trim() });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
