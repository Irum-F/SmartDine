# SmartDine production environment

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.0" }
  }
}

provider "aws" {
  region = var.region
}

# Looks up the AWS account these credentials belong to. Read-only: creates nothing.
data "aws_caller_identity" "current" {}

variable "github_owner_id" {
  type        = string
  description = "Numeric GitHub account ID"
  default     = "297141229"
}

variable "github_repo_id" {
  type        = string
  description = "Numeric GitHub repository ID"
  default     = "1440567584"
}

locals {
  gh_owner = split("/", var.github_repo)[0]
  gh_repo  = split("/", var.github_repo)[1]
}

variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "project" {
  type    = string
  default = "smartdine"
}

variable "github_repo" {
  type        = string
  description = "GitHub repo in owner/name form"
  default     = "Irum-F/SmartDine"
}

data "aws_caller_identity" "me" {}

# Remote state bucket
resource "aws_s3_bucket" "state" {
  bucket = "${var.project}-tfstate-${data.aws_caller_identity.me.account_id}"
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_versioning" "state" {
  bucket = aws_s3_bucket.state.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}

resource "aws_s3_bucket_public_access_block" "state" {
  bucket                  = aws_s3_bucket.state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# ECR repositories (kept across destroys so images survive)
resource "aws_ecr_repository" "app" {
  for_each             = toset(["frontend", "api", "notifier"])
  name                 = "${var.project}-${each.key}"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration { scan_on_push = true }
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_ecr_lifecycle_policy" "app" {
  for_each   = aws_ecr_repository.app
  repository = each.value.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 10 images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 10 }
      action       = { type = "expire" }
    }]
  })
}

# GitHub Actions login to AWS via OIDC (no stored AWS keys)
resource "aws_iam_openid_connect_provider" "github" {
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"]
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_iam_role" "github_actions" {
  name = "${var.project}-github-actions"
  lifecycle {
    prevent_destroy = true
  }
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = aws_iam_openid_connect_provider.github.arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          # Only App Build on main, and Terraform jobs in the approved production environment.
          # No wildcards: other branches and pull requests get the read-only plan role instead.
          "token.actions.githubusercontent.com:sub" = [
            "repo:${local.gh_owner}@${var.github_owner_id}/${local.gh_repo}@${var.github_repo_id}:ref:refs/heads/main",
            "repo:${local.gh_owner}@${var.github_owner_id}/${local.gh_repo}@${var.github_repo_id}:environment:production",
            "repo:${var.github_repo}:ref:refs/heads/main",
            "repo:${var.github_repo}:environment:production",
          ]
        }
      }
    }]
  })
}

# Broad access so Terraform can create everything
resource "aws_iam_role_policy_attachment" "github_admin" {
  role       = aws_iam_role.github_actions.name
  policy_arn = "arn:aws:iam::aws:policy/AdministratorAccess"
}

output "state_bucket" { value = aws_s3_bucket.state.bucket }
output "github_role_arn" { value = aws_iam_role.github_actions.arn }
output "ecr_repositories" { value = { for k, r in aws_ecr_repository.app : k => r.repository_url } }

# The secret's container only; its value is set by hand, never in Terraform
resource "aws_secretsmanager_secret" "mongodb_uri" {
  name        = "${var.project}/mongodb-uri"
  description = "MongoDB Atlas connection string for the SmartDine API"
  lifecycle {
    prevent_destroy = true
  }
}

# The image version each service should run. The App Build pipeline updates it.
resource "aws_ssm_parameter" "image_tag" {
  for_each = toset(["frontend", "api", "notifier"])
  name     = "/${var.project}/${each.key}/image-tag"
  type     = "String"
  value    = "none"

  lifecycle {
    ignore_changes  = [value] # the pipeline owns the value after creation
    prevent_destroy = true
  }
}

output "mongodb_secret_arn" { value = aws_secretsmanager_secret.mongodb_uri.arn }

resource "aws_secretsmanager_secret" "jwt" {
  name        = "${var.project}/jwt-secret"
  description = "Signing key for SmartDine staff login tokens"
}

# Menu photos. Lives here, not in prod, so photos survive the destroy pipeline (like the database does).
resource "aws_s3_bucket" "media" {
  bucket = "smartdine-media-${data.aws_caller_identity.current.account_id}"
}

resource "aws_s3_bucket_public_access_block" "media" {
  bucket                  = aws_s3_bucket.media.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "media" {
  bucket = aws_s3_bucket.media.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "media" {
  bucket = aws_s3_bucket.media.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256" # CloudFront can read this without extra KMS permissions
    }
  }
}

# Versioning gives a 30-day undo for a deleted or replaced photo
resource "aws_s3_bucket_versioning" "media" {
  bucket = aws_s3_bucket.media.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "media" {
  bucket = aws_s3_bucket.media.id

  rule {
    id     = "abandoned-uploads"
    status = "Enabled"
    filter {
      prefix = "uploads/"
    }
    expiration {
      days = 1
    }
    noncurrent_version_expiration {
      noncurrent_days = 1
    }
  }

  rule {
    id     = "old-photo-versions"
    status = "Enabled"
    filter {
      prefix = "media/"
    }
    noncurrent_version_expiration {
      noncurrent_days = 30
    }
  }

  rule {
    id     = "unfinished-multipart"
    status = "Enabled"
    filter {}
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

# Browsers upload photos straight to S3, so S3 must accept requests from the app's site
resource "aws_s3_bucket_cors_configuration" "media" {
  bucket = aws_s3_bucket.media.id
  cors_rule {
    allowed_methods = ["POST"]
    allowed_origins = var.media_upload_origins
    allowed_headers = ["*"]
    max_age_seconds = 3000
  }
}

# The hosted zone already exists; it's only read here, never managed
data "aws_route53_zone" "lab" {
  name = "lab.irum.dev"
}

# Lets SES send email as …@smartdine.lab.irum.dev. Lives in bootstrap so the
# verification survives the destroy pipeline.
resource "aws_sesv2_email_identity" "reports" {
  email_identity = "smartdine.lab.irum.dev"
}

# DKIM: mail providers check these signatures before trusting the email (fix 6).
# Easy DKIM always issues exactly 3 tokens, so count works where for_each can't (fix 7).
resource "aws_route53_record" "ses_dkim" {
  count   = 3
  zone_id = data.aws_route53_zone.lab.zone_id
  name    = "${aws_sesv2_email_identity.reports.dkim_signing_attributes[0].tokens[count.index]}._domainkey.smartdine.lab.irum.dev"
  type    = "CNAME"
  ttl     = 600
  records = ["${aws_sesv2_email_identity.reports.dkim_signing_attributes[0].tokens[count.index]}.dkim.amazonses.com"]
}

# DMARC in monitor-only mode: improves deliverability without rejecting anything
resource "aws_route53_record" "dmarc" {
  zone_id = data.aws_route53_zone.lab.zone_id
  name    = "_dmarc.smartdine.lab.irum.dev"
  type    = "TXT"
  ttl     = 600
  records = ["v=DMARC1; p=none;"]
}