variable "bucket_name" {
  description = "Globally-unique S3 bucket name to store synced vaults. Use this as the 'S3 bucket name' in the plugin settings."
  type        = string
}

variable "aws_region" {
  description = "AWS region to create the bucket and Cognito resources in. Use this as the 'AWS region' in the plugin settings."
  type        = string
  default     = "us-east-1"
}
