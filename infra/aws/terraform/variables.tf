variable "region" {
  description = "AWS region for every resource."
  type        = string
  default     = "us-east-2"
}

variable "allowed_account_ids" {
  description = "AWS accounts Terraform may change. Set it so a sign-in to another account fails instead of creating a second stack there."
  type        = list(string)
  default     = []
}

variable "project" {
  description = "Name prefix for resources."
  type        = string
  default     = "supplychain-ai"
}

variable "image_tag" {
  description = "Tag of the images in ECR that the services run."
  type        = string
  default     = "latest"
}

variable "services_enabled" {
  description = "Run one task per service. Leave false until the database is migrated."
  type        = bool
  default     = false
}

variable "db_instance_class" {
  description = "RDS instance size. AWS Free plan accounts only allow micro sizes; use db.t4g.medium or larger on a paid plan."
  type        = string
  default     = "db.t4g.micro"
}

variable "alert_email" {
  description = "Email for AWS budget alerts. Leave empty to skip the budget."
  type        = string
  default     = ""
}

variable "grafana_admin_password" {
  description = "Fixed Grafana admin password. Leave empty to generate a random one. Grafana is public at /grafana/, so a weak value lets anyone sign in."
  type        = string
  default     = ""
  sensitive   = true
}

variable "demo_user_password" {
  description = "Fixed password for the four demo users (at least 8 characters with a digit). Leave empty to generate a random one. The dashboard is public, so a weak value lets anyone sign in."
  type        = string
  default     = ""
  sensitive   = true
}

variable "monthly_budget_usd" {
  description = "Monthly cost that triggers budget alerts (at 50, 80 and 100 percent)."
  type        = number
  default     = 50
}
