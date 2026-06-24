import { App, PluginSettingTab, Setting, Notice } from "obsidian";
import type S3SyncPlugin from "./main";
import type {
  ConflictResolution,
  LogLevel,
  SyncManifest,
  SyncTrigger,
} from "./types";
import { SignInModal } from "./auth";

export interface S3SyncSettings {
  awsRegion: string;
  s3BucketName: string;
  s3Prefix: string;

  cognitoUserPoolId: string;
  cognitoClientId: string;
  cognitoIdentityPoolId: string;

  cognitoRefreshToken: string;
  cognitoIdToken: string;
  cognitoAccessToken: string;
  tokenExpiresAt: number;

  vaultId: string;
  syncTrigger: SyncTrigger;
  periodicIntervalMinutes: number;
  debounceDelayMs: number;
  conflictResolution: ConflictResolution;
  excludePatterns: string[];
  maxFileSizeMB: number;

  lastSyncManifest: SyncManifest | null;
  lastSyncTime: number;

  showStatusBar: boolean;
  logLevel: LogLevel;
}

export const DEFAULT_SETTINGS: S3SyncSettings = {
  awsRegion: "us-east-1",
  s3BucketName: "",
  s3Prefix: "",

  cognitoUserPoolId: "",
  cognitoClientId: "",
  cognitoIdentityPoolId: "",

  cognitoRefreshToken: "",
  cognitoIdToken: "",
  cognitoAccessToken: "",
  tokenExpiresAt: 0,

  vaultId: "",
  syncTrigger: "manual",
  periodicIntervalMinutes: 5,
  debounceDelayMs: 10000,
  conflictResolution: "keep-both",
  excludePatterns: [".obsidian/workspace*", ".trash/**", ".DS_Store"],
  maxFileSizeMB: 50,

  lastSyncManifest: null,
  lastSyncTime: 0,

  showStatusBar: true,
  logLevel: "info",
};

function sanitizeVaultName(name: string): string {
  const cleaned = name
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "vault";
}

export function ensureVaultId(settings: S3SyncSettings, vaultName: string): boolean {
  if (!settings.vaultId) {
    settings.vaultId = sanitizeVaultName(vaultName);
    if (!settings.s3Prefix) {
      settings.s3Prefix = `vaults/${settings.vaultId}/`;
    }
    return true;
  }
  return false;
}

export class S3SyncSettingTab extends PluginSettingTab {
  plugin: S3SyncPlugin;

  constructor(app: App, plugin: S3SyncPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const s = this.plugin.settings;

    containerEl.createEl("h2", { text: "AWS configuration" });

    new Setting(containerEl)
      .setName("AWS region")
      .setDesc("Region of your S3 bucket and Cognito resources, e.g. us-east-1.")
      .addText((t) =>
        t
          .setPlaceholder("us-east-1")
          .setValue(s.awsRegion)
          .onChange(async (v) => {
            s.awsRegion = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("S3 bucket name")
      .setDesc("Name of the bucket that stores all of your vaults.")
      .addText((t) =>
        t
          .setPlaceholder("my-obsidian-vaults")
          .setValue(s.s3BucketName)
          .onChange(async (v) => {
            s.s3BucketName = v.trim();
            s.lastSyncManifest = null;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("S3 prefix for this vault")
      .setDesc(
        "Object key prefix used for this vault. Must be unique per vault. Defaults to vaults/<vault-id>/.",
      )
      .addText((t) =>
        t
          .setPlaceholder("vaults/my-notes/")
          .setValue(s.s3Prefix)
          .onChange(async (v) => {
            let p = v.trim();
            if (p.length > 0 && !p.endsWith("/")) p += "/";
            s.s3Prefix = p;
            s.lastSyncManifest = null;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Vault ID")
      .setDesc("Auto-generated unique identifier for this vault.")
      .addText((t) => {
        t.setValue(s.vaultId).setDisabled(true);
        t.inputEl.style.width = "100%";
      });

    containerEl.createEl("h2", { text: "Cognito authentication" });

    new Setting(containerEl)
      .setName("User Pool ID")
      .setDesc("e.g. us-east-1_AbCdEfGhI")
      .addText((t) =>
        t
          .setPlaceholder("us-east-1_xxxxxxxxx")
          .setValue(s.cognitoUserPoolId)
          .onChange(async (v) => {
            s.cognitoUserPoolId = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("App Client ID")
      .setDesc("Cognito App Client ID (must be a public client, no secret).")
      .addText((t) =>
        t
          .setPlaceholder("xxxxxxxxxxxxxxxxxxxxxxxxxx")
          .setValue(s.cognitoClientId)
          .onChange(async (v) => {
            s.cognitoClientId = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Identity Pool ID")
      .setDesc("e.g. us-east-1:xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx")
      .addText((t) =>
        t
          .setPlaceholder("us-east-1:xxxxxxxx-xxxx-...")
          .setValue(s.cognitoIdentityPoolId)
          .onChange(async (v) => {
            s.cognitoIdentityPoolId = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    const signedIn = !!s.cognitoRefreshToken;
    new Setting(containerEl)
      .setName("Sign in")
      .setDesc(
        signedIn
          ? "You are signed in. Click sign out to clear stored tokens."
          : "Sign in with your Cognito user pool credentials.",
      )
      .addButton((b) =>
        b.setButtonText(signedIn ? "Sign in again" : "Sign in").onClick(() => {
          new SignInModal(this.app, this.plugin, () => this.display()).open();
        }),
      )
      .addButton((b) => {
        b.setButtonText("Sign out").onClick(async () => {
          s.cognitoRefreshToken = "";
          s.cognitoIdToken = "";
          s.cognitoAccessToken = "";
          s.tokenExpiresAt = 0;
          await this.plugin.saveSettings();
          new Notice("Signed out.");
          this.display();
        });
        if (!signedIn) b.setDisabled(true);
      });

    containerEl.createEl("h2", { text: "Sync behavior" });

    new Setting(containerEl)
      .setName("Sync trigger")
      .setDesc("How sync runs are initiated.")
      .addDropdown((d) =>
        d
          .addOption("manual", "Manual only")
          .addOption("on-change", "On file change (debounced)")
          .addOption("periodic", "Periodic interval")
          .setValue(s.syncTrigger)
          .onChange(async (v) => {
            s.syncTrigger = v as SyncTrigger;
            await this.plugin.saveSettings();
            this.plugin.reconfigureTriggers();
          }),
      );

    new Setting(containerEl)
      .setName("Periodic interval (minutes)")
      .setDesc("Minutes between automatic sync runs when the trigger is 'periodic'.")
      .addText((t) =>
        t
          .setPlaceholder("5")
          .setValue(String(s.periodicIntervalMinutes))
          .onChange(async (v) => {
            const n = parseInt(v, 10);
            if (!Number.isNaN(n) && n > 0) {
              s.periodicIntervalMinutes = n;
              await this.plugin.saveSettings();
              this.plugin.reconfigureTriggers();
            }
          }),
      );

    new Setting(containerEl)
      .setName("On-change debounce (ms)")
      .setDesc("Delay after the last edit before triggering a sync.")
      .addText((t) =>
        t
          .setPlaceholder("10000")
          .setValue(String(s.debounceDelayMs))
          .onChange(async (v) => {
            const n = parseInt(v, 10);
            if (!Number.isNaN(n) && n >= 0) {
              s.debounceDelayMs = n;
              await this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName("Conflict resolution")
      .setDesc(
        "What to do when the same file changed on both ends. 'Keep both' renames the local copy and pulls the remote.",
      )
      .addDropdown((d) =>
        d
          .addOption("keep-both", "Keep both versions")
          .addOption("local-wins", "Local wins (overwrite remote)")
          .addOption("remote-wins", "Remote wins (overwrite local)")
          .setValue(s.conflictResolution)
          .onChange(async (v) => {
            s.conflictResolution = v as ConflictResolution;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Exclude patterns")
      .setDesc("One glob per line. Files matching any pattern are skipped.")
      .addTextArea((t) => {
        t.setValue(s.excludePatterns.join("\n")).onChange(async (v) => {
          s.excludePatterns = v
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.length > 0);
          await this.plugin.saveSettings();
        });
        t.inputEl.rows = 5;
        t.inputEl.style.width = "100%";
      });

    new Setting(containerEl)
      .setName("Max file size (MB)")
      .setDesc("Files larger than this are skipped.")
      .addText((t) =>
        t
          .setPlaceholder("50")
          .setValue(String(s.maxFileSizeMB))
          .onChange(async (v) => {
            const n = parseInt(v, 10);
            if (!Number.isNaN(n) && n > 0) {
              s.maxFileSizeMB = n;
              await this.plugin.saveSettings();
            }
          }),
      );

    containerEl.createEl("h2", { text: "Display" });

    new Setting(containerEl)
      .setName("Show status bar")
      .addToggle((t) =>
        t.setValue(s.showStatusBar).onChange(async (v) => {
          s.showStatusBar = v;
          await this.plugin.saveSettings();
          this.plugin.reconfigureStatusBar();
        }),
      );

    new Setting(containerEl)
      .setName("Log level")
      .addDropdown((d) =>
        d
          .addOption("debug", "Debug")
          .addOption("info", "Info")
          .addOption("warn", "Warn")
          .addOption("error", "Error")
          .setValue(s.logLevel)
          .onChange(async (v) => {
            s.logLevel = v as LogLevel;
            await this.plugin.saveSettings();
          }),
      );

    containerEl.createEl("h2", { text: "Actions" });

    new Setting(containerEl)
      .setName("Sync now")
      .addButton((b) =>
        b
          .setButtonText("Run sync")
          .setCta()
          .onClick(() => this.plugin.triggerSync()),
      );

    new Setting(containerEl)
      .setName("Reset sync state")
      .setDesc(
        "Clears the locally stored last-sync manifest. The next sync will re-evaluate every file against the remote.",
      )
      .addButton((b) =>
        b.setButtonText("Reset").onClick(async () => {
          s.lastSyncManifest = null;
          s.lastSyncTime = 0;
          await this.plugin.saveSettings();
          new Notice("Sync state reset.");
        }),
      );
  }
}
