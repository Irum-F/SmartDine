# Pull requests only ever run "terraform plan", so they get a read-only role
# that only this repository's pull requests can use.
data "aws_iam_openid_connect_provider" "github_for_plan" {
  url = "https://token.actions.githubusercontent.com"
}

data "aws_caller_identity" "plan_role_account" {}
data "aws_region" "plan_role_region" {}

data "aws_iam_policy_document" "gha_plan_trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [data.aws_iam_openid_connect_provider.github_for_plan.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      # GitHub includes the owner's and repo's permanent IDs, so a re-created repo with the same name can't use this role
      values = ["repo:Irum-F@297141229/SmartDine@1440567584:pull_request"]
    }
  }
}

resource "aws_iam_role" "gha_plan" {
  name                 = "smartdine-gha-plan"
  assume_role_policy   = data.aws_iam_policy_document.gha_plan_trust.json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "gha_plan_readonly" {
  role       = aws_iam_role.gha_plan.name
  policy_arn = "arn:aws:iam::aws:policy/ReadOnlyAccess"
}

# A plan refreshes the Redis URL secret's value, which ReadOnlyAccess doesn't include.
# Limited to SmartDine's own secrets.
data "aws_iam_policy_document" "gha_plan_secrets" {
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = ["arn:aws:secretsmanager:${data.aws_region.plan_role_region.name}:${data.aws_caller_identity.plan_role_account.account_id}:secret:smartdine/*"]
  }
}

resource "aws_iam_role_policy" "gha_plan_secrets" {
  name   = "read-smartdine-secrets"
  role   = aws_iam_role.gha_plan.id
  policy = data.aws_iam_policy_document.gha_plan_secrets.json
}

output "gha_plan_role_arn" {
  value = aws_iam_role.gha_plan.arn
}