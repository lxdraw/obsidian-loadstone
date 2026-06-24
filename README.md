# Loadstone — Obsidian S3 Sync

Sync your Obsidian vaults between devices (laptop, Android phone, etc.) through an S3 bucket. Authentication uses **short-lived AWS credentials** issued by AWS Cognito — no access keys are ever stored.

The plugin is **per-vault**: install it in each vault and point each one at a unique S3 prefix inside a shared bucket. The same Cognito credentials are reused across all vaults.

## How it works

- **Auth**: Sign in with a Cognito User Pool username + password. The plugin exchanges the resulting JWT for temporary STS credentials via a Cognito Identity Pool. Credentials auto-refresh.
- **Sync**: A three-way merge between the last-synced state, the current local state, and the current remote state. New files, modifications, and deletions all sync correctly.
- **Conflicts**: When the same file changed on both ends, the local copy is renamed to `<name>.conflict-<timestamp>.<ext>` and the remote version is pulled. Nothing is lost.
- **Triggers**: Manual (ribbon icon / command), on-change (debounced), or periodic. Configurable per vault.
- **CORS-friendly**: All HTTP traffic goes through Obsidian's `requestUrl`, so it works identically on desktop and Android.

## AWS setup

You need an AWS account. The setup is done **once** and then reused by every vault.

### 1. Create an S3 bucket

In the S3 console, create a bucket (e.g. `my-obsidian-vaults`):
- Region: pick one close to you (e.g. `us-east-1`)
- Block all public access: **on** (default)
- Server-side encryption: SSE-S3 (AES-256)
- Versioning: optional

Add this **CORS configuration** under the bucket's "Permissions" tab:

```json
[
  {
    "AllowedHeaders": ["*"],
    "AllowedMethods": ["GET", "PUT", "DELETE", "HEAD"],
    "AllowedOrigins": [
      "app://obsidian.md",
      "capacitor://localhost",
      "http://localhost"
    ],
    "ExposeHeaders": ["Content-Length", "Content-Type", "ETag"]
  }
]
```

### 2. Create a Cognito User Pool

In the Cognito console -> "User pools" -> "Create user pool":
- Sign-in options: **User name** (or email — your choice)
- Password policy: at least 15 characters
- MFA: optional (recommended for personal use: SMS or TOTP)
- User account recovery: as you prefer
- Self-service sign-up: **disabled** (you create users manually)
- App client:
  - Type: **Public client** (no client secret)
  - Name: e.g. `obsidian-s3-sync`
  - Auth flows: enable **ALLOW_USER_PASSWORD_AUTH** and **ALLOW_REFRESH_TOKEN_AUTH**

After creation, note:
- **User Pool ID** (e.g. `us-east-1_AbCdEfGhI`)
- **App Client ID** (the long alphanumeric string)

Then create a user:
- User pool -> Users -> Create user
- Username + temporary password (you'll be asked to set a permanent one on first sign-in)

### 3. Create a Cognito Identity Pool

In the Cognito console -> "Identity pools" -> "Create identity pool":
- User access: **Authenticated access**
- Authenticated identity sources: **Amazon Cognito user pool**
- Configure roles: create a **new IAM role** for authenticated identities (give it any name, e.g. `Cognito_ObsidianSyncAuth_Role`)
- Connect identity provider: select the User Pool you created in step 2 and the App Client from step 2

After creation, note:
- **Identity Pool ID** (e.g. `us-east-1:xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`)

### 4. Attach an S3 policy to the authenticated role

In the IAM console, find the role created above and attach this inline policy (replace `YOUR-BUCKET-NAME`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ObsidianS3SyncAccess",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject",
        "s3:ListBucket"
      ],
      "Resource": [
        "arn:aws:s3:::YOUR-BUCKET-NAME",
        "arn:aws:s3:::YOUR-BUCKET-NAME/*"
      ]
    }
  ]
}
```

(For tighter scoping, you can restrict `s3:ListBucket` with a `Condition` on `s3:prefix` to only the `vaults/` prefix.)

You're done with AWS. Total time: ~10-15 minutes.

### Infrastructure as code (optional)

If you'd rather not click through the console, the `infra/` directory provisions
everything above (S3 bucket + CORS + encryption, Cognito User Pool, App Client,
Identity Pool, and the authenticated IAM role) with Terraform. See
[`infra/README.md`](infra/README.md). In short:

```bash
cd infra
terraform init
terraform apply -var bucket_name=my-obsidian-vaults   # globally-unique name
terraform output                                       # IDs for plugin settings
```

By default this uses **local state** (a `terraform.tfstate` file in `infra/`),
which is fine for a single operator. To use **remote state** instead, add a
backend block to `infra/versions.tf` pointing at your own state bucket, e.g.:

```hcl
terraform {
  backend "s3" {
    bucket = "your-tf-state-bucket"
    key    = "obsidian-loadstone/terraform.tfstate"
    region = "us-east-1"
  }
}
```

then re-run `terraform init` to migrate. You still create the first Cognito user
manually (the pool is admin-create-only) — see `infra/README.md`.

## Plugin install

The plugin is not in the community store yet. To install manually:

1. Build the plugin (see "Build" below) or download `manifest.json`, `main.js`, and `styles.css` from a release.
2. In your vault, create the folder `<vault>/.obsidian/plugins/obsidian-loadstone/`.
3. Copy the three files into it.
4. Open Obsidian -> Settings -> Community plugins -> turn on **Restricted mode: off** (if it isn't already), then enable **Loadstone**.

Repeat for every vault you want to sync.

## Plugin configuration

Open Settings -> Loadstone. Fill in:

**AWS configuration**
- AWS region (e.g. `us-east-1`)
- S3 bucket name (the bucket from step 1)
- S3 prefix for this vault — defaults to `vaults/<auto-generated-id>/`. Each vault must use a unique prefix. If you sync the same vault on a second device, configure the **same prefix** there.

**Cognito authentication**
- User Pool ID (step 2)
- App Client ID (step 2)
- Identity Pool ID (step 3)

Click **Sign in**. Enter your Cognito username and password. If your user is in `FORCE_CHANGE_PASSWORD` state (typical for newly created users), you'll be asked to set a permanent password.

**Sync behavior**
- Trigger: Manual / On change (debounced) / Periodic
- Conflict resolution: Keep both / Local wins / Remote wins
- Exclude patterns: glob patterns, one per line. The defaults skip `.obsidian/workspace*`, `.trash/**`, `.DS_Store`.
- Max file size: files larger than this are skipped (default 50 MB).

Click the **Run sync** button (or the ribbon icon, or run "Sync now" from the command palette).

## Multi-vault setup

For each additional vault:
1. Install the plugin in that vault.
2. Configure the **same** AWS region, bucket, and Cognito IDs.
3. Set a **unique** S3 prefix (e.g. `vaults/personal/`, `vaults/work/`).
4. Sign in once. The token is per-vault but the same credentials work everywhere.

To sync a vault that already exists in S3 onto a new device:
1. Create a new (empty) vault in Obsidian on the device.
2. Install and configure the plugin with the existing prefix for that vault.
3. Sign in and run sync — files will be pulled down.

## Troubleshooting

**"Configure bucket and prefix in settings first"** — Required fields are empty.

**Sign-in succeeds but sync fails with `Access Denied`** — Check that the IAM policy on the authenticated role grants `s3:GetObject`/`PutObject`/`DeleteObject` on `arn:aws:s3:::YOUR-BUCKET/*` and `s3:ListBucket` on `arn:aws:s3:::YOUR-BUCKET`.

**`NotAuthorizedException: Refresh Token has expired`** — The refresh token TTL elapsed (default 30 days). Sign in again from the settings tab.

**Conflicts after every sync on the same file** — Likely caused by editing the same file on two devices without syncing in between. The "Keep both" strategy renames the local version; reconcile manually.

**Large file warnings** — Files over the configured limit are skipped. Increase `Max file size` if needed; consider that mobile may struggle with very large attachments.

**Force a clean re-sync** — In the settings tab, click **Reset sync state**. The next sync will re-evaluate every file against the remote without losing data (it's a three-way merge against an empty baseline).

## Build

```bash
npm install
npm run build
```

This produces `main.js` next to `manifest.json` and `styles.css`. Copy all three into `<vault>/.obsidian/plugins/obsidian-loadstone/`.

For development:

```bash
npm run dev
```

This rebuilds on file changes. Reload Obsidian (Cmd/Ctrl-R) after each change.

## Security notes

- No long-lived AWS access keys are stored anywhere.
- The Cognito refresh token (typically 30-day TTL) **is** stored in the vault's plugin settings (`data.json`). Treat that file like any other credential.
- All S3 access is gated by the IAM role on the Identity Pool — even if someone gets the refresh token, they can only access the configured bucket.
- Credentials in flight are HTTPS to AWS endpoints. Obsidian's `requestUrl` enforces TLS verification.

## License

Licensed under the [Apache License 2.0](LICENSE).
