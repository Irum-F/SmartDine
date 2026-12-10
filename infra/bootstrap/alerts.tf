variable "alert_email" {
  type        = string
  description = "Where SmartDine alarms are emailed. Kept out of the repo: pass it with TF_VAR_alert_email."
  # No default on purpose: forgetting it stops the apply instead of silently removing the subscription
}

# Remove this block if bootstrap already has a us-east-1 provider alias, and use that alias below
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
}

# Not KMS-encrypted on purpose: CloudWatch alarms can't publish to a topic that uses the AWS-managed SNS key
resource "aws_sns_topic" "alerts" {
  name = "smartdine-alerts"
}

resource "aws_sns_topic_subscription" "alerts_email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# Route 53 health check metrics exist only in us-east-1, and an alarm can only notify a topic in its own region
resource "aws_sns_topic" "alerts_us_east_1" {
  provider = aws.us_east_1
  name     = "smartdine-alerts"
}

resource "aws_sns_topic_subscription" "alerts_us_east_1_email" {
  provider  = aws.us_east_1
  topic_arn = aws_sns_topic.alerts_us_east_1.arn
  protocol  = "email"
  endpoint  = var.alert_email
}