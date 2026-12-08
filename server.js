#!/usr/bin/env node
// Claude tracker web page: serves index.html and lets the user answer decisions and record tests.
// TRACKER_DIR picks the data folder (default ~/.claude/tracker/streams), PORT the port (4999),
// TRACKER_NOTIFY=1 turns on macOS reminders for anything waiting on the user (remind.js).
const http = require('http');
const fs = require('fs');
const path = require('path');
const store = require('./store');

const PORT = Number(process.env.PORT || 4999);
// Only this page may use the API. The Host check stops a website that points its own domain at
// 127.0.0.1 (DNS rebinding) from reading workstreams; the Origin check stops any other website
// from POSTing answers, which the mod would hand to a live agent session as the user's words.
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ORIGINS = new Set([...HOSTS].map((h) => `http://${h}`));

// The page may answer decisions, record a test result and open or close a workstream; task
// status belongs to the agent.
function applyPatch(id, { kind, itemId, result, note, answer, status }) {
  if (kind === 'verify') return store.recordTest(id, itemId, result, note);
  if (kind === 'decision') return store.answerDecision(id, itemId, answer);
  if (kind === 'status') return store.setStatus(id, status);
  throw new Error(`Bad kind: ${kind}`);
}

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

http.createServer((req, res) => {
  if (!HOSTS.has(req.headers.host)) return send(res, 403, { error: 'Forbidden host' });
  if (req.method !== 'GET' && !ORIGINS.has(req.headers.origin)) return send(res, 403, { error: 'Forbidden origin' });
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/') {
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'index.html')), 'text/html');
  }
  if (req.method === 'GET' && url.pathname === '/api/streams') {
    return send(res, 200, { dir: store.DIR, streams: store.readStreams() });
  }
  const m = url.pathname.match(/^\/api\/streams\/([^/]+)$/);
  if (req.method === 'POST' && m) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try {
        send(res, 200, applyPatch(m[1], JSON.parse(body)));
      } catch (err) {
        console.error(`[tracker] patch ${m[1]} failed:`, err.message);
        send(res, 400, { error: err.message });
      }
    });
    return;
  }
  send(res, 404, { error: 'Not found' });
}).listen(PORT, '127.0.0.1', () => console.log(`tracker on http://localhost:${PORT} reading ${store.DIR}`));

// Off unless asked for, so a sample or test server never rings. The launchd agent turns it on.
if (process.env.TRACKER_NOTIFY === '1') require('./remind').startReminders(store.readStreams);
