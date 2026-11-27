/* =======================================================================
   数据层：后端 API 客户端（不含任何模拟数据）
   -----------------------------------------------------------------------
   数据来源：Node + Express + ws + MySQL 后端（server/index.js）

   后端地址优先级：
     1. window.ARM_CONFIG = { apiBase, wsUrl }  —— 可在 index.html 中覆盖
     2. 页面由后端托管（端口 3000）            —— 使用同源
     3. 页面由其它静态服务器托管               —— 使用「同主机 + 3000 端口」

   对外接口（app.js 依赖，勿改名）：
     BINS / SOURCES / STATUS / ALARM_TYPES / categories() / blockCats() /
     objectCats() / getMode() / setMode() / onMessage() /
     getOverview() / getEvents() / getStats() / getDevices() / getAlarms() /
     ackAll() / refreshTargets() / state
   ======================================================================= */
window.ArmData = (function () {
  'use strict';

  /* ===================== 1. 后端地址 ===================== */
  const cfg = window.ARM_CONFIG || {};

  function defaultBase() {
    if (location.protocol === 'file:') return 'http://localhost:3000';
    if (location.port === '3000') return '';                                  // 由后端托管
    return location.protocol + '//' + location.hostname + ':3000';
  }

  const API_BASE = cfg.apiBase != null ? cfg.apiBase : defaultBase();
  const WS_URL = cfg.wsUrl || (function () {
    const base = API_BASE || (location.protocol + '//' + location.host);
    return base.replace(/^http/, 'ws') + '/ws';
  })();

  /* ===================== 2. 字典（与数据库字典表保持一致） ===================== */
  const BINS = {
    1: { name: '1 号区', type: '有害垃圾', color: '#ff4d4f' },
    2: { name: '2 号区', type: '其他垃圾', color: '#facc15' },
    3: { name: '3 号区', type: '厨余垃圾', color: '#34d399' },
    4: { name: '4 号区', type: '可回收物', color: '#60a5fa' }
  };

  const BLOCK_CATS = [
    { key: 'red', name: '红色积木', bin: 1, color: '#ff4d4f' },
    { key: 'yellow', name: '黄色积木', bin: 2, color: '#facc15' },
    { key: 'green', name: '绿色积木', bin: 3, color: '#34d399' },
    { key: 'blue', name: '蓝色积木', bin: 4, color: '#60a5fa' }
  ];

  const OBJECT_CATS = [
    { key: 'battery', name: '电池', bin: 1, color: '#ff4d4f' },
    { key: 'tissue', name: '纸巾', bin: 2, color: '#facc15' },
    { key: 'peel', name: '果皮', bin: 3, color: '#34d399' },
    { key: 'bottle', name: '塑料瓶', bin: 4, color: '#60a5fa' }
  ];

  const SOURCES = {
    auto: { name: '自动分拣', color: '#22d3ee' },
    voice: { name: '语音指令', color: '#a78bfa' },
    vla: { name: 'VLA 智能操作', color: '#f472b6' },
    manual: { name: '手动触发', color: '#94a3b8' }
  };

  const STATUS = {
    success: { name: '成功', cls: 'ok' },
    failed: { name: '失败', cls: 'err' },
    running: { name: '执行中', cls: 'run' },
    skipped: { name: '跳过', cls: 'warn' }
  };

  const ALARM_TYPES = {
    detect_fail: { name: '识别失败', level: 'warn' },
    unreachable: { name: '目标不可达', level: 'warn' },
    grip_fail: { name: '抓取失败', level: 'err' },
    device_err: { name: '设备异常', level: 'err' }
  };

  /* ===================== 3. 本地状态（由接口与推送填充） ===================== */
  function emptyDevices() {
    return {
      arm: { name: '机械臂', model: '', status: 'offline', icon: 'i-arm', joints: [0, 0, 0, 0, 0, 0], xyz: { x: 0, y: 0, z: 0 }, metrics: [] },
      camera: { name: '摄像头', model: '', status: 'offline', icon: 'i-camera', metrics: [] },
      board: { name: '开发板', model: '', status: 'offline', icon: 'i-cpu', cpu: 0, mem: 0, temp: 0, npu: 0, metrics: [] },
      gripper: { name: '夹爪', model: '', status: 'offline', icon: 'i-target', metrics: [] },
      ros2: { name: 'ROS2 通信', model: '', status: 'offline', icon: 'i-bolt', metrics: [] },
      web: { name: 'Web 服务', model: '', status: 'offline', icon: 'i-grid', metrics: [] },
      nodes: []
    };
  }

  const state = {
    mode: 'block',
    events: [],     // 最近事件（事件流 / 摄像头分类区占用）
    alarms: [],     // 最近异常
    targets: [],    // 当前画面视觉目标
    task: null,     // 当前任务（后端推送）
    devices: emptyDevices(),
    running: true,  // 实时推送开关（顶栏开关控制）
    connected: false,
    listeners: []
  };

  function mergeDevices(d) {
    const base = emptyDevices();
    if (!d) return base;
    ['arm', 'camera', 'board', 'gripper', 'ros2', 'web'].forEach(k => {
      if (d[k]) base[k] = Object.assign(base[k], d[k]);
    });
    base.nodes = Array.isArray(d.nodes) ? d.nodes : [];
    if (!Array.isArray(base.arm.joints) || base.arm.joints.length !== 6) base.arm.joints = [0, 0, 0, 0, 0, 0];
    if (!base.arm.xyz) base.arm.xyz = { x: 0, y: 0, z: 0 };
    ['cpu', 'mem', 'temp', 'npu'].forEach(k => { base.board[k] = Number(base.board[k]) || 0; });
    return base;
  }

  function emptySummary() {
    return { total: 0, success: 0, failed: 0, skipped: 0, running: 0, rate: 0, avgMs: 0, conf: 0 };
  }

  const cats = () => (state.mode === 'block' ? BLOCK_CATS : OBJECT_CATS);

  /* ===================== 4. HTTP ===================== */
  function qs(obj) {
    const p = new URLSearchParams();
    Object.keys(obj || {}).forEach(k => {
      if (obj[k] !== '' && obj[k] != null) p.append(k, obj[k]);
    });
    const s = p.toString();
    return s ? '?' + s : '';
  }

  function get(path) {
    return fetch(API_BASE + path, { headers: { Accept: 'application/json' } }).then(r => {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + path);
      return r.json();
    });
  }

  function post(path, body) {
    return fetch(API_BASE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(r => {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + path);
      return r.json().catch(() => ({}));
    });
  }

  function warn(err) {
    if (window.console) console.warn('[ArmData]', err && err.message ? err.message : err);
  }

  /* ===================== 5. 接口实现 ===================== */
  async function getOverview() {
    try {
      const d = await get('/api/overview');
      if (d.mode) state.mode = d.mode;
      state.events = d.recent || [];
      state.alarms = d.alarms || [];
      state.targets = d.targets || [];
      if (d.devices) state.devices = mergeDevices(d.devices);
      return d;
    } catch (err) {
      warn(err);
      return {
        summary: emptySummary(), yesterdayTotal: 0, openAlarms: 0,
        byCategory: [], byBin: [], bySource: [],
        devices: state.devices, targets: [], recent: [], alarms: [],
        spark: { total: [], rate: [], dur: [], alarm: [] },
        mode: state.mode
      };
    }
  }

  async function getEvents(filter) {
    try {
      const r = await get('/api/events' + qs(filter));
      return { list: r.list || [], summary: r.summary || emptySummary() };
    } catch (err) {
      warn(err);
      return { list: [], summary: emptySummary() };
    }
  }

  async function getStats(range) {
    try {
      const r = await get('/api/stats' + qs({ range: range }));
      return {
        range: r.range || range,
        summary: r.summary || emptySummary(),
        byCategory: r.byCategory || [],
        byBin: r.byBin || [],
        bySource: r.bySource || [],
        trend: r.trend || []
      };
    } catch (err) {
      warn(err);
      return { range: range, summary: emptySummary(), byCategory: [], byBin: [], bySource: [], trend: [] };
    }
  }

  async function getDevices() {
    try {
      state.devices = mergeDevices(await get('/api/devices'));
    } catch (err) {
      warn(err);
    }
    return state.devices;
  }

  async function getAlarms(type) {
    try {
      const r = await get('/api/alarms' + qs({ type: type }));
      state.alarms = r.list || [];
      return {
        list: r.list || [], byType: r.byType || [],
        total: r.total || 0, open: r.open || 0,
        avgResp: r.avgResp || 0, recover: r.recover || 0
      };
    } catch (err) {
      warn(err);
      return { list: [], byType: [], total: 0, open: 0, avgResp: 0, recover: 0 };
    }
  }

  async function ackAll() {
    state.alarms.forEach(a => { a.handled = 1; });   // 乐观更新
    try {
      await post('/api/alarms/ack-all');
    } catch (err) {
      warn(err);
    }
  }

  async function setMode(m) {
    state.mode = m;
    try {
      await post('/api/mode', { mode: m });
    } catch (err) {
      warn(err);
    }
    return m;
  }

  async function refreshTargets() {
    try {
      state.targets = await get('/api/targets');
    } catch (err) {
      warn(err);
    }
    return state.targets;
  }

  /* ===================== 6. WebSocket ===================== */
  function emit(msg) {
    state.listeners.slice().forEach(fn => {
      try { fn(msg); } catch (e) { warn(e); }
    });
  }

  function onMessage(fn) {
    state.listeners.push(fn);
    return () => { state.listeners = state.listeners.filter(f => f !== fn); };
  }

  function apply(msg) {
    if (msg.type !== 'snapshot' && !state.running) return;   // 顶栏开关可暂停推送
    const d = msg.data;
    switch (msg.type) {
      case 'snapshot':
        if (d) {
          if (d.mode) state.mode = d.mode;
          if (d.events) state.events = d.events;
          if (d.alarms) state.alarms = d.alarms;
          if (d.targets) state.targets = d.targets;
          if (d.devices) state.devices = mergeDevices(d.devices);
          state.task = d.task || null;
        }
        break;
      case 'event':
        state.events.unshift(d);
        if (state.events.length > 60) state.events.pop();
        break;
      case 'alarm':
        state.alarms.unshift(d);
        if (state.alarms.length > 200) state.alarms.pop();
        break;
      case 'targets':
        state.targets = d || [];
        break;
      case 'devices':
        state.devices = mergeDevices(d);
        break;
      case 'task':
        state.task = d || null;
        break;
      case 'mode':
        if (d && d.mode) state.mode = d.mode;
        break;
      default:
        return;
    }
    emit(msg);
  }

  let ws = null;
  let retry = 0;
  let timer = null;

  function scheduleReconnect() {
    if (timer) return;
    retry = Math.min(retry + 1, 6);
    timer = setTimeout(() => { timer = null; connect(); }, retry * 1000);
  }

  function connect() {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    try {
      ws = new WebSocket(WS_URL);
    } catch (e) {
      warn(e);
      scheduleReconnect();
      return;
    }
    ws.onopen = () => {
      retry = 0;
      state.connected = true;
      emit({ type: 'connected' });
    };
    ws.onmessage = ev => {
      let msg = null;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg && msg.type) apply(msg);
    };
    ws.onclose = () => {
      state.connected = false;
      emit({ type: 'disconnected' });
      scheduleReconnect();
    };
    ws.onerror = () => { try { ws.close(); } catch (e) { /* ignore */ } };
  }

  /* ===================== 7. 对外 API ===================== */
  const api = {
    BINS: BINS,
    SOURCES: SOURCES,
    STATUS: STATUS,
    ALARM_TYPES: ALARM_TYPES,
    API_BASE: API_BASE,
    WS_URL: WS_URL,

    categories: cats,
    blockCats: () => BLOCK_CATS,
    objectCats: () => OBJECT_CATS,
    getMode: () => state.mode,
    setMode: setMode,

    getOverview: getOverview,
    getEvents: getEvents,
    getStats: getStats,
    getDevices: getDevices,
    getAlarms: getAlarms,
    ackAll: ackAll,
    refreshTargets: refreshTargets,

    onMessage: onMessage,
    emit: emit,
    connect: connect,

    state: state
  };

  connect();

  return api;
})();
