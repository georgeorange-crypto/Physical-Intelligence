'use strict';

require('./env');
const path = require('path');

module.exports = {
  HOST: process.env.HOST || '0.0.0.0',
  PORT: Number(process.env.PORT || 3000),
  ROOT: path.join(__dirname, '..'),
  SESSION_DAYS: Number(process.env.SESSION_DAYS || 7),
  ROBOT_ID: process.env.ROBOT_ID || 'dofbot-01',
  ROBOT_TOKEN: process.env.ROBOT_TOKEN || '',
  DB: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'arm_sorter_app',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'arm_sorter',
    charset: 'utf8mb4',
    waitForConnections: true,
    connectionLimit: 8,
    dateStrings: true,
  },
};
