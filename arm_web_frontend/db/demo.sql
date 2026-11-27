-- =============================================================
--  可选：演示数据（仅用于首次联调 / 页面验收，正式运行请勿导入）
--  执行： mysql -u root -p arm_sorter < db/demo.sql
-- =============================================================
USE arm_sorter;
SET NAMES utf8mb4;

-- ---------------- 分拣事件 ----------------
INSERT INTO arm_event
  (event_id, mode, category_id, bin_id, task_source, status, duration_ms,
   confidence, retry_count, error_code, target_x, target_y, target_z, occurred_at) VALUES
  ('EVT-D001', 'block',  1, 1, 'auto',   'success', 12400, 0.9600, 0, NULL,           152.0, -30.5, 52.0, NOW() - INTERVAL 6 MINUTE),
  ('EVT-D002', 'block',  2, 2, 'auto',   'success',  9800, 0.9100, 0, NULL,           180.0,  10.2, 48.5, NOW() - INTERVAL 24 MINUTE),
  ('EVT-D003', 'block',  3, 3, 'voice',  'success', 15300, 0.8800, 1, NULL,           120.0, -55.0, 60.0, NOW() - INTERVAL 1 HOUR),
  ('EVT-D004', 'block',  4, 4, 'vla',    'failed',  17600, 0.5400, 2, 'E_GRIP_FAIL',  210.0,  40.0, 45.0, NOW() - INTERVAL 2 HOUR),
  ('EVT-D005', 'block',  1, 1, 'auto',   'success', 11200, 0.9300, 0, NULL,           165.0, -20.0, 50.0, NOW() - INTERVAL 3 HOUR),
  ('EVT-D006', 'block',  2, 2, 'manual', 'skipped',  1500, 0.8600, 0, 'E_UNREACHABLE',260.0, 105.0, 40.0, NOW() - INTERVAL 5 HOUR),
  ('EVT-D007', 'object', 5, 1, 'auto',   'success', 13100, 0.9400, 0, NULL,           140.0, -12.0, 55.0, NOW() - INTERVAL 1 DAY),
  ('EVT-D008', 'object', 6, 2, 'voice',  'success',  8900, 0.9000, 0, NULL,           175.0,  22.0, 47.0, NOW() - INTERVAL 1 DAY - INTERVAL 3 HOUR),
  ('EVT-D009', 'object', 7, 3, 'auto',   'failed',  16400, 0.6100, 1, 'E_GRIP_FAIL',  135.0, -40.0, 58.0, NOW() - INTERVAL 2 DAY),
  ('EVT-D010', 'object', 8, 4, 'vla',    'success', 14200, 0.9700, 0, NULL,           190.0,  35.0, 43.0, NOW() - INTERVAL 3 DAY),
  ('EVT-D011', 'block',  3, 3, 'auto',   'success', 10800, 0.9500, 0, NULL,           128.0, -18.0, 51.0, NOW() - INTERVAL 4 DAY),
  ('EVT-D012', 'block',  4, 4, 'auto',   'success', 11900, 0.9200, 0, NULL,           205.0,  18.0, 49.0, NOW() - INTERVAL 5 DAY);

-- ---------------- 异常日志 ----------------
INSERT INTO arm_alarm
  (alarm_id, event_id, type_code, level, retry_count, response_ms, handled, handled_at, occurred_at) VALUES
  ('ALM-D001', 'EVT-D004', 'grip_fail',   'err',  2, 1200, 1, NOW() - INTERVAL 1 HOUR, NOW() - INTERVAL 2 HOUR),
  ('ALM-D002', 'EVT-D006', 'unreachable', 'warn', 0,  600, 1, NOW() - INTERVAL 4 HOUR, NOW() - INTERVAL 5 HOUR),
  ('ALM-D003', 'EVT-D009', 'grip_fail',   'err',  1, 1800, 0, NULL, NOW() - INTERVAL 2 DAY),
  ('ALM-D004', NULL,       'device_err',  'err',  0,  900, 0, NULL, NOW() - INTERVAL 25 MINUTE),
  ('ALM-D005', NULL,       'detect_fail', 'warn', 1,  420, 0, NULL, NOW() - INTERVAL 45 MINUTE);

-- ---------------- 视觉目标（最近一帧） ----------------
INSERT INTO arm_detect_target
  (frame_id, target_no, category_id, center_x, center_y, px, py, confidence, picked, captured_at) VALUES
  ('FRM-D001', 1, 1, 420,  760, 18.50, 46.20, 0.9620, 1, NOW() - INTERVAL 4 SECOND),
  ('FRM-D001', 2, 2, 980,  690, 51.00, 41.80, 0.9180, 0, NOW() - INTERVAL 4 SECOND),
  ('FRM-D001', 3, 3, 1360, 820, 70.80, 49.60, 0.8860, 0, NOW() - INTERVAL 4 SECOND),
  ('FRM-D001', 4, 4, 1620, 640, 84.40, 38.70, 0.9340, 0, NOW() - INTERVAL 4 SECOND);

-- ---------------- 设备采样（机械臂 / 开发板 / ROS2） ----------------
INSERT INTO arm_device_sample (device_id, sampled_at, payload) VALUES
  (1, NOW() - INTERVAL 5 SECOND,
   '{"joints":[12.4,-38.6,52.1,-16.8,41.5,8.2],"xyz":{"x":148.2,"y":-32.6,"z":52.4}}'),
  (3, NOW() - INTERVAL 5 SECOND,
   '{"cpu":46,"mem":61,"temp":52,"npu":73}'),
  (5, NOW() - INTERVAL 5 SECOND,
   '{"nodes":[{"name":"/vision_detector","hz":30,"delay":8},{"name":"/coord_transform","hz":30,"delay":5},{"name":"/arm_driver","hz":50,"delay":3},{"name":"/task_scheduler","hz":10,"delay":6},{"name":"/web_bridge","hz":5,"delay":12}]}');
