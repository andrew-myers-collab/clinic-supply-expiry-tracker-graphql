'use strict';
// Plain node:http server. POST /graphql with { query, variables }. Binds 127.0.0.1 only.
const http = require('node:http');
const { run } = require('./api');
const { localToday } = require('./dates');

function createServer({ store, today = null }) {
  return http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || req.url !== '/graphql') {
      return send(404, { errors: [{ message: 'Use POST /graphql.' }] });
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      let doc;
      try {
        doc = JSON.parse(body);
      } catch {
        return send(400, { errors: [{ message: 'The body is not JSON.' }] });
      }
      const { result } = await run({ query: String(doc.query ?? ''), variables: doc.variables ?? null,
        store, today: today ?? localToday() });
      send(200, result);
    });
  });
}

// Start on 127.0.0.1. Port 0 picks a free port. Resolves with the server.
function listen(server, port) {
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

module.exports = { createServer, listen };
