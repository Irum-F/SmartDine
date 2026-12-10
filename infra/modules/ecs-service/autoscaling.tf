variable "autoscaling" {
  description = "Scale between min and max tasks to keep average CPU near cpu_target. Null keeps a fixed task count."
  type = object({
    min        = number
    max        = number
    cpu_target = number
  })
  default = null
}

locals {
  cluster_name = element(split("/", aws_ecs_service.this.cluster), 1) # the cluster ARN ends in cluster/<name>
}

resource "aws_appautoscaling_target" "this" {
  count              = var.autoscaling == null ? 0 : 1
  service_namespace  = "ecs"
  scalable_dimension = "ecs:service:DesiredCount"
  resource_id        = "service/${local.cluster_name}/${aws_ecs_service.this.name}"
  min_capacity       = var.autoscaling.min
  max_capacity       = var.autoscaling.max
}

# CPU only. Scaling the API on request count would add tasks, and database connections, exactly when the
# database is the bottleneck.
resource "aws_appautoscaling_policy" "cpu" {
  count              = var.autoscaling == null ? 0 : 1
  name               = "${var.name}-cpu"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.this[0].service_namespace
  resource_id        = aws_appautoscaling_target.this[0].resource_id
  scalable_dimension = aws_appautoscaling_target.this[0].scalable_dimension

  target_tracking_scaling_policy_configuration {
    target_value       = var.autoscaling.cpu_target
    scale_out_cooldown = 60  # add tasks quickly
    scale_in_cooldown  = 300 # remove them slowly, so a dinner rush doesn't flap

    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}

output "cluster_name" {
  value = local.cluster_name
}

output "target_group_arn_suffix" {
  value = aws_lb_target_group.this.arn_suffix
}