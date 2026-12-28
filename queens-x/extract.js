'use strict';
// Read only the ASAR index and the version-pinned renderer used by the local solver.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');
const { BUNDLE, EXPECTED_SHA256 } = require('./engine');
const wanted = path.relative(config.upstreamDir, BUNDLE).split(path.sep).join('/');
const fd = fs.openSync(config.asarPath, 'r');
try {
  const prefix = Buffer.alloc(16);
  fs.readSync(fd, prefix, 0, 16, 0);
  const headerSize = prefix.readUInt32LE(4);
  const jsonSize = prefix.readUInt32LE(12);
  if (prefix.readUInt32LE(0) !== 4 || jsonSize > headerSize || headerSize > 64 * 1024 * 1024) {
    throw new Error('Unexpected ASAR header');
  }
  const json = Buffer.alloc(jsonSize);
  fs.readSync(fd, json, 0, jsonSize, 16);
  const header = JSON.parse(json.toString('utf8'));
  const manifest = { files: [] };
  function walk(node, parts = []) {
    for (const [name, item] of Object.entries(node.files || {})) {
      const child = [...parts, name];
      if (item.files) { walk(item, child); continue; }
      const rel = child.join('/');
      if (rel !== wanted) continue;
      if (item.unpacked || item.link) throw new Error('Selected file is not packed: ' + rel);
      const target = path.resolve(config.upstreamDir, ...child);
      if (!target.startsWith(path.resolve(config.upstreamDir) + path.sep)) throw new Error('Unsafe ASAR path');
      if (!Number.isSafeInteger(item.size) || item.size <= 0 || item.size > 64 * 1024 * 1024) throw Error('Invalid renderer size');
      const buffer = Buffer.alloc(item.size);
      const count = fs.readSync(fd, buffer, 0, buffer.length, 8 + headerSize + Number(item.offset));
      if (count !== buffer.length) throw new Error('Incomplete extraction: ' + rel);
      const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
      if (sha256 !== EXPECTED_SHA256) throw new Error('Unsupported Queens X renderer SHA-256: ' + sha256);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (fs.existsSync(target) && !fs.readFileSync(target).equals(buffer)) {
        throw new Error('Refusing to overwrite changed upstream file: ' + target);
      }
      if (!fs.existsSync(target)) fs.writeFileSync(target, buffer);
      manifest.files.push({ path: rel, bytes: buffer.length, sha256 });
    }
  }
  walk(header);
  if (manifest.files.length !== 1) throw Error('Cannot find the supported Queens X V1.20 renderer: ' + wanted);
  const manifestPath = path.join(__dirname, 'upstream-manifest.json');
  if (!fs.existsSync(manifestPath)) fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(JSON.stringify(manifest, null, 2));
} finally { fs.closeSync(fd); }
