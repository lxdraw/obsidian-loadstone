# Loadstone infrastructure (Terraform)

This provisions everything the plugin needs on AWS:

- an S3 bucket with public access blocked, SSE-S3 encryption, and the CORS rule
  Obsidian requires (`s3.tf`);
- a Cognito User Pool + public App Client (`USER_PASSWORD_AUTH` /
  `REFRESH_TOKEN_AUTH`, admin-create-only users) and an Identity Pool
  (`cognito.tf`);
- an authenticated IAM role scoped to that bucket (`iam.tf`).

It is the automated alternative to the click-through console steps in the
[root README](../README.md#aws-setup). You run it once and reuse it for every
vault.

## Prerequisites

- [Terraform](https://developer.hashicorp.com/terraform/install) >= 1.10
- AWS credentials in your environment (`aws configure`, `AWS_PROFILE`, etc.)
  with permission to create S3, Cognito, and IAM resources.

## Apply

```bash
cp terraform.tfvars.example terraform.tfvars   # then edit bucket_name / aws_region
terraform init
terraform apply
```

`bucket_name` must be globally unique across all of AWS. `aws_region` defaults
to `us-east-1`.

## Outputs → plugin settings

After apply, run `terraform output` and copy the values into Settings → Loadstone:

| Output                 | Plugin setting    |
| ---------------------- | ----------------- |
| `bucket_name`          | S3 bucket name    |
| `user_pool_id`         | User Pool ID      |
| `user_pool_client_id`  | App Client ID     |
| `identity_pool_id`     | Identity Pool ID  |

The AWS region you applied with goes in the **AWS region** field.

## Create the first user

The User Pool is admin-create-only (no self sign-up), so create your user with
the AWS CLI (or the Cognito console):

```bash
aws cognito-idp admin-create-user \
  --user-pool-id "$(terraform output -raw user_pool_id)" \
  --username you \
  --temporary-password 'Temp-Passw0rd-changeme'
```

On first sign-in the plugin will prompt you to set a permanent password.

## State

State is **local** by default (`terraform.tfstate` in this directory — it is
gitignored). For remote state, add a backend block to `versions.tf` pointing at
your own state bucket and re-run `terraform init`:

```hcl
terraform {
  backend "s3" {
    bucket = "your-tf-state-bucket"
    key    = "obsidian-loadstone/terraform.tfstate"
    region = "us-east-1"
  }
}
```
