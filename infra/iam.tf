data "aws_iam_policy_document" "cognito_authenticated_trust" {
  statement {
    effect = "Allow"

    principals {
      type        = "Federated"
      identifiers = ["cognito-identity.amazonaws.com"]
    }

    actions = ["sts:AssumeRoleWithWebIdentity"]

    condition {
      test     = "StringEquals"
      variable = "cognito-identity.amazonaws.com:aud"
      values   = [aws_cognito_identity_pool.obsidian_sync.id]
    }

    condition {
      test     = "ForAnyValue:StringLike"
      variable = "cognito-identity.amazonaws.com:amr"
      values   = ["authenticated"]
    }
  }
}

resource "aws_iam_role" "cognito_authenticated" {
  name               = "obsidian-sync-cognito-authenticated"
  assume_role_policy = data.aws_iam_policy_document.cognito_authenticated_trust.json
}

data "aws_iam_policy_document" "cognito_authenticated_s3" {
  statement {
    sid    = "ObsidianS3SyncAccess"
    effect = "Allow"

    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:ListBucket",
    ]

    resources = [
      aws_s3_bucket.obsidian_sync.arn,
      "${aws_s3_bucket.obsidian_sync.arn}/*",
    ]
  }
}

resource "aws_iam_role_policy" "cognito_authenticated_s3" {
  name   = "obsidian-sync-s3-access"
  role   = aws_iam_role.cognito_authenticated.id
  policy = data.aws_iam_policy_document.cognito_authenticated_s3.json
}
