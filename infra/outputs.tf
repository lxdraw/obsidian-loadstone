output "bucket_name" {
  description = "S3 bucket name — use this as the 'S3 bucket name' in plugin settings."
  value       = aws_s3_bucket.obsidian_sync.id
}

output "bucket_arn" {
  description = "S3 bucket ARN."
  value       = aws_s3_bucket.obsidian_sync.arn
}

output "user_pool_id" {
  description = "Cognito User Pool ID — use this as 'User Pool ID' in plugin settings."
  value       = aws_cognito_user_pool.obsidian_sync.id
}

output "user_pool_client_id" {
  description = "Cognito App Client ID — use this as 'App Client ID' in plugin settings."
  value       = aws_cognito_user_pool_client.obsidian_sync.id
}

output "identity_pool_id" {
  description = "Cognito Identity Pool ID — use this as 'Identity Pool ID' in plugin settings."
  value       = aws_cognito_identity_pool.obsidian_sync.id
}
