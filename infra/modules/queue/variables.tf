variable "name" {
  type = string
}

variable "max_receive_count" {
  type    = number
  default = 5
}

variable "alarm_actions" {
  description = "SNS topic ARNs to notify when messages land in the dead-letter queue"
  type        = list(string)
  default     = []
}