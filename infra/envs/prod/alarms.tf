# Every alarm emails the address confirmed in bootstrap: once when it fires, once when it recovers.
data "aws_sns_topic" "alerts" {
  name = "smartdine-alerts"
}

data "aws_sns_topic" "alerts_us_east_1" {
  provider = aws.us_east_1
  name     = "smartdine-alerts"
}

locals {
  alert_actions = [data.aws_sns_topic.alerts.arn]
  web_services = {
    api      = module.api
    frontend = module.frontend
  }
}

# No healthy tasks behind the load balancer: that part of the site is down
resource "aws_cloudwatch_metric_alarm" "service_down" {
  for_each            = local.web_services
  alarm_name          = "smartdine-${each.key}-down"
  alarm_description   = "No healthy ${each.key} tasks behind the load balancer for 2 minutes."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HealthyHostCount"
  dimensions          = { LoadBalancer = module.alb.arn_suffix, TargetGroup = each.value.target_group_arn_suffix }
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = 2
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching" # no data at all is just as bad
  alarm_actions       = local.alert_actions
  ok_actions          = local.alert_actions
}

# The app itself answering with errors (500s from Express)
resource "aws_cloudwatch_metric_alarm" "app_errors" {
  alarm_name          = "smartdine-app-5xx"
  alarm_description   = "More than 20 server errors from the app in 5 minutes."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HTTPCode_Target_5XX_Count"
  dimensions          = { LoadBalancer = module.alb.arn_suffix }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 20
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alert_actions
  ok_actions          = local.alert_actions
}

# The load balancer answering 502/503/504 itself: tasks crashing, restarting, or none healthy
resource "aws_cloudwatch_metric_alarm" "alb_errors" {
  alarm_name          = "smartdine-alb-5xx"
  alarm_description   = "More than 20 502/503/504 responses from the load balancer in 5 minutes."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HTTPCode_ELB_5XX_Count"
  dimensions          = { LoadBalancer = module.alb.arn_suffix }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 20
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alert_actions
  ok_actions          = local.alert_actions
}

resource "aws_cloudwatch_metric_alarm" "api_slow" {
  alarm_name          = "smartdine-api-slow"
  alarm_description   = "95% of API requests took longer than 1 second, in 3 of the last 5 minutes."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "TargetResponseTime"
  dimensions          = { LoadBalancer = module.alb.arn_suffix, TargetGroup = module.api.target_group_arn_suffix }
  extended_statistic  = "p95"
  period              = 60
  evaluation_periods  = 5
  datapoints_to_alarm = 3
  threshold           = 1
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alert_actions
  ok_actions          = local.alert_actions
}

# CPU still high after autoscaling has done what it can: time to raise max or find the hot code
resource "aws_cloudwatch_metric_alarm" "cpu_high" {
  for_each            = local.web_services
  alarm_name          = "smartdine-${each.key}-cpu-high"
  alarm_description   = "${each.key} CPU above 85% for 10 minutes."
  namespace           = "AWS/ECS"
  metric_name         = "CPUUtilization"
  dimensions          = { ClusterName = each.value.cluster_name, ServiceName = each.value.service_name }
  statistic           = "Average"
  period              = 60
  evaluation_periods  = 10
  threshold           = 85
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alert_actions
  ok_actions          = local.alert_actions
}

# Checks the real site from outside AWS's network, through CloudFront, from three continents
resource "aws_route53_health_check" "site" {
  fqdn              = var.domain
  port              = 443
  type              = "HTTPS"
  resource_path     = "/api/status"
  request_interval  = 30
  failure_threshold = 3
  regions           = ["us-east-1", "eu-west-1", "ap-southeast-1"]

  tags = {
    Name = "smartdine-site"
  }
}

resource "aws_cloudwatch_metric_alarm" "site_down" {
  provider            = aws.us_east_1 # Route 53 health check metrics only exist here
  alarm_name          = "smartdine-site-down"
  alarm_description   = "https://${var.domain}/api/status failed from outside AWS for 2 minutes."
  namespace           = "AWS/Route53"
  metric_name         = "HealthCheckStatus"
  dimensions          = { HealthCheckId = aws_route53_health_check.site.id }
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = 2
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [data.aws_sns_topic.alerts_us_east_1.arn]
  ok_actions          = [data.aws_sns_topic.alerts_us_east_1.arn]
}