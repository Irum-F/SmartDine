terraform {
  required_version = ">= 1.10" # use_lockfile in the S3 backend needs 1.10 or newer

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 5.80"
    }
  }
}