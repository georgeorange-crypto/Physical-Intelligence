'use strict';

const state = {
  user: null,
  csrf: '',
  authMode: 'login',
  system: null,
  ws: null,
  reconnectTimer: null,
  activePage: 'control',
  voiceRecording: null,
  voicePending: false,
  voiceCommandId: null,
};

const el = function (id) { return document.getElementById(id); };
const modeNames = { idle: '待机', auto: '自动分拣', calibration: '校准', voice: '语音交互' };
const roleNames = { admin: '管理员', operator: '操作员', viewer: '观察员' };
const classNames = { red: '红色', yellow: '黄色', green: '绿色', blue: '蓝色' };
const statusNames = { success: '成功', failed: '失败', skipped: '跳过' };
const pageMeta = {
  control: ['LIVE OPERATION', '实时控制'],
  calibration: ['GRASP CALIBRATION', '抓取校准'],
  records: ['SORTING HISTORY', '分拣记录'],
  system: ['SYSTEM HEALTH', '系统状态'],
};

async function api(url, options) {
  const config = Object.assign({ credentials: 'same-origin' }, options || {});
  config.headers = Object.assign({}, config.headers || {});
  if (config.body && !(config.body instanceof Blob) && typeof config.body !== 'string') {
    config.headers['Content-Type'] = 'application/json';
    config.body = JSON.stringify(config.body);
  }
  if (config.method && config.method !== 'GET' && state.csrf) {
    config.headers['X-CSRF-Token'] = state.csrf;
  }
  const response = await fetch(url, config);
  if (response.status === 401 && !url.includes('/api/auth/')) {
    showAuth();
    throw new Error('登录状态已失效');
  }
  const data = response.status === 204 ? null : await response.json().catch(function () { return {}; });
  if (!response.ok) throw new Error(data && data.error || '请求失败');
  return data;
}

let toastTimer = null;
function toast(message, type) {
  const node = el('toast');
  node.textContent = message;
  node.className = 'toast show' + (type === 'error' ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { node.className = 'toast'; }, 3000);
}

function setAuthMode(mode) {
  state.authMode = mode;
  document.querySelectorAll('[data-auth-tab]').forEach(function (button) {
    button.classList.toggle('active', button.dataset.authTab === mode);
  });
  const register = mode === 'register';
  el('authTitle').textContent = register ? '创建系统账号' : '登录控制中心';
  el('authHint').textContent = register ? '加入机械臂分拣系统' : '使用系统账号继续';
  el('confirmField').hidden = !register;
  el('confirmInput').required = register;
  el('passwordInput').autocomplete = register ? 'new-password' : 'current-password';
  el('authSubmit').textContent = register ? '注册并进入系统' : '登录';
  el('authError').textContent = '';
}

function showAuth() {
  state.user = null;
  state.csrf = '';
  if (state.ws) state.ws.close();
  el('appView').hidden = true;
  el('authView').hidden = false;
}

function showApp() {
  el('authView').hidden = true;
  el('appView').hidden = false;
  el('userName').textContent = state.user.username;
  el('userRole').textContent = roleNames[state.user.role] || state.user.role;
  el('userAvatar').textContent = state.user.username.slice(0, 1).toUpperCase();
  const canControl = ['admin', 'operator'].includes(state.user.role);
  document.querySelectorAll('[data-mode], [data-cal], [data-voice]').forEach(function (button) {
    button.disabled = !canControl;
  });
  startVideo();
  connectWebSocket();
  loadDashboard();
}

function startVideo() {
  const image = el('videoStream');
  image.onload = function () { el('videoPlaceholder').hidden = true; };
  image.onerror = function () { el('videoPlaceholder').hidden = false; };
  image.src = '/api/video/stream?ts=' + Date.now();
}

async function submitAuth(event) {
  event.preventDefault();
  const username = el('usernameInput').value.trim();
  const password = el('passwordInput').value;
  if (state.authMode === 'register' && password !== el('confirmInput').value) {
    el('authError').textContent = '两次输入的密码不一致';
    return;
  }
  el('authSubmit').disabled = true;
  el('authError').textContent = '';
  try {
    const result = await api('/api/auth/' + state.authMode, {
      method: 'POST',
      body: { username: username, password: password },
    });
    state.user = result.user;
    state.csrf = result.csrf;
    el('authForm').reset();
    showApp();
  } catch (error) {
    el('authError').textContent = error.message;
  } finally {
    el('authSubmit').disabled = false;
  }
}

function connectWebSocket() {
  clearTimeout(state.reconnectTimer);
  if (state.ws) state.ws.close();
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(protocol + '//' + location.host + '/ws');
  state.ws = ws;
  ws.onopen = function () {
    setSocketBadge(true);
  };
  ws.onmessage = function (event) {
    let message;
    try { message = JSON.parse(event.data); } catch (_) { return; }
    if (message.type === 'state') renderState(message.data);
    if (message.type === 'targets') {
      if (!state.system) state.system = {};
      state.system.targets = message.data || [];
      renderTargets(state.system.targets);
    }
    if (message.type === 'event') {
      prependRecent(message.data);
      loadDashboardSummary();
      if (state.activePage === 'records') loadRecords();
    }
    if (message.type === 'command') {
      if (state.voiceCommandId && message.data.command_id === state.voiceCommandId) {
        state.voicePending = false;
        state.voiceCommandId = null;
        if (message.data.status !== 'acked') {
          el('voiceTranscript').textContent = '语音识别失败';
          el('voiceResultMeta').textContent = message.data.error || '机械臂未能完成识别';
        }
        updateVoiceButtons();
      }
      if (message.data.result && typeof message.data.result.text === 'string') {
        renderVoiceResult(message.data.result);
      }
      toast(message.data.status === 'acked' ? '机械臂已执行命令' : '命令执行失败：' + (message.data.error || '未知原因'), message.data.status === 'acked' ? '' : 'error');
      if (state.activePage === 'system') loadCommands();
    }
  };
  ws.onclose = function () {
    setSocketBadge(false);
    if (state.user) state.reconnectTimer = setTimeout(connectWebSocket, 2500);
  };
  ws.onerror = function () { ws.close(); };
}

function setSocketBadge(connected) {
  const badge = el('socketBadge');
  badge.className = 'status-pill ' + (connected ? 'online' : 'neutral');
  badge.innerHTML = '<i></i>' + (connected ? '网页实时连接' : '正在重新连接');
}

function formatTime(value) {
  if (!value) return '—';
  const normalized = String(value).includes('T') ? value : String(value).replace(' ', 'T') + '+08:00';
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN', { hour12: false });
}

function renderState(data) {
  state.system = data || {};
  const online = !!data.robot_online;
  const badge = el('robotBadge');
  badge.className = 'status-pill ' + (online ? 'online' : 'offline');
  badge.innerHTML = '<i></i>' + (online ? '机械臂在线' : '机械臂离线');
  el('desiredMode').textContent = modeNames[data.desired_mode] || data.desired_mode || '待机';
  el('actualMode').textContent = modeNames[data.actual_mode] || data.actual_mode || '待机';
  el('robotStateHud').textContent = String(data.robot_state || 'offline').toUpperCase();
  el('modeMessage').textContent = !online
    ? '等待机械臂连接。'
    : data.desired_mode !== data.actual_mode
      ? '命令已发送，正在等待机械臂确认。'
      : '机械臂已进入' + (modeNames[data.actual_mode] || data.actual_mode) + '模式。';
  document.querySelectorAll('[data-mode]').forEach(function (button) {
    button.classList.toggle('active', button.dataset.mode === data.actual_mode);
    button.disabled = !online || !['admin', 'operator'].includes(state.user.role);
  });
  document.querySelectorAll('[data-cal]').forEach(function (button) {
    button.disabled = !online || data.actual_mode !== 'calibration' ||
      !['admin', 'operator'].includes(state.user.role);
  });
  updateVoiceButtons();
  renderTargets(data.targets || []);
  renderCalibration(data.calibration);
  if (!state.voiceRecording && !state.voicePending) renderVoiceResult(data.voice_result);
  renderSystemDetails(data);
}

function updateVoiceButtons() {
  const system = state.system || {};
  const allowed = !!system.robot_online && system.actual_mode === 'voice' &&
    state.user && ['admin', 'operator'].includes(state.user.role);
  const recordButton = el('voiceRecordButton');
  const sampleButton = el('voiceRecognizeButton');
  if (!recordButton || !sampleButton) return;
  recordButton.disabled = !allowed || state.voicePending;
  sampleButton.disabled = !allowed || state.voicePending || !!state.voiceRecording;
  recordButton.textContent = state.voiceRecording ? '结束录音并识别' : '开始麦克风录音';
  recordButton.classList.toggle('recording', !!state.voiceRecording);
}

function renderVoiceResult(result) {
  if (!result || typeof result.text !== 'string') return;
  el('voiceTranscript').textContent = result.text || '未识别到有效文字';
  const details = [];
  if (result.audio) details.push(result.audio);
  if (result.feature_frames != null) details.push(result.feature_frames + ' 帧特征');
  if (result.elapsed_ms != null) details.push(result.elapsed_ms + ' ms');
  el('voiceResultMeta').textContent = details.join(' · ') || '识别完成';
}

function renderTargets(targets) {
  const list = el('targetList');
  const items = Array.isArray(targets) ? targets : [];
  el('targetCount').textContent = items.length + ' 个目标';
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-row';
    empty.textContent = '当前没有识别目标';
    list.appendChild(empty);
    return;
  }
  items.forEach(function (target) {
    const row = document.createElement('div');
    row.className = 'target-row';
    const dot = document.createElement('i');
    dot.className = 'target-dot color-' + String(target.name || 'unknown').toLowerCase();
    const name = document.createElement('strong');
    name.textContent = classNames[target.name] || target.name || '未知';
    const detail = document.createElement('span');
    const arm = target.arm_xy || [0, 0];
    detail.textContent = (Number(target.confidence || 0) * 100).toFixed(1) + '% · (' +
      Number(arm[0] || 0).toFixed(3) + ', ' + Number(arm[1] || 0).toFixed(3) + ') m';
    row.append(dot, name, detail);
    list.appendChild(row);
  });
}

function renderCalibration(calibration) {
  const config = calibration || {};
  const offsets = config.offset_m || {};
  const joints = config.grasp_joint_offset_deg || [0, 0, 0, 0, 0];
  el('calX').textContent = Number(offsets.x || 0).toFixed(4) + ' m';
  el('calY').textContent = Number(offsets.y || 0).toFixed(4) + ' m';
  el('calZ').textContent = Number(config.grasp_z_m || 0).toFixed(4) + ' m';
  for (let index = 0; index < 5; index += 1) {
    const value = el('jointValue' + (index + 1));
    if (value) value.textContent = Number(joints[index] || 0).toFixed(1) + '°';
  }
}

function renderSystemDetails(data) {
  el('systemRobotId').textContent = data.robot_id || '—';
  el('systemOnline').textContent = data.robot_online ? '在线' : '离线';
  el('systemRobotState').textContent = data.robot_state || 'offline';
  el('systemHeartbeat').textContent = formatTime(data.last_heartbeat);
  el('systemError').textContent = data.last_error || '无';
}

async function changeMode(mode) {
  try {
    if (mode !== 'voice' && state.voiceRecording) {
      await stopVoiceRecording(false);
    }
    const result = await api('/api/control/mode', { method: 'POST', body: { mode: mode } });
    renderState(result.state);
    toast('模式命令已发送，等待机械臂确认');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function calibrationCommand(action) {
  el('calibrationMessage').textContent = '正在发送 ' + action + ' 指令…';
  try {
    await api('/api/calibration/command', { method: 'POST', body: { action: action } });
    el('calibrationMessage').textContent = '指令已发送，等待机械臂完成。';
  } catch (error) {
    el('calibrationMessage').textContent = error.message;
    toast(error.message, 'error');
  }
}

async function recognizeVoiceSample() {
  const button = el('voiceRecognizeButton');
  state.voicePending = true;
  updateVoiceButtons();
  el('voiceTranscript').textContent = '正在识别机械臂端 sample.wav…';
  el('voiceResultMeta').textContent = '等待 WeNet 推理结果';
  try {
    const result = await api('/api/voice/recognize', { method: 'POST' });
    state.voiceCommandId = result.command_id;
    toast('语音识别任务已发送');
  } catch (error) {
    state.voicePending = false;
    state.voiceCommandId = null;
    el('voiceTranscript').textContent = '识别任务未执行';
    el('voiceResultMeta').textContent = error.message;
    toast(error.message, 'error');
  } finally {
    updateVoiceButtons();
  }
}

function encodePcmWav(chunks, sampleRate) {
  const sampleCount = chunks.reduce(function (total, chunk) { return total + chunk.length; }, 0);
  const buffer = new ArrayBuffer(44 + sampleCount * 2);
  const view = new DataView(buffer);
  function text(offset, value) {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  }
  text(0, 'RIFF');
  view.setUint32(4, 36 + sampleCount * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, sampleCount * 2, true);
  let offset = 44;
  chunks.forEach(function (chunk) {
    for (let index = 0; index < chunk.length; index += 1) {
      const sample = Math.max(-1, Math.min(1, chunk[index]));
      view.setInt16(offset, sample < 0 ? sample * 32768 : sample * 32767, true);
      offset += 2;
    }
  });
  return new Blob([buffer], { type: 'audio/wav' });
}

function releaseVoiceRecorder(recording) {
  clearTimeout(recording.timeout);
  recording.processor.onaudioprocess = null;
  recording.source.disconnect();
  recording.processor.disconnect();
  recording.stream.getTracks().forEach(function (track) { track.stop(); });
  recording.context.close().catch(function () {});
}

async function startVoiceRecording() {
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('浏览器只允许在 localhost 或 HTTPS 页面使用麦克风');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const context = new AudioContextClass();
  await context.resume();
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(4096, 1, 1);
  const recording = {
    stream: stream,
    context: context,
    source: source,
    processor: processor,
    chunks: [],
    startedAt: Date.now(),
    timeout: null,
  };
  processor.onaudioprocess = function (event) {
    if (state.voiceRecording === recording) {
      recording.chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    }
  };
  source.connect(processor);
  processor.connect(context.destination);
  state.voiceRecording = recording;
  recording.timeout = setTimeout(function () {
    stopVoiceRecording(true).catch(function (error) { toast(error.message, 'error'); });
  }, 10000);
  el('voiceTranscript').textContent = '正在录音…请说出指令';
  el('voiceResultMeta').textContent = '再次点击结束，最长录制 10 秒';
  updateVoiceButtons();
}

async function stopVoiceRecording(submit) {
  const recording = state.voiceRecording;
  if (!recording) return;
  state.voiceRecording = null;
  releaseVoiceRecorder(recording);
  updateVoiceButtons();
  if (submit === false) {
    el('voiceResultMeta').textContent = '录音已取消';
    return;
  }
  const duration = Date.now() - recording.startedAt;
  if (duration < 300 || !recording.chunks.length) {
    throw new Error('录音时间过短，请至少录制 0.3 秒');
  }
  const wav = encodePcmWav(recording.chunks, Math.round(recording.context.sampleRate));
  state.voicePending = true;
  updateVoiceButtons();
  el('voiceTranscript').textContent = '录音完成，正在上传并识别…';
  el('voiceResultMeta').textContent = (duration / 1000).toFixed(1) + ' 秒 · ' +
    Math.round(wav.size / 1024) + ' KB';
  try {
    const result = await api('/api/voice/audio', { method: 'POST', body: wav });
    state.voiceCommandId = result.command_id;
    toast('录音已发送到机械臂');
  } catch (error) {
    state.voicePending = false;
    state.voiceCommandId = null;
    el('voiceTranscript').textContent = '录音识别任务未执行';
    el('voiceResultMeta').textContent = error.message;
    updateVoiceButtons();
    throw error;
  }
}

async function toggleVoiceRecording() {
  try {
    if (state.voiceRecording) await stopVoiceRecording(true);
    else await startVoiceRecording();
  } catch (error) {
    toast(error.message, 'error');
    updateVoiceButtons();
  }
}

function createJointControls() {
  const holder = el('jointControls');
  for (let index = 1; index <= 5; index += 1) {
    const card = document.createElement('div');
    card.className = 'joint-control';
    const label = document.createElement('span');
    label.textContent = '关节 J' + index;
    const value = document.createElement('strong');
    value.id = 'jointValue' + index;
    value.textContent = '0.0°';
    const actions = document.createElement('div');
    ['-', '+'].forEach(function (sign) {
      const button = document.createElement('button');
      button.dataset.cal = 'j' + index + sign;
      button.textContent = sign + '1°';
      button.addEventListener('click', function () { calibrationCommand(button.dataset.cal); });
      actions.appendChild(button);
    });
    card.append(label, value, actions);
    holder.appendChild(card);
  }
}

async function loadDashboardSummary() {
  try {
    const data = await api('/api/dashboard');
    const summary = data.summary || {};
    el('metricTotal').textContent = Number(summary.total || 0);
    el('metricSuccess').textContent = Number(summary.success || 0);
    el('metricFailed').textContent = Number(summary.failed || 0);
    el('metricDuration').textContent = (Number(summary.avg_duration_ms || 0) / 1000).toFixed(1);
    renderRecent(data.recent || []);
    renderState(data.state || {});
  } catch (error) {
    toast(error.message, 'error');
  }
}

function loadDashboard() {
  loadDashboardSummary();
  setPage('control');
}

function makeRecent(event) {
  const row = document.createElement('div');
  row.className = 'recent-item';
  const values = [
    formatTime(event.occurred_at),
    classNames[event.class_name] || event.class_name || '未知',
    '(' + Number(event.target_x_m || 0).toFixed(3) + ', ' + Number(event.target_y_m || 0).toFixed(3) + ') m',
    (Number(event.duration_ms || 0) / 1000).toFixed(1) + ' s',
  ];
  values.forEach(function (value) {
    const span = document.createElement('span');
    span.textContent = value;
    row.appendChild(span);
  });
  const result = document.createElement('span');
  result.className = 'result ' + event.status;
  result.textContent = statusNames[event.status] || event.status;
  row.appendChild(result);
  return row;
}

function renderRecent(events) {
  const holder = el('recentEvents');
  holder.replaceChildren();
  if (!events.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-row';
    empty.textContent = '暂无夹取记录';
    holder.appendChild(empty);
    return;
  }
  events.forEach(function (event) { holder.appendChild(makeRecent(event)); });
}

function prependRecent(event) {
  const holder = el('recentEvents');
  const empty = holder.querySelector('.empty-row');
  if (empty) empty.remove();
  holder.prepend(makeRecent(event));
  while (holder.children.length > 8) holder.lastElementChild.remove();
}

function addCell(row, value, className) {
  const cell = document.createElement('td');
  if (className) cell.className = className;
  cell.textContent = value;
  row.appendChild(cell);
}

async function loadRecords() {
  const params = new URLSearchParams();
  if (el('recordClass').value) params.set('class_name', el('recordClass').value);
  if (el('recordStatus').value) params.set('status', el('recordStatus').value);
  try {
    const data = await api('/api/events?' + params.toString());
    const body = el('recordRows');
    body.replaceChildren();
    if (!data.list.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 7;
      cell.className = 'empty-row';
      cell.textContent = '暂无符合条件的记录';
      row.appendChild(cell);
      body.appendChild(row);
      return;
    }
    data.list.forEach(function (event) {
      const row = document.createElement('tr');
      addCell(row, formatTime(event.occurred_at));
      addCell(row, classNames[event.class_name] || event.class_name);
      addCell(row, '(' + Number(event.target_x_m || 0).toFixed(3) + ', ' + Number(event.target_y_m || 0).toFixed(3) + ', ' + Number(event.target_z_m || 0).toFixed(3) + ') m');
      addCell(row, event.bin_name || '—');
      addCell(row, (Number(event.duration_ms || 0) / 1000).toFixed(1) + ' s');
      addCell(row, statusNames[event.status] || event.status);
      addCell(row, event.error_message || event.error_code || '—');
      body.appendChild(row);
    });
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function loadCommands() {
  try {
    const data = await api('/api/commands/recent');
    const holder = el('commandList');
    holder.replaceChildren();
    if (!data.list.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-row';
      empty.textContent = '暂无命令';
      holder.appendChild(empty);
      return;
    }
    data.list.forEach(function (command) {
      const item = document.createElement('div');
      item.className = 'command-item';
      const name = document.createElement('strong');
      name.textContent = command.command_type + (command.payload.mode ? ' · ' + command.payload.mode : command.payload.action ? ' · ' + command.payload.action : '');
      const status = document.createElement('span');
      status.textContent = command.status;
      const meta = document.createElement('small');
      meta.textContent = formatTime(command.created_at) + ' · ' + (command.username || '系统') + (command.error_message ? ' · ' + command.error_message : '');
      item.append(name, status, meta);
      holder.appendChild(item);
    });
  } catch (error) {
    toast(error.message, 'error');
  }
}

function setPage(page) {
  state.activePage = page;
  document.querySelectorAll('.page').forEach(function (section) {
    section.classList.toggle('active', section.id === 'page-' + page);
  });
  document.querySelectorAll('[data-page]').forEach(function (button) {
    button.classList.toggle('active', button.dataset.page === page);
  });
  el('pageEyebrow').textContent = pageMeta[page][0];
  el('pageTitle').textContent = pageMeta[page][1];
  if (page === 'records') loadRecords();
  if (page === 'system') loadCommands();
}

async function logout() {
  if (state.voiceRecording) await stopVoiceRecording(false);
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch (_) {}
  showAuth();
}

function bindEvents() {
  document.querySelectorAll('[data-auth-tab]').forEach(function (button) {
    button.addEventListener('click', function () { setAuthMode(button.dataset.authTab); });
  });
  el('authForm').addEventListener('submit', submitAuth);
  el('logoutButton').addEventListener('click', logout);
  document.querySelectorAll('[data-page]').forEach(function (button) {
    button.addEventListener('click', function () { setPage(button.dataset.page); });
  });
  document.querySelectorAll('[data-go-page]').forEach(function (button) {
    button.addEventListener('click', function () { setPage(button.dataset.goPage); });
  });
  document.querySelectorAll('[data-mode]').forEach(function (button) {
    button.addEventListener('click', function () { changeMode(button.dataset.mode); });
  });
  document.querySelectorAll('[data-cal]').forEach(function (button) {
    button.addEventListener('click', function () { calibrationCommand(button.dataset.cal); });
  });
  el('voiceRecognizeButton').addEventListener('click', recognizeVoiceSample);
  el('voiceRecordButton').addEventListener('click', toggleVoiceRecording);
  el('refreshRecords').addEventListener('click', loadRecords);
  el('recordClass').addEventListener('change', loadRecords);
  el('recordStatus').addEventListener('change', loadRecords);
}

async function initialise() {
  createJointControls();
  bindEvents();
  setAuthMode('login');
  try {
    const result = await api('/api/auth/me');
    state.user = result.user;
    state.csrf = result.csrf;
    showApp();
  } catch (_) {
    showAuth();
  }
}

document.addEventListener('DOMContentLoaded', initialise);
