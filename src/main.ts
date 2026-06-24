import { Notice, Plugin, TFile, type EventRef } from "obsidian";
import {
  DEFAULT_SETTINGS,
  S3SyncSettingTab,
  ensureVaultId,
  type S3SyncSettings,
} from "./settings";
import { ensureValidTokens, getCredentialsProvider, SignInModal } from "./auth";
import { createS3Client } from "./s3client";
import { listLocalFiles } from "./fileutils";
import { runSyncCycle } from "./sync";
import { Logger } from "./logger";

export default class S3SyncPlugin extends Plugin {
  settings!: S3SyncSettings;
  logger!: Logger;

  private statusBarEl: HTMLElement | null = null;
  private syncInProgress = false;
  private periodicTimer: number | null = null;
  private debounceTimer: number | null = null;
  private fileEventRefs: EventRef[] = [];

  async onload(): Promise<void> {
    await this.loadSettings();
    this.logger = new Logger(this.settings.logLevel);
    if (ensureVaultId(this.settings, this.app.vault.getName())) await this.saveSettings();

    this.addRibbonIcon("refresh-cw", "Sync vault with S3", () => this.triggerSync());

    this.addCommand({
      id: "sync-now",
      name: "Sync now",
      callback: () => this.triggerSync(),
    });
    this.addCommand({
      id: "sign-in",
      name: "Sign in to AWS Cognito",
      callback: () =>
        new SignInModal(this.app, this, () => this.reconfigureStatusBar()).open(),
    });
    this.addCommand({
      id: "force-full-sync",
      name: "Force full sync (reset baseline)",
      callback: async () => {
        this.settings.lastSyncManifest = null;
        await this.saveSettings();
        await this.triggerSync();
      },
    });

    this.addSettingTab(new S3SyncSettingTab(this.app, this));

    this.reconfigureStatusBar();
    this.reconfigureTriggers();
  }

  onunload(): void {
    this.teardownTriggers();
  }

  async loadSettings(): Promise<void> {
    const data = (await this.loadData()) ?? {};
    this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.logger?.setLevel(this.settings.logLevel);
  }

  reconfigureStatusBar(): void {
    if (this.settings.showStatusBar) {
      if (!this.statusBarEl) {
        this.statusBarEl = this.addStatusBarItem();
        this.statusBarEl.addClass("s3sync-status-bar");
        this.statusBarEl.onclick = () => this.triggerSync();
      }
      this.updateStatusBar();
    } else if (this.statusBarEl) {
      this.statusBarEl.remove();
      this.statusBarEl = null;
    }
  }

  private updateStatusBar(state?: "idle" | "syncing" | "error"): void {
    if (!this.statusBarEl) return;
    this.statusBarEl.removeClass("is-syncing");
    this.statusBarEl.removeClass("is-error");
    if (state === "syncing") {
      this.statusBarEl.addClass("is-syncing");
      this.statusBarEl.setText("S3: syncing...");
      return;
    }
    if (state === "error") {
      this.statusBarEl.addClass("is-error");
      this.statusBarEl.setText("S3: error");
      return;
    }
    if (this.settings.lastSyncTime > 0) {
      const ago = formatRelativeTime(this.settings.lastSyncTime);
      this.statusBarEl.setText(`S3: ${ago}`);
    } else {
      this.statusBarEl.setText("S3: never synced");
    }
  }

  reconfigureTriggers(): void {
    this.teardownTriggers();
    const trigger = this.settings.syncTrigger;

    if (trigger === "on-change") {
      const debounced = () => {
        if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
        this.debounceTimer = window.setTimeout(() => {
          this.debounceTimer = null;
          this.triggerSync();
        }, this.settings.debounceDelayMs);
      };
      this.fileEventRefs.push(this.app.vault.on("modify", () => debounced()));
      this.fileEventRefs.push(
        this.app.vault.on("create", (f) => {
          if (f instanceof TFile) debounced();
        }),
      );
      this.fileEventRefs.push(this.app.vault.on("delete", () => debounced()));
      this.fileEventRefs.push(this.app.vault.on("rename", () => debounced()));
      for (const ref of this.fileEventRefs) this.registerEvent(ref);
    }

    if (trigger === "periodic") {
      const intervalMs = Math.max(1, this.settings.periodicIntervalMinutes) * 60 * 1000;
      this.periodicTimer = window.setInterval(() => this.triggerSync(), intervalMs);
      this.registerInterval(this.periodicTimer);
    }
  }

  private teardownTriggers(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.periodicTimer !== null) {
      window.clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
    this.fileEventRefs = [];
  }

  async triggerSync(): Promise<void> {
    if (this.syncInProgress) {
      new Notice("Sync already running.");
      return;
    }
    if (!this.settings.s3BucketName || !this.settings.s3Prefix) {
      new Notice("Loadstone: configure bucket and prefix in settings first.");
      return;
    }
    if (
      !this.settings.cognitoUserPoolId ||
      !this.settings.cognitoClientId ||
      !this.settings.cognitoIdentityPoolId
    ) {
      new Notice("Loadstone: configure Cognito IDs in settings first.");
      return;
    }

    this.syncInProgress = true;
    this.updateStatusBar("syncing");
    try {
      const ok = await ensureValidTokens(this);
      if (!ok) {
        new Notice("Loadstone: please sign in.");
        new SignInModal(this.app, this, () => this.reconfigureStatusBar()).open();
        return;
      }

      const credentials = getCredentialsProvider(this.settings);
      const s3 = createS3Client(this.settings, credentials);

      const localFiles = await listLocalFiles(
        this.app.vault.adapter,
        this.settings.excludePatterns,
        this.settings.maxFileSizeMB,
        this.settings.lastSyncManifest?.files,
        (msg) => this.logger.warn(msg),
      );
      this.logger.debug(`Local file count: ${Object.keys(localFiles).length}`);

      const { result, mergedManifest } = await runSyncCycle({
        s3,
        adapter: this.app.vault.adapter,
        bucket: this.settings.s3BucketName,
        prefix: this.settings.s3Prefix,
        vaultId: this.settings.vaultId,
        baseManifest: this.settings.lastSyncManifest,
        localFiles,
        conflictResolution: this.settings.conflictResolution,
      });

      this.logger.info("Sync result", result);

      if (result.failed.length > 0) {
        const sample = result.failed.slice(0, 3).map((f) => `${f.path}: ${f.error}`).join("\n");
        const more = result.failed.length > 3 ? `\n+${result.failed.length - 3} more` : "";
        new Notice(`Loadstone: ${result.failed.length} file(s) failed.\n${sample}${more}`, 10000);
        this.updateStatusBar("error");
      } else {
        this.settings.lastSyncManifest = mergedManifest;
        this.settings.lastSyncTime = Date.now();
        await this.saveSettings();
        const summary = summarizeResult(result);
        if (summary) new Notice(`Loadstone: ${summary}`);
        this.updateStatusBar("idle");
      }

      try {
        s3.destroy();
      } catch {
        // ignore
      }
    } catch (e) {
      this.logger.error("Sync failed", e);
      new Notice(`Loadstone sync failed: ${(e as Error).message}`, 10000);
      this.updateStatusBar("error");
    } finally {
      this.syncInProgress = false;
    }
  }
}

function summarizeResult(r: {
  pushed: string[];
  pulled: string[];
  deletedLocal: string[];
  deletedRemote: string[];
  conflicts: string[];
}): string {
  const parts: string[] = [];
  if (r.pushed.length) parts.push(`${r.pushed.length} pushed`);
  if (r.pulled.length) parts.push(`${r.pulled.length} pulled`);
  if (r.deletedLocal.length) parts.push(`${r.deletedLocal.length} deleted locally`);
  if (r.deletedRemote.length) parts.push(`${r.deletedRemote.length} deleted on remote`);
  if (r.conflicts.length) parts.push(`${r.conflicts.length} conflict(s)`);
  if (parts.length === 0) return "up to date";
  return parts.join(", ");
}

function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts;
  const sec = Math.round(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  return `${day}d ago`;
}
