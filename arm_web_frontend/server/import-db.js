'use strict';

require('./env');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

function passwordHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${digest}`;
}

async function main() {
  const database = process.env.DB_NAME || 'arm_sorter';
  const runtimeUser = process.env.DB_USER || 'arm_sorter_app';
  const runtimePassword = process.env.DB_PASSWORD || '';
  if (!/^[A-Za-z0-9_]+$/.test(database) || !/^[A-Za-z0-9_]+$/.test(runtimeUser)) {
    throw new Error('DB_NAME and DB_USER may contain only letters, digits and underscores');
  }
  if (!runtimePassword) throw new Error('DB_PASSWORD must not be empty');

  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_ADMIN_USER || 'root',
    password: process.env.DB_ADMIN_PASSWORD || '',
    multipleStatements: true,
  });
  try {
    await connection.query(`CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
    await connection.query(`CREATE USER IF NOT EXISTS '${runtimeUser}'@'127.0.0.1' IDENTIFIED BY ?`, [runtimePassword]);
    await connection.query(`ALTER USER '${runtimeUser}'@'127.0.0.1' IDENTIFIED BY ?`, [runtimePassword]);
    await connection.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${database}\`.* TO '${runtimeUser}'@'127.0.0.1'`);
    await connection.query(`USE \`${database}\``);
    const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
    await connection.query(schema);

    const username = String(process.env.ADMIN_USERNAME || '').trim();
    const password = String(process.env.ADMIN_PASSWORD || '');
    if (username && password) {
      if (password.length < 8) throw new Error('ADMIN_PASSWORD must contain at least 8 characters');
      await connection.query(
        `INSERT INTO app_user (username, password_hash, role) VALUES (?, ?, 'admin')
         ON DUPLICATE KEY UPDATE role='admin'`,
        [username, passwordHash(password)]
      );
      console.log(`Administrator '${username}' is ready.`);
    }
    console.log(`Database '${database}' initialised without deleting existing records.`);
  } finally {
    await connection.end();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
