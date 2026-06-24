resource "aws_cognito_user_pool" "obsidian_sync" {
  name = "obsidian-sync"

  password_policy {
    minimum_length    = 15
    require_uppercase = false
    require_lowercase = false
    require_numbers   = false
    require_symbols   = false
  }

  mfa_configuration = "OPTIONAL"

  software_token_mfa_configuration {
    enabled = true
  }

  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "admin_only"
      priority = 1
    }
  }
}

resource "aws_cognito_user_pool_client" "obsidian_sync" {
  name         = "obsidian-s3-sync"
  user_pool_id = aws_cognito_user_pool.obsidian_sync.id

  generate_secret = false

  explicit_auth_flows = [
    "ALLOW_USER_PASSWORD_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
  ]

  prevent_user_existence_errors = "ENABLED"
}

resource "aws_cognito_identity_pool" "obsidian_sync" {
  identity_pool_name               = "obsidian_sync"
  allow_unauthenticated_identities = false

  cognito_identity_providers {
    client_id               = aws_cognito_user_pool_client.obsidian_sync.id
    provider_name           = "cognito-idp.us-east-2.amazonaws.com/${aws_cognito_user_pool.obsidian_sync.id}"
    server_side_token_check = false
  }
}

resource "aws_cognito_identity_pool_roles_attachment" "obsidian_sync" {
  identity_pool_id = aws_cognito_identity_pool.obsidian_sync.id

  roles = {
    "authenticated" = aws_iam_role.cognito_authenticated.arn
  }
}
