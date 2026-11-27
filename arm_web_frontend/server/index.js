'use strict';

const crypto = require('crypto');
const http = require('http');
const express = require('express');
const mysql = require('mysql2/promise');
const { WebSocketServer } = require('ws');
const CFG = require('./config');
const SEC = require('./security');

const pool = mysql.createPool(CFG.DB);
const app = express();
const server = http.createServer(app);
const browserWss = new WebSocketServer({ noServer: true });
const videoClients = new Set();
const voiceAudio = new Map();

let latestFrame = null;
let latestTargets = [];
let latestRobotStatus = null;
let latestVoiceResult = null;
let lastRobotHeartbeatMs = 0;

async function q(sql, params) {
  const result = await pool.query(sql, params || []);
  return result[0];
}

function safeJson(value, fallback) {
  if (value == null) return fallback || {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch (_) { return fallback || {}; }
}

function numberValue(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : (fallback || 0);
}

function setSessionCookie(res, value) {
  const parts = [
    'arm_session=' + encodeURIComponent(value),
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + Math.max(1, CFG.SESSION_DAYS) * 86400,
  ];
  if (process.env.COOKIE_SECURE === 'true') parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

async function sessionFromRequest(req) {
  const raw = SEC.parseCookies(req.headers.cookie).arm_session;
  if (!raw) return null;
  const rows = await q(
    "SELECT s.id session_id, s.csrf_token, u.id user_id, u.username, u.role " +
    "FROM web_session s JOIN app_user u ON u.id=s.user_id " +
    "WHERE s.token_hash=? AND s.expires_at>NOW(3) AND u.enabled=1 LIMIT 1",
    [SEC.sha256(raw)]
  );
  return rows[0] || null;
}

function wrap(fn) {
  return function (req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

const requireAuth = wrap(async function (req, res, next) {
  req.session = await sessionFromRequest(req);
  if (!req.session) return res.status(401).json({ error: '请先登录' });
  next();
});

function requireOperator(req, res, next) {
  if (!req.session || ['admin', 'operator'].indexOf(req.session.role) < 0) {
    return res.status(403).json({ error: '当前账号没有控制权限' });
  }
  next();
}

function requireCsrf(req, res, next) {
  if (!SEC.constantEqual(req.headers['x-csrf-token'], req.session && req.session.csrf_token)) {
    return res.status(403).json({ error: '页面会话已失效，请刷新后重试' });
  }
  next();
}

function robotAuth(req, res, next) {
  const provided = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!CFG.ROBOT_TOKEN || !SEC.constantEqual(provided, CFG.ROBOT_TOKEN)) {
    return res.status(401).json({ error: 'robot authentication failed' });
  }
  next();
}

app.disable('x-powered-by');
app.use(function (_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; " +
    "script-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'"
  );
  next();
});
app.use(express.json({ limit: '512kb' }));

const loginAttempts = new Map();
function loginAllowed(key) {
  const now = Date.now();
  const item = loginAttempts.get(key);
  if (!item || now - item.started > 15 * 60 * 1000) {
    loginAttempts.set(key, { started: now, count: 1 });
    return true;
  }
  item.count += 1;
  return item.count <= 10;
}

async function createSession(res, userId) {
  const raw = SEC.randomToken(32);
  const csrf = SEC.randomToken(24);
  await q(
    "INSERT INTO web_session (user_id, token_hash, csrf_token, expires_at) " +
    "VALUES (?, ?, ?, DATE_ADD(NOW(3), INTERVAL ? DAY))",
    [userId, SEC.sha256(raw), csrf, Math.max(1, CFG.SESSION_DAYS)]
  );
  setSessionCookie(res, raw);
  return csrf;
}

app.post('/api/auth/register', wrap(async function (req, res) {
  const username = String(req.body && req.body.username || '').trim();
  const password = String(req.body && req.body.password || '');
  if (!/^[A-Za-z0-9_\u4e00-\u9fa5]{3,40}$/.test(username)) {
    return res.status(400).json({ error: '用户名需为 3–40 位中文、字母、数字或下划线' });
  }
  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: '密码长度需为 8–128 位' });
  }
  if ((await q('SELECT id FROM app_user WHERE username=? LIMIT 1', [username])).length) {
    return res.status(409).json({ error: '用户名已存在' });
  }
  const count = (await q('SELECT COUNT(*) count FROM app_user'))[0].count;
  const role = Number(count) === 0 ? 'admin' : 'operator';
  const result = await q(
    'INSERT INTO app_user (username, password_hash, role) VALUES (?, ?, ?)',
    [username, SEC.hashPassword(password), role]
  );
  const csrf = await createSession(res, result.insertId);
  res.status(201).json({ user: { id: result.insertId, username: username, role: role }, csrf: csrf });
}));

app.post('/api/auth/login', wrap(async function (req, res) {
  const username = String(req.body && req.body.username || '').trim();
  const password = String(req.body && req.body.password || '');
  const key = String(req.socket.remoteAddress) + ':' + username.toLowerCase();
  if (!loginAllowed(key)) return res.status(429).json({ error: '登录尝试过多，请稍后再试' });
  const user = (await q(
    'SELECT id, username, password_hash, role, enabled FROM app_user WHERE username=? LIMIT 1',
    [username]
  ))[0];
  if (!user || !user.enabled || !SEC.verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: '用户名或密码错误' });
  }
  loginAttempts.delete(key);
  await q('UPDATE app_user SET last_login_at=NOW(3) WHERE id=?', [user.id]);
  const csrf = await createSession(res, user.id);
  res.json({ user: { id: user.id, username: user.username, role: user.role }, csrf: csrf });
}));

app.post('/api/auth/logout', requireAuth, requireCsrf, wrap(async function (req, res) {
  await q('DELETE FROM web_session WHERE id=?', [req.session.session_id]);
  res.setHeader('Set-Cookie', 'arm_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
}));

app.get('/api/auth/me', requireAuth, function (req, res) {
  res.json({
    user: { id: req.session.user_id, username: req.session.username, role: req.session.role },
    csrf: req.session.csrf_token,
  });
});

async function statePayload() {
  const row = (await q('SELECT * FROM system_state WHERE id=1'))[0] || {};
  return {
    robot_id: row.robot_id || CFG.ROBOT_ID,
    desired_mode: row.desired_mode || 'idle',
    actual_mode: row.actual_mode || 'idle',
    robot_state: row.robot_state || 'offline',
    robot_online: !!row.robot_online,
    last_heartbeat: row.last_heartbeat || null,
    last_error: row.last_error || null,
    targets: latestTargets,
    calibration: latestRobotStatus && latestRobotStatus.calibration || null,
    metrics: latestRobotStatus && latestRobotStatus.metrics || {},
    voice_result: latestVoiceResult,
  };
}

async function enqueueCommand(type, payload, userId) {
  const commandId = crypto.randomUUID();
  if (type === 'set_mode') {
    await q(
      "UPDATE robot_command SET status='cancelled', acknowledged_at=NOW(3) " +
      "WHERE robot_id=? AND command_type='set_mode' AND status IN ('pending','delivered')",
      [CFG.ROBOT_ID]
    );
  }
  await q(
    'INSERT INTO robot_command ' +
    '(command_id, robot_id, command_type, payload, requested_by) VALUES (?, ?, ?, ?, ?)',
    [commandId, CFG.ROBOT_ID, type, JSON.stringify(payload || {}), userId]
  );
  return commandId;
}

app.get('/api/system/state', requireAuth, wrap(async function (_req, res) {
  res.json(await statePayload());
}));

app.post('/api/control/mode', requireAuth, requireOperator, requireCsrf, wrap(async function (req, res) {
  const mode = String(req.body && req.body.mode || '');
  if (['idle', 'auto', 'calibration', 'voice'].indexOf(mode) < 0) {
    return res.status(400).json({ error: '不支持的运行模式' });
  }
  await q('UPDATE system_state SET desired_mode=? WHERE id=1', [mode]);
  const commandId = await enqueueCommand('set_mode', { mode: mode }, req.session.user_id);
  const data = await statePayload();
  broadcast({ type: 'state', data: data });
  res.status(202).json({ ok: true, command_id: commandId, state: data });
}));

app.post('/api/voice/recognize', requireAuth, requireOperator, requireCsrf, wrap(async function (req, res) {
  const current = (await q(
    'SELECT desired_mode, actual_mode, robot_online FROM system_state WHERE id=1'
  ))[0];
  if (!current || !current.robot_online) {
    return res.status(409).json({ error: '机械臂当前不在线' });
  }
  if (current.desired_mode !== 'voice' || current.actual_mode !== 'voice') {
    return res.status(409).json({ error: '请先进入语音交互模式并等待机械臂确认' });
  }
  const commandId = await enqueueCommand('voice_recognize', {}, req.session.user_id);
  res.status(202).json({ ok: true, command_id: commandId });
}));

app.post(
  '/api/voice/audio',
  requireAuth,
  requireOperator,
  requireCsrf,
  express.raw({ type: ['audio/wav', 'audio/x-wav', 'application/octet-stream'], limit: '4mb' }),
  wrap(async function (req, res) {
    const current = (await q(
      'SELECT desired_mode, actual_mode, robot_online FROM system_state WHERE id=1'
    ))[0];
    if (!current || !current.robot_online) {
      return res.status(409).json({ error: '机械臂当前不在线' });
    }
    if (current.desired_mode !== 'voice' || current.actual_mode !== 'voice') {
      return res.status(409).json({ error: '请先进入语音交互模式并等待机械臂确认' });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length < 44 ||
        req.body.subarray(0, 4).toString('ascii') !== 'RIFF' ||
        req.body.subarray(8, 12).toString('ascii') !== 'WAVE') {
      return res.status(400).json({ error: '录音不是有效的 PCM WAV 文件' });
    }
    const audioId = crypto.randomUUID();
    voiceAudio.set(audioId, {
      data: Buffer.from(req.body),
      created_at: Date.now(),
    });
    const commandId = await enqueueCommand(
      'voice_recognize',
      { audio_id: audioId, source: 'browser_microphone' },
      req.session.user_id
    );
    res.status(202).json({ ok: true, command_id: commandId, audio_id: audioId });
  })
);

const calibrationActions = new Set([
  'x+', 'x-', 'y+', 'y-', 'z+', 'z-',
  'j1+', 'j1-', 'j2+', 'j2-', 'j3+', 'j3-',
  'j4+', 'j4-', 'j5+', 'j5-',
  'detect', 'above', 'down', 'open', 'close', 'up', 'home', 'save',
]);

app.post('/api/calibration/command', requireAuth, requireOperator, requireCsrf, wrap(async function (req, res) {
  const action = String(req.body && req.body.action || '').toLowerCase();
  if (!calibrationActions.has(action)) {
    return res.status(400).json({ error: '不支持的校准指令' });
  }
  const state = (await q(
    'SELECT desired_mode, actual_mode, robot_online FROM system_state WHERE id=1'
  ))[0];
  if (!state || !state.robot_online) return res.status(409).json({ error: '机械臂当前不在线' });
  if (state.desired_mode !== 'calibration' || state.actual_mode !== 'calibration') {
    return res.status(409).json({ error: '请先进入校准模式并等待机械臂确认' });
  }
  const commandId = await enqueueCommand('calibration', { action: action }, req.session.user_id);
  res.status(202).json({ ok: true, command_id: commandId });
}));

app.get('/api/events', requireAuth, wrap(async function (req, res) {
  const where = [];
  const params = [];
  if (req.query.status) { where.push('status=?'); params.push(req.query.status); }
  if (req.query.class_name) { where.push('class_name=?'); params.push(req.query.class_name); }
  if (req.query.from) { where.push('occurred_at>=?'); params.push(req.query.from); }
  if (req.query.to) { where.push('occurred_at<?'); params.push(req.query.to); }
  const sql = 'SELECT * FROM sorting_event ' +
    (where.length ? 'WHERE ' + where.join(' AND ') : '') +
    ' ORDER BY occurred_at DESC LIMIT 1000';
  res.json({ list: await q(sql, params) });
}));

app.get('/api/dashboard', requireAuth, wrap(async function (_req, res) {
  const summary = (await q(
    "SELECT COUNT(*) total, COALESCE(SUM(status='success'),0) success, " +
    "COALESCE(SUM(status='failed'),0) failed, COALESCE(ROUND(AVG(duration_ms)),0) avg_duration_ms " +
    'FROM sorting_event WHERE occurred_at>=CURDATE()'
  ))[0];
  const recent = await q('SELECT * FROM sorting_event ORDER BY occurred_at DESC LIMIT 8');
  res.json({ summary: summary, recent: recent, state: await statePayload() });
}));

app.get('/api/commands/recent', requireAuth, wrap(async function (_req, res) {
  const rows = await q(
    'SELECT c.command_id, c.command_type, c.payload, c.status, c.created_at, ' +
    'c.acknowledged_at, c.error_message, u.username ' +
    'FROM robot_command c LEFT JOIN app_user u ON u.id=c.requested_by ' +
    'ORDER BY c.id DESC LIMIT 30'
  );
  res.json({
    list: rows.map(function (row) {
      row.payload = safeJson(row.payload);
      return row;
    }),
  });
}));

function writeMjpegFrame(res, frame) {
  try {
    res.write('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ' + frame.length + '\r\n\r\n');
    res.write(frame);
    res.write('\r\n');
  } catch (_) {
    videoClients.delete(res);
  }
}

app.get('/api/video/snapshot', requireAuth, function (_req, res) {
  if (!latestFrame) return res.status(404).end();
  res.type('image/jpeg').set('Cache-Control', 'no-store').send(latestFrame);
});

app.get('/api/video/stream', requireAuth, function (req, res) {
  res.writeHead(200, {
    'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    Connection: 'close',
  });
  videoClients.add(res);
  if (latestFrame) writeMjpegFrame(res, latestFrame);
  req.on('close', function () { videoClients.delete(res); });
});

app.get('/api/robot/commands/next', robotAuth, wrap(async function (req, res) {
  const robotId = String(req.query.robot_id || CFG.ROBOT_ID);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await connection.query(
      "SELECT id, command_id, command_type, payload FROM robot_command " +
      "WHERE robot_id=? AND (status='pending' OR " +
      "(status='delivered' AND delivered_at<NOW(3)-INTERVAL 10 SECOND)) " +
      'ORDER BY id LIMIT 1 FOR UPDATE',
      [robotId]
    );
    const row = result[0][0];
    if (!row) {
      await connection.commit();
      return res.status(204).end();
    }
    await connection.query(
      "UPDATE robot_command SET status='delivered', delivered_at=NOW(3) WHERE id=?",
      [row.id]
    );
    await connection.commit();
    res.json({
      command_id: row.command_id,
      type: row.command_type,
      payload: safeJson(row.payload),
    });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

app.get('/api/robot/voice/audio/:audioId', robotAuth, function (req, res) {
  const item = voiceAudio.get(String(req.params.audioId));
  if (!item) return res.status(404).json({ error: 'voice audio not found or expired' });
  res.type('audio/wav').set('Cache-Control', 'no-store').send(item.data);
});

app.post('/api/robot/commands/:commandId/ack', robotAuth, wrap(async function (req, res) {
  const ok = !req.body || req.body.ok !== false;
  const status = ok ? 'acked' : 'failed';
  const actualMode = String(req.body && req.body.actual_mode || '');
  const error = String(req.body && req.body.error || '').slice(0, 500) || null;
  const result = req.body && req.body.result && typeof req.body.result === 'object'
    ? req.body.result : null;
  await q(
    'UPDATE robot_command SET status=?, acknowledged_at=NOW(3), error_message=? ' +
    'WHERE command_id=? AND robot_id=?',
    [status, error, req.params.commandId, CFG.ROBOT_ID]
  );
  if (['idle', 'auto', 'calibration', 'voice'].indexOf(actualMode) >= 0) {
    await q(
      'UPDATE system_state SET actual_mode=?, robot_state=?, last_error=? WHERE id=1',
      [actualMode, ok ? 'ready' : 'error', error]
    );
  }
  if (ok && result && typeof result.text === 'string') {
    latestVoiceResult = {
      text: result.text.slice(0, 500),
      audio: String(result.audio || '').slice(0, 120),
      feature_frames: Math.max(0, Math.round(numberValue(result.feature_frames))),
      elapsed_ms: Math.max(0, Math.round(numberValue(result.elapsed_ms))),
      recognized_at: new Date().toISOString(),
    };
  }
  const command = (await q(
    'SELECT requested_by, command_type, payload FROM robot_command WHERE command_id=? LIMIT 1',
    [req.params.commandId]
  ))[0];
  const commandPayload = command ? safeJson(command.payload) : {};
  if (command && command.command_type === 'voice_recognize' && commandPayload.audio_id) {
    voiceAudio.delete(String(commandPayload.audio_id));
  }
  if (req.body && req.body.calibration) {
    if (command && command.command_type === 'calibration' && commandPayload.action === 'save') {
    await q(
      'INSERT INTO calibration_snapshot (robot_id, calibration, saved_by) VALUES (?, ?, ?)',
      [CFG.ROBOT_ID, JSON.stringify(req.body.calibration), command && command.requested_by || null]
    );
    }
  }
  broadcast({ type: 'state', data: await statePayload() });
  broadcast({
    type: 'command',
    data: {
      command_id: req.params.commandId,
      status: status,
      error: error,
      result: result,
    },
  });
  res.json({ ok: true });
}));

app.post('/api/robot/status', robotAuth, wrap(async function (req, res) {
  const body = req.body || {};
  const actualMode = ['idle', 'auto', 'calibration', 'voice'].indexOf(body.actual_mode) >= 0
    ? body.actual_mode : 'idle';
  latestRobotStatus = body;
  lastRobotHeartbeatMs = Date.now();
  await q(
    'UPDATE system_state SET robot_id=?, actual_mode=?, robot_state=?, robot_online=1, ' +
    'last_heartbeat=NOW(3), last_error=? WHERE id=1',
    [
      String(body.robot_id || CFG.ROBOT_ID),
      actualMode,
      String(body.state || 'ready').slice(0, 40),
      body.error ? String(body.error).slice(0, 500) : null,
    ]
  );
  broadcast({ type: 'state', data: await statePayload() });
  res.json({ ok: true });
}));

app.post('/api/robot/detections', robotAuth, wrap(async function (req, res) {
  const body = req.body || {};
  const frameId = String(body.frame_id || crypto.randomUUID()).slice(0, 80);
  const targets = Array.isArray(body.targets) ? body.targets.slice(0, 50) : [];
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(
      'INSERT INTO vision_frame (frame_id, robot_id, target_count, captured_at) ' +
      'VALUES (?, ?, ?, NOW(3)) ON DUPLICATE KEY UPDATE ' +
      'target_count=VALUES(target_count), captured_at=VALUES(captured_at)',
      [frameId, String(body.robot_id || CFG.ROBOT_ID), targets.length]
    );
    await connection.query('DELETE FROM vision_target WHERE frame_id=?', [frameId]);
    for (let index = 0; index < targets.length; index += 1) {
      const item = targets[index] || {};
      const center = item.center_px || [0, 0];
      const arm = item.arm_xy || [null, null];
      await connection.query(
        'INSERT INTO vision_target ' +
        '(frame_id, target_no, class_name, confidence, center_px_x, center_px_y, ' +
        'arm_x_m, arm_y_m, bbox) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          frameId, index + 1, String(item.name || 'unknown').slice(0, 40),
          Math.min(1, Math.max(0, numberValue(item.confidence))),
          Math.round(numberValue(center[0])), Math.round(numberValue(center[1])),
          arm[0] == null ? null : numberValue(arm[0]),
          arm[1] == null ? null : numberValue(arm[1]),
          item.box ? JSON.stringify(item.box) : null,
        ]
      );
    }
    await connection.query(
      'DELETE FROM vision_frame WHERE captured_at<NOW(3)-INTERVAL 30 MINUTE'
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  latestTargets = targets;
  broadcast({ type: 'targets', data: targets });
  res.json({ ok: true, frame_id: frameId, count: targets.length });
}));

app.post('/api/robot/event', robotAuth, wrap(async function (req, res) {
  const body = req.body || {};
  const status = ['success', 'failed', 'skipped'].indexOf(body.status) >= 0
    ? body.status : 'failed';
  const eventId = String(body.event_id || crypto.randomUUID());
  const arm = body.target_arm || [null, null, null];
  await q(
    'INSERT INTO sorting_event ' +
    '(event_id, robot_id, class_name, bin_name, status, confidence, target_x_m, ' +
    'target_y_m, target_z_m, duration_ms, retry_count, error_code, error_message, occurred_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3)) ' +
    'ON DUPLICATE KEY UPDATE status=VALUES(status), duration_ms=VALUES(duration_ms), ' +
    'error_code=VALUES(error_code), error_message=VALUES(error_message)',
    [
      eventId, String(body.robot_id || CFG.ROBOT_ID),
      String(body.class_name || 'unknown').slice(0, 40),
      String(body.bin_name || body.class_name || '').slice(0, 40) || null,
      status,
      body.confidence == null ? null : Math.min(1, Math.max(0, numberValue(body.confidence))),
      arm[0] == null ? null : numberValue(arm[0]),
      arm[1] == null ? null : numberValue(arm[1]),
      arm[2] == null ? null : numberValue(arm[2]),
      Math.max(0, Math.round(numberValue(body.duration_ms))),
      Math.max(0, Math.round(numberValue(body.retry_count))),
      body.error_code ? String(body.error_code).slice(0, 80) : null,
      body.error ? String(body.error).slice(0, 500) : null,
    ]
  );
  const event = (await q('SELECT * FROM sorting_event WHERE event_id=?', [eventId]))[0];
  broadcast({ type: 'event', data: event });
  res.json({ ok: true, event_id: eventId });
}));

app.post(
  '/api/robot/frame',
  robotAuth,
  express.raw({ type: 'image/jpeg', limit: '2mb' }),
  function (req, res) {
    if (!Buffer.isBuffer(req.body) || req.body.length < 100) {
      return res.status(400).json({ error: 'invalid JPEG frame' });
    }
    latestFrame = Buffer.from(req.body);
    videoClients.forEach(function (client) { writeMjpegFrame(client, latestFrame); });
    res.status(204).end();
  }
);

app.use(express.static(CFG.ROOT, {
  extensions: ['html'],
  index: 'index.html',
  maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
}));

app.use('/api', function (_req, res) {
  res.status(404).json({ error: '接口不存在' });
});
app.use(function (error, req, res, _next) {
  console.error('[server]', req.method, req.originalUrl, error);
  if (!res.headersSent) res.status(500).json({ error: '服务器内部错误' });
});

function send(ws, message) {
  if (ws.readyState === 1) ws.send(JSON.stringify(message));
}
function broadcast(message) {
  const encoded = JSON.stringify(message);
  browserWss.clients.forEach(function (client) {
    if (client.readyState === 1) client.send(encoded);
  });
}

browserWss.on('connection', async function (ws) {
  try {
    send(ws, { type: 'state', data: await statePayload() });
  } catch (error) {
    send(ws, { type: 'error', data: { message: error.message } });
  }
  ws.on('error', function () {});
});

server.on('upgrade', function (req, socket, head) {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname !== '/ws') return socket.destroy();
  sessionFromRequest(req).then(function (session) {
    if (!session) return socket.destroy();
    browserWss.handleUpgrade(req, socket, head, function (ws) {
      ws.session = session;
      browserWss.emit('connection', ws, req);
    });
  }).catch(function () { socket.destroy(); });
});

setInterval(function () {
  if (!lastRobotHeartbeatMs || Date.now() - lastRobotHeartbeatMs <= 8000) return;
  lastRobotHeartbeatMs = 0;
  latestTargets = [];
  q(
    "UPDATE system_state SET desired_mode='idle', actual_mode='idle', " +
    "robot_online=0, robot_state='offline' WHERE id=1"
  ).then(statePayload).then(function (data) {
    broadcast({ type: 'state', data: data });
    broadcast({ type: 'targets', data: [] });
  }).catch(function (error) {
    console.warn('[offline-check]', error.message);
  });
}, 3000).unref();

setInterval(function () {
  q('DELETE FROM web_session WHERE expires_at<=NOW(3)').catch(function (error) {
    console.warn('[session-cleanup]', error.message);
  });
}, 60 * 60 * 1000).unref();

setInterval(function () {
  const cutoff = Date.now() - 5 * 60 * 1000;
  voiceAudio.forEach(function (item, audioId) {
    if (item.created_at < cutoff) voiceAudio.delete(audioId);
  });
}, 60 * 1000).unref();

server.listen(CFG.PORT, CFG.HOST, async function () {
  console.log('ArmVision web: http://localhost:' + CFG.PORT);
  console.log('LAN binding: ' + CFG.HOST + ':' + CFG.PORT);
  if (!CFG.ROBOT_TOKEN) {
    console.warn('ROBOT_TOKEN is empty: robot endpoints will reject every request.');
  }
  try {
    await q('SELECT 1');
    await q(
      "UPDATE system_state SET desired_mode='idle', actual_mode='idle', " +
      "robot_online=0, robot_state='offline' WHERE id=1"
    );
    await q(
      "UPDATE robot_command SET status='cancelled', acknowledged_at=NOW(3) " +
      "WHERE status IN ('pending','delivered')"
    );
    console.log('MySQL connected: ' + CFG.DB.database + '@' + CFG.DB.host);
  } catch (error) {
    console.warn('MySQL is not ready: ' + error.message);
    console.warn('Copy .env.example to .env, then run npm run init-db.');
  }
});
