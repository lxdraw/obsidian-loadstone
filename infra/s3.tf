provider "aws" {
  region = var.aws_region
}

resource "aws_s3_bucket" "obsidian_sync" {
  bucket = var.bucket_name
}

resource "aws_s3_bucket_public_access_block" "obsidian_sync" {
  bucket = aws_s3_bucket.obsidian_sync.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "obsidian_sync" {
  bucket = aws_s3_bucket.obsidian_sync.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "obsidian_sync" {
  bucket = aws_s3_bucket.obsidian_sync.id

  versioning_configuration {
    status = "Disabled"
  }
}

resource "aws_s3_bucket_cors_configuration" "obsidian_sync" {
  bucket = aws_s3_bucket.obsidian_sync.id

  cors_rule {
    allowed_headers = ["*"]
    allowed_methods = ["GET", "PUT", "DELETE", "HEAD"]
    allowed_origins = [
      "app://obsidian.md",
      "capacitor://localhost",
      "http://localhost",
    ]
    expose_headers = ["Content-Length", "Content-Type", "ETag"]
  }
}
