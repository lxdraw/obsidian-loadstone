import { App, Modal, Notice, Setting } from "obsidian";
import {
  CognitoIdentityProviderClient,
  InitiateAuthCommand,
  RespondToAuthChallengeCommand,
  AuthFlowType,
  ChallengeNameType,
} from "@aws-sdk/client-cognito-identity-provider";
import { fromCognitoIdentityPool } from "@aws-sdk/credential-providers";
import type { AwsCredentialIdentityProvider } from "@smithy/types";
import { createCognitoIdpClient, ObsidianHttpHandler } from "./s3client";
import type { S3SyncSettings } from "./settings";
import type S3SyncPlugin from "./main";
import type { CognitoTokens } from "./types";

const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;

function loginsKey(settings: S3SyncSettings): string {
  return `cognito-idp.${settings.awsRegion}.amazonaws.com/${settings.cognitoUserPoolId}`;
}

function tokensFromAuthResult(authResult: {
  IdToken?: string;
  AccessToken?: string;
  RefreshToken?: string;
  ExpiresIn?: number;
}): CognitoTokens {
  if (!authResult.IdToken || !authResult.AccessToken) {
    throw new Error("Cognito did not return tokens");
  }
  const expiresIn = authResult.ExpiresIn ?? 3600;
  return {
    idToken: authResult.IdToken,
    accessToken: authResult.AccessToken,
    refreshToken: authResult.RefreshToken ?? "",
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

export async function signIn(
  settings: S3SyncSettings,
  username: string,
  password: string,
): Promise<
  | { kind: "success"; tokens: CognitoTokens }
  | {
      kind: "new-password-required";
      session: string;
      requiredAttributes: string[];
      username: string;
    }
> {
  const client = createCognitoIdpClient(settings.awsRegion);
  try {
    const result = await client.send(
      new InitiateAuthCommand({
        AuthFlow: AuthFlowType.USER_PASSWORD_AUTH,
        ClientId: settings.cognitoClientId,
        AuthParameters: {
          USERNAME: username,
          PASSWORD: password,
        },
      }),
    );

    if (
      result.ChallengeName === ChallengeNameType.NEW_PASSWORD_REQUIRED &&
      result.Session
    ) {
      const required: string[] = [];
      try {
        const params = result.ChallengeParameters?.requiredAttributes;
        if (params) {
          const parsed = JSON.parse(params);
          if (Array.isArray(parsed)) required.push(...parsed);
        }
      } catch {
        // ignore parse error; required will stay empty
      }
      return {
        kind: "new-password-required",
        session: result.Session,
        requiredAttributes: required,
        username,
      };
    }

    if (!result.AuthenticationResult) {
      throw new Error(
        `Unexpected challenge from Cognito: ${result.ChallengeName ?? "unknown"}`,
      );
    }

    return { kind: "success", tokens: tokensFromAuthResult(result.AuthenticationResult) };
  } finally {
    client.destroy();
  }
}

export async function completeNewPassword(
  settings: S3SyncSettings,
  session: string,
  username: string,
  newPassword: string,
): Promise<CognitoTokens> {
  const client = createCognitoIdpClient(settings.awsRegion);
  try {
    const result = await client.send(
      new RespondToAuthChallengeCommand({
        ClientId: settings.cognitoClientId,
        ChallengeName: ChallengeNameType.NEW_PASSWORD_REQUIRED,
        Session: session,
        ChallengeResponses: {
          USERNAME: username,
          NEW_PASSWORD: newPassword,
        },
      }),
    );
    if (!result.AuthenticationResult) {
      throw new Error("Cognito did not return tokens after new password challenge");
    }
    return tokensFromAuthResult(result.AuthenticationResult);
  } finally {
    client.destroy();
  }
}

export async function refreshTokens(
  settings: S3SyncSettings,
): Promise<CognitoTokens | null> {
  if (!settings.cognitoRefreshToken) return null;
  const client = createCognitoIdpClient(settings.awsRegion);
  try {
    const result = await client.send(
      new InitiateAuthCommand({
        AuthFlow: AuthFlowType.REFRESH_TOKEN_AUTH,
        ClientId: settings.cognitoClientId,
        AuthParameters: {
          REFRESH_TOKEN: settings.cognitoRefreshToken,
        }
      }),
    );
    if (!result.AuthenticationResult) return null;
    const tokens = tokensFromAuthResult(result.AuthenticationResult);
    if (!tokens.refreshToken) tokens.refreshToken = settings.cognitoRefreshToken;
    return tokens;
  } catch (e) {
    console.warn("[Loadstone] Token refresh failed", e);
    // Only a rejected refresh token means the user must sign in again. Network
    // errors (e.g. a phone that's offline) must not discard the session.
    if ((e as Error).name === "NotAuthorizedException") return null;
    throw e;
  } finally {
    client.destroy();
  }
}

export async function ensureValidTokens(
  plugin: S3SyncPlugin,
): Promise<boolean> {
  const s = plugin.settings;
  if (!s.cognitoRefreshToken) return false;

  const expiresSoon = s.tokenExpiresAt - Date.now() < TOKEN_REFRESH_BUFFER_MS;
  if (!expiresSoon && s.cognitoIdToken) return true;

  const fresh = await refreshTokens(s);
  if (!fresh) {
    s.cognitoIdToken = "";
    s.cognitoAccessToken = "";
    s.cognitoRefreshToken = "";
    s.tokenExpiresAt = 0;
    await plugin.saveSettings();
    return false;
  }
  s.cognitoIdToken = fresh.idToken;
  s.cognitoAccessToken = fresh.accessToken;
  s.cognitoRefreshToken = fresh.refreshToken;
  s.tokenExpiresAt = fresh.expiresAt;
  await plugin.saveSettings();
  return true;
}

export function getCredentialsProvider(
  settings: S3SyncSettings,
): AwsCredentialIdentityProvider {
  return fromCognitoIdentityPool({
    identityPoolId: settings.cognitoIdentityPoolId,
    clientConfig: {
      region: settings.awsRegion,
      requestHandler: new ObsidianHttpHandler(),
    },
    logins: {
      [loginsKey(settings)]: settings.cognitoIdToken,
    },
  });
}

export class SignInModal extends Modal {
  plugin: S3SyncPlugin;
  onDone: () => void;

  constructor(app: App, plugin: S3SyncPlugin, onDone: () => void) {
    super(app);
    this.plugin = plugin;
    this.onDone = onDone;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("s3sync-signin-modal");
    contentEl.createEl("h2", { text: "Sign in to AWS Cognito" });

    const s = this.plugin.settings;
    if (!s.cognitoUserPoolId || !s.cognitoClientId) {
      contentEl.createEl("p", {
        text: "Configure your Cognito User Pool ID and App Client ID first.",
        cls: "s3sync-error",
      });
      return;
    }

    let username = "";
    let password = "";
    let errorEl: HTMLElement;

    new Setting(contentEl).setName("Username").addText((t) => {
      t.onChange((v) => (username = v));
      t.inputEl.style.width = "100%";
    });

    new Setting(contentEl).setName("Password").addText((t) => {
      t.inputEl.type = "password";
      t.onChange((v) => (password = v));
      t.inputEl.style.width = "100%";
    });

    errorEl = contentEl.createDiv({ cls: "s3sync-error" });

    const buttons = contentEl.createDiv({ cls: "s3sync-buttons" });
    const cancel = buttons.createEl("button", { text: "Cancel" });
    cancel.onclick = () => this.close();

    const submit = buttons.createEl("button", { text: "Sign in" });
    submit.classList.add("mod-cta");
    submit.onclick = async () => {
      errorEl.setText("");
      if (!username || !password) {
        errorEl.setText("Username and password are required.");
        return;
      }
      submit.disabled = true;
      try {
        const result = await signIn(s, username, password);
        if (result.kind === "new-password-required") {
          this.close();
          new NewPasswordModal(
            this.app,
            this.plugin,
            result.username,
            result.session,
            this.onDone,
          ).open();
          return;
        }
        s.cognitoIdToken = result.tokens.idToken;
        s.cognitoAccessToken = result.tokens.accessToken;
        s.cognitoRefreshToken = result.tokens.refreshToken;
        s.tokenExpiresAt = result.tokens.expiresAt;
        await this.plugin.saveSettings();
        new Notice("Signed in.");
        this.close();
        this.onDone();
      } catch (e) {
        errorEl.setText(`Sign-in failed: ${(e as Error).message}`);
      } finally {
        submit.disabled = false;
      }
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

class NewPasswordModal extends Modal {
  plugin: S3SyncPlugin;
  username: string;
  session: string;
  onDone: () => void;

  constructor(
    app: App,
    plugin: S3SyncPlugin,
    username: string,
    session: string,
    onDone: () => void,
  ) {
    super(app);
    this.plugin = plugin;
    this.username = username;
    this.session = session;
    this.onDone = onDone;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("s3sync-signin-modal");
    contentEl.createEl("h2", { text: "Set a new password" });
    contentEl.createEl("p", {
      text: `Cognito requires you to set a new password for ${this.username}.`,
    });

    let newPassword = "";
    let errorEl: HTMLElement;

    new Setting(contentEl).setName("New password").addText((t) => {
      t.inputEl.type = "password";
      t.onChange((v) => (newPassword = v));
      t.inputEl.style.width = "100%";
    });

    errorEl = contentEl.createDiv({ cls: "s3sync-error" });

    const buttons = contentEl.createDiv({ cls: "s3sync-buttons" });
    const cancel = buttons.createEl("button", { text: "Cancel" });
    cancel.onclick = () => this.close();

    const submit = buttons.createEl("button", { text: "Set password" });
    submit.classList.add("mod-cta");
    submit.onclick = async () => {
      errorEl.setText("");
      if (!newPassword) {
        errorEl.setText("Please enter a new password.");
        return;
      }
      submit.disabled = true;
      try {
        const tokens = await completeNewPassword(
          this.plugin.settings,
          this.session,
          this.username,
          newPassword,
        );
        const s = this.plugin.settings;
        s.cognitoIdToken = tokens.idToken;
        s.cognitoAccessToken = tokens.accessToken;
        s.cognitoRefreshToken = tokens.refreshToken;
        s.tokenExpiresAt = tokens.expiresAt;
        await this.plugin.saveSettings();
        new Notice("Password updated and signed in.");
        this.close();
        this.onDone();
      } catch (e) {
        errorEl.setText(`Failed: ${(e as Error).message}`);
      } finally {
        submit.disabled = false;
      }
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
