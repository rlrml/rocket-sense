locals {
  app_name = "rocket-sense"

  app_labels = {
    "app.kubernetes.io/name"      = local.app_name
    "app.kubernetes.io/component" = "server"
  }

  worker_labels = {
    "app.kubernetes.io/name"      = local.app_name
    "app.kubernetes.io/component" = "worker"
  }

  postgres_labels = {
    "app.kubernetes.io/name"      = local.app_name
    "app.kubernetes.io/component" = "postgres"
  }

  watchdog_labels = {
    "app.kubernetes.io/name"      = local.app_name
    "app.kubernetes.io/component" = "disk-usage-watchdog"
  }
}

resource "kubernetes_namespace_v1" "rocket_sense" {
  metadata {
    name = var.namespace
  }
}

resource "kubernetes_persistent_volume_claim_v1" "postgres" {
  wait_until_bound = false

  metadata {
    name      = "rocket-sense-postgres"
    namespace = kubernetes_namespace_v1.rocket_sense.metadata[0].name
  }

  spec {
    access_modes       = ["ReadWriteOnce"]
    storage_class_name = var.storage_class_name

    resources {
      requests = {
        storage = var.postgres_storage_size
      }
    }
  }
}

resource "kubernetes_persistent_volume_claim_v1" "replay_storage" {
  wait_until_bound = false

  metadata {
    name      = "rocket-sense-storage"
    namespace = kubernetes_namespace_v1.rocket_sense.metadata[0].name
  }

  spec {
    access_modes       = ["ReadWriteOnce"]
    storage_class_name = var.storage_class_name

    resources {
      requests = {
        storage = var.replay_storage_size
      }
    }
  }
}

# The local-path provisioner enforces no quota on these PVCs (a 10Gi claim
# held 231G when the node filled on 2026-06-11), so the watchdog CronJob below
# is the line of defense before kubelet DiskPressure evictions.
resource "kubernetes_config_map_v1" "disk_usage_watchdog" {
  metadata {
    name      = "rocket-sense-disk-usage-watchdog"
    namespace = kubernetes_namespace_v1.rocket_sense.metadata[0].name
    labels    = local.watchdog_labels
  }

  data = {
    "disk-usage-watchdog.sh" = file("${path.module}/files/disk-usage-watchdog.sh")
  }
}

resource "kubernetes_cron_job_v1" "disk_usage_watchdog" {
  metadata {
    name      = "rocket-sense-disk-usage-watchdog"
    namespace = kubernetes_namespace_v1.rocket_sense.metadata[0].name
    labels    = local.watchdog_labels
  }

  spec {
    schedule                      = var.disk_usage_watchdog_schedule
    concurrency_policy            = "Forbid"
    successful_jobs_history_limit = 3
    failed_jobs_history_limit     = 5

    job_template {
      metadata {
        labels = local.watchdog_labels
      }

      spec {
        backoff_limit = 0

        template {
          metadata {
            labels = local.watchdog_labels
          }

          spec {
            restart_policy = "Never"

            container {
              name = "watchdog"
              # Reuse the postgres image: it ships psql and the pgstattuple
              # contrib extension the script relies on.
              image   = "postgres:16-alpine"
              command = ["/bin/sh", "/opt/rocket-sense/disk-usage-watchdog.sh"]

              env {
                name  = "PGHOST"
                value = kubernetes_service_v1.postgres.metadata[0].name
              }

              env {
                name  = "PGUSER"
                value = "rocket_sense"
              }

              env {
                name  = "PGDATABASE"
                value = "rocket_sense"
              }

              env {
                name = "PGPASSWORD"
                value_from {
                  secret_key_ref {
                    name = "rocket-sense-secrets"
                    key  = "POSTGRES_PASSWORD"
                  }
                }
              }

              env {
                name  = "DISK_USAGE_ALERT_PERCENT"
                value = tostring(var.disk_usage_alert_percent)
              }

              # Optional: POSTed the alert summary when set (e.g. an ntfy or
              # Discord webhook URL).
              env {
                name = "ALERT_WEBHOOK_URL"
                value_from {
                  secret_key_ref {
                    name     = "rocket-sense-secrets"
                    key      = "ALERT_WEBHOOK_URL"
                    optional = true
                  }
                }
              }

              volume_mount {
                name       = "rocket-sense-storage"
                mount_path = "/var/lib/rocket-sense/storage"
                read_only  = true
              }

              volume_mount {
                name       = "watchdog-script"
                mount_path = "/opt/rocket-sense"
                read_only  = true
              }
            }

            volume {
              name = "rocket-sense-storage"
              persistent_volume_claim {
                claim_name = kubernetes_persistent_volume_claim_v1.replay_storage.metadata[0].name
              }
            }

            volume {
              name = "watchdog-script"
              config_map {
                name = kubernetes_config_map_v1.disk_usage_watchdog.metadata[0].name
              }
            }
          }
        }
      }
    }
  }
}

resource "kubernetes_service_v1" "postgres" {
  metadata {
    name      = "rocket-sense-postgres"
    namespace = kubernetes_namespace_v1.rocket_sense.metadata[0].name
  }

  spec {
    selector = local.postgres_labels

    port {
      name        = "postgres"
      port        = 5432
      target_port = 5432
    }
  }
}

resource "kubernetes_deployment_v1" "postgres" {
  metadata {
    name      = "rocket-sense-postgres"
    namespace = kubernetes_namespace_v1.rocket_sense.metadata[0].name
    labels    = local.postgres_labels
  }

  spec {
    replicas = 1

    selector {
      match_labels = local.postgres_labels
    }

    template {
      metadata {
        labels = local.postgres_labels
      }

      spec {
        container {
          name  = "postgres"
          image = "postgres:16-alpine"

          # Notice dead application pods while a backend is still executing a
          # long query. Without this, PostgreSQL may not observe the closed TCP
          # connection until it tries to return a result, leaving orphaned
          # refreshes running for hours after a rollout or node disruption.
          # Memory, WAL, and I/O planner defaults target the single-node NVMe
          # host running analytical career-stats queries alongside ingestion.
          args = [
            "-c", "client_connection_check_interval=10s",
            "-c", "shared_buffers=2GB",
            "-c", "effective_cache_size=6GB",
            "-c", "work_mem=32MB",
            "-c", "maintenance_work_mem=256MB",
            "-c", "random_page_cost=1.1",
            "-c", "effective_io_concurrency=200",
            "-c", "max_wal_size=2GB",
            "-c", "checkpoint_completion_target=0.9",
          ]

          port {
            name           = "postgres"
            container_port = 5432
          }

          env {
            name  = "POSTGRES_DB"
            value = "rocket_sense"
          }

          env {
            name  = "POSTGRES_USER"
            value = "rocket_sense"
          }

          env {
            name = "POSTGRES_PASSWORD"
            value_from {
              secret_key_ref {
                name = "rocket-sense-secrets"
                key  = "POSTGRES_PASSWORD"
              }
            }
          }

          env {
            name  = "PGDATA"
            value = "/var/lib/postgresql/data/pgdata"
          }

          volume_mount {
            name       = "postgres-data"
            mount_path = "/var/lib/postgresql/data"
          }

          # Parallel queries allocate dynamic shared memory under /dev/shm; the
          # 64Mi container default is too small for parallel hash joins at
          # work_mem=32MB.
          volume_mount {
            name       = "postgres-shm"
            mount_path = "/dev/shm"
          }
        }

        volume {
          name = "postgres-data"
          persistent_volume_claim {
            claim_name = kubernetes_persistent_volume_claim_v1.postgres.metadata[0].name
          }
        }

        volume {
          name = "postgres-shm"
          empty_dir {
            medium     = "Memory"
            size_limit = "1Gi"
          }
        }
      }
    }
  }
}

resource "kubernetes_service_v1" "server" {
  metadata {
    name      = "rocket-sense"
    namespace = kubernetes_namespace_v1.rocket_sense.metadata[0].name
  }

  spec {
    type     = "NodePort"
    selector = local.app_labels

    port {
      name        = "http"
      port        = 80
      target_port = 8080
      node_port   = var.server_node_port
    }
  }
}

resource "kubernetes_deployment_v1" "server" {
  metadata {
    name      = "rocket-sense"
    namespace = kubernetes_namespace_v1.rocket_sense.metadata[0].name
    labels    = local.app_labels
  }

  spec {
    replicas = 1

    selector {
      match_labels = local.app_labels
    }

    template {
      metadata {
        labels = local.app_labels
      }

      spec {
        container {
          name              = "server"
          image             = var.image
          image_pull_policy = "Always"

          port {
            name           = "http"
            container_port = 8080
          }

          env {
            name  = "ROCKET_SENSE_BIND_ADDR"
            value = "0.0.0.0:8080"
          }

          env {
            name  = "ROCKET_SENSE_SERVICE_MODE"
            value = "server"
          }

          # Serve the materialized player_replay_event_counts read path by
          # default; per-request `?materialized=false` still forces the live scan.
          env {
            name  = "ROCKET_SENSE_MATERIALIZED_STAT_COUNTS"
            value = "true"
          }

          # Serve the existing rank-benchmark materialization so career profile
          # comparisons remain available. The worker refresh stays disabled
          # below until its full-dataset work is made incremental.
          env {
            name  = "ROCKET_SENSE_RANK_BENCHMARK"
            value = "true"
          }

          env {
            name  = "ROCKET_SENSE_RANK_BENCHMARK_WINDOWS"
            value = "rolling-12m"
          }

          env {
            name  = "ROCKET_SENSE_LOG_FORMAT"
            value = "json"
          }

          env {
            name  = "ROCKET_SENSE_RUN_REPLAY_PROCESSING_WORKERS"
            value = "false"
          }

          env {
            name  = "ROCKET_SENSE_STORAGE_ROOT"
            value = "/var/lib/rocket-sense/storage"
          }

          env {
            name  = "ROCKET_SENSE_PUBLIC_BASE_URL"
            value = var.public_base_url
          }

          env {
            name = "ROCKET_SENSE_AUTH_MODE"
            value_from {
              secret_key_ref {
                name = "rocket-sense-secrets"
                key  = "ROCKET_SENSE_AUTH_MODE"
              }
            }
          }

          env {
            name = "ROCKET_SENSE_APP_JWT_SECRET"
            value_from {
              secret_key_ref {
                name = "rocket-sense-secrets"
                key  = "ROCKET_SENSE_APP_JWT_SECRET"
              }
            }
          }

          env {
            name = "GOOGLE_OAUTH_CLIENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "GOOGLE_OAUTH_CLIENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "GOOGLE_OAUTH_CLIENT_SECRET"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "GOOGLE_OAUTH_CLIENT_SECRET"
                optional = true
              }
            }
          }

          env {
            name = "GITHUB_OAUTH_CLIENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "GITHUB_OAUTH_CLIENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "GITHUB_OAUTH_CLIENT_SECRET"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "GITHUB_OAUTH_CLIENT_SECRET"
                optional = true
              }
            }
          }

          env {
            name = "DISCORD_OAUTH_CLIENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "DISCORD_OAUTH_CLIENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "DISCORD_OAUTH_CLIENT_SECRET"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "DISCORD_OAUTH_CLIENT_SECRET"
                optional = true
              }
            }
          }

          env {
            name = "EPIC_OAUTH_CLIENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "EPIC_OAUTH_CLIENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "EPIC_OAUTH_CLIENT_SECRET"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "EPIC_OAUTH_CLIENT_SECRET"
                optional = true
              }
            }
          }

          env {
            name = "EPIC_OAUTH_DEPLOYMENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "EPIC_OAUTH_DEPLOYMENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "XBOX_OAUTH_CLIENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "XBOX_OAUTH_CLIENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "XBOX_OAUTH_CLIENT_SECRET"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "XBOX_OAUTH_CLIENT_SECRET"
                optional = true
              }
            }
          }

          env {
            name = "STEAM_WEB_API_KEY"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "STEAM_WEB_API_KEY"
                optional = true
              }
            }
          }

          env {
            name = "BALLCHASING_API_KEY"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "BALLCHASING_API_KEY"
                optional = true
              }
            }
          }

          env {
            name = "DATABASE_URL"
            value_from {
              secret_key_ref {
                name = "rocket-sense-secrets"
                key  = "DATABASE_URL"
              }
            }
          }

          readiness_probe {
            http_get {
              path = "/api/v1/health"
              port = "http"
            }
          }

          startup_probe {
            failure_threshold = 120
            period_seconds    = 5

            http_get {
              path = "/api/v1/health"
              port = "http"
            }
          }

          liveness_probe {
            http_get {
              path = "/api/v1/health"
              port = "http"
            }
          }

          volume_mount {
            name       = "rocket-sense-storage"
            mount_path = "/var/lib/rocket-sense/storage"
          }

          resources {
            limits = {
              memory = var.server_memory_limit
            }
            requests = {
              memory = var.server_memory_request
            }
          }
        }

        volume {
          name = "rocket-sense-storage"
          persistent_volume_claim {
            claim_name = kubernetes_persistent_volume_claim_v1.replay_storage.metadata[0].name
          }
        }
      }
    }
  }
}

resource "kubernetes_deployment_v1" "worker" {
  metadata {
    name      = "rocket-sense-worker"
    namespace = kubernetes_namespace_v1.rocket_sense.metadata[0].name
    labels    = local.worker_labels
  }

  spec {
    replicas = var.worker_replicas

    selector {
      match_labels = local.worker_labels
    }

    template {
      metadata {
        labels = local.worker_labels
      }

      spec {
        container {
          name              = "worker"
          image             = var.image
          image_pull_policy = "Always"

          env {
            name  = "ROCKET_SENSE_SERVICE_MODE"
            value = "worker"
          }

          env {
            name  = "ROCKET_SENSE_LOG_FORMAT"
            value = "json"
          }

          env {
            name  = "ROCKET_SENSE_STORAGE_ROOT"
            value = "/var/lib/rocket-sense/storage"
          }

          env {
            name  = "ROCKET_SENSE_BACKGROUND_PROCESSING_CONCURRENCY"
            value = tostring(var.worker_processing_concurrency)
          }

          # See the server deployment note: the rank benchmark remains off
          # until its write amplification is bounded.
          env {
            name  = "ROCKET_SENSE_RANK_BENCHMARK"
            value = "false"
          }

          env {
            name  = "ROCKET_SENSE_RANK_BENCHMARK_WINDOWS"
            value = "rolling-12m"
          }

          env {
            name  = "ROCKET_SENSE_PUBLIC_BASE_URL"
            value = var.public_base_url
          }

          env {
            name = "ROCKET_SENSE_AUTH_MODE"
            value_from {
              secret_key_ref {
                name = "rocket-sense-secrets"
                key  = "ROCKET_SENSE_AUTH_MODE"
              }
            }
          }

          env {
            name = "ROCKET_SENSE_APP_JWT_SECRET"
            value_from {
              secret_key_ref {
                name = "rocket-sense-secrets"
                key  = "ROCKET_SENSE_APP_JWT_SECRET"
              }
            }
          }

          env {
            name = "GOOGLE_OAUTH_CLIENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "GOOGLE_OAUTH_CLIENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "GOOGLE_OAUTH_CLIENT_SECRET"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "GOOGLE_OAUTH_CLIENT_SECRET"
                optional = true
              }
            }
          }

          env {
            name = "GITHUB_OAUTH_CLIENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "GITHUB_OAUTH_CLIENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "GITHUB_OAUTH_CLIENT_SECRET"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "GITHUB_OAUTH_CLIENT_SECRET"
                optional = true
              }
            }
          }

          env {
            name = "DISCORD_OAUTH_CLIENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "DISCORD_OAUTH_CLIENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "DISCORD_OAUTH_CLIENT_SECRET"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "DISCORD_OAUTH_CLIENT_SECRET"
                optional = true
              }
            }
          }

          env {
            name = "EPIC_OAUTH_CLIENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "EPIC_OAUTH_CLIENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "EPIC_OAUTH_CLIENT_SECRET"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "EPIC_OAUTH_CLIENT_SECRET"
                optional = true
              }
            }
          }

          env {
            name = "EPIC_OAUTH_DEPLOYMENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "EPIC_OAUTH_DEPLOYMENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "XBOX_OAUTH_CLIENT_ID"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "XBOX_OAUTH_CLIENT_ID"
                optional = true
              }
            }
          }

          env {
            name = "XBOX_OAUTH_CLIENT_SECRET"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "XBOX_OAUTH_CLIENT_SECRET"
                optional = true
              }
            }
          }

          env {
            name = "STEAM_WEB_API_KEY"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "STEAM_WEB_API_KEY"
                optional = true
              }
            }
          }

          env {
            name = "BALLCHASING_API_KEY"
            value_from {
              secret_key_ref {
                name     = "rocket-sense-secrets"
                key      = "BALLCHASING_API_KEY"
                optional = true
              }
            }
          }

          env {
            name = "DATABASE_URL"
            value_from {
              secret_key_ref {
                name = "rocket-sense-secrets"
                key  = "DATABASE_URL"
              }
            }
          }

          volume_mount {
            name       = "rocket-sense-storage"
            mount_path = "/var/lib/rocket-sense/storage"
          }

          resources {
            limits = {
              memory = var.worker_memory_limit
            }
            requests = {
              memory = var.worker_memory_request
            }
          }
        }

        volume {
          name = "rocket-sense-storage"
          persistent_volume_claim {
            claim_name = kubernetes_persistent_volume_claim_v1.replay_storage.metadata[0].name
          }
        }
      }
    }
  }
}
