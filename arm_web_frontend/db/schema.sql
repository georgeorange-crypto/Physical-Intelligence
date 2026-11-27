SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS app_user (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  username VARCHAR(40) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin','operator','viewer') NOT NULL DEFAULT 'operator',
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_login_at DATETIME(3) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS web_session (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  csrf_token CHAR(48) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_session_user FOREIGN KEY (user_id) REFERENCES app_user(id) ON DELETE CASCADE,
  INDEX idx_session_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS system_state (
  id TINYINT UNSIGNED PRIMARY KEY,
  robot_id VARCHAR(64) NOT NULL,
  desired_mode VARCHAR(32) NOT NULL DEFAULT 'idle',
  actual_mode VARCHAR(32) NOT NULL DEFAULT 'idle',
  robot_state VARCHAR(40) NOT NULL DEFAULT 'offline',
  robot_online TINYINT(1) NOT NULL DEFAULT 0,
  last_heartbeat DATETIME(3) NULL,
  last_error VARCHAR(500) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO system_state (id, robot_id) VALUES (1, 'dofbot-01')
ON DUPLICATE KEY UPDATE id=id;

CREATE TABLE IF NOT EXISTS robot_command (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  command_id CHAR(36) NOT NULL UNIQUE,
  robot_id VARCHAR(64) NOT NULL,
  command_type VARCHAR(40) NOT NULL,
  payload JSON NOT NULL,
  status ENUM('pending','delivered','acked','failed','cancelled') NOT NULL DEFAULT 'pending',
  requested_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  delivered_at DATETIME(3) NULL,
  acknowledged_at DATETIME(3) NULL,
  error_message VARCHAR(500) NULL,
  CONSTRAINT fk_command_user FOREIGN KEY (requested_by) REFERENCES app_user(id) ON DELETE SET NULL,
  INDEX idx_command_next (robot_id, status, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS vision_frame (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  frame_id VARCHAR(80) NOT NULL UNIQUE,
  robot_id VARCHAR(64) NOT NULL,
  target_count INT UNSIGNED NOT NULL DEFAULT 0,
  captured_at DATETIME(3) NOT NULL,
  INDEX idx_frame_time (captured_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS vision_target (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  frame_id VARCHAR(80) NOT NULL,
  target_no INT UNSIGNED NOT NULL,
  class_name VARCHAR(40) NOT NULL,
  confidence DECIMAL(6,5) NOT NULL,
  center_px_x INT NOT NULL,
  center_px_y INT NOT NULL,
  arm_x_m DECIMAL(10,6) NULL,
  arm_y_m DECIMAL(10,6) NULL,
  bbox JSON NULL,
  CONSTRAINT fk_target_frame FOREIGN KEY (frame_id) REFERENCES vision_frame(frame_id) ON DELETE CASCADE,
  INDEX idx_target_frame (frame_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS sorting_event (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  event_id CHAR(36) NOT NULL UNIQUE,
  robot_id VARCHAR(64) NOT NULL,
  class_name VARCHAR(40) NOT NULL,
  bin_name VARCHAR(40) NULL,
  status ENUM('success','failed','skipped') NOT NULL,
  confidence DECIMAL(6,5) NULL,
  target_x_m DECIMAL(10,6) NULL,
  target_y_m DECIMAL(10,6) NULL,
  target_z_m DECIMAL(10,6) NULL,
  duration_ms INT UNSIGNED NOT NULL DEFAULT 0,
  retry_count INT UNSIGNED NOT NULL DEFAULT 0,
  error_code VARCHAR(80) NULL,
  error_message VARCHAR(500) NULL,
  snapshot_path VARCHAR(500) NULL,
  occurred_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_event_time (occurred_at),
  INDEX idx_event_filter (class_name, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS calibration_snapshot (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  robot_id VARCHAR(64) NOT NULL,
  calibration JSON NOT NULL,
  saved_by BIGINT UNSIGNED NULL,
  saved_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_calibration_user FOREIGN KEY (saved_by) REFERENCES app_user(id) ON DELETE SET NULL,
  INDEX idx_calibration_time (robot_id, saved_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
