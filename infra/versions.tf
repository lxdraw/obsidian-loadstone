terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # State is local by default (an infra/terraform.tfstate file). To use remote
  # state, add a `backend "s3" {}` block here pointing at your own state bucket
  # and run `terraform init` to migrate. See the repo README.
}
