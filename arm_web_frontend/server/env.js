/* 极简 .env 加载器（零依赖）
   - 读取 server/.env（若存在），仅填补尚未设置的 process.env
   - 支持 KEY=VALUE、# 注释、值两端引号
   - 已有环境变量优先，方便临时用 set DB_PASSWORD=... 覆盖 */
'use strict';

const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '.env');

if (fs.existsSync(file)) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach(line => {
    if (!line || /^\s*#/.test(line)) return;
    const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)$/);
    if (!m) return;
    const key = m[1];
    let val = (m[2] || '').trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  });
}
