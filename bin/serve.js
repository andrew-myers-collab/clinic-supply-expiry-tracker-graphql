#!/usr/bin/env node
'use strict';
// Serve the GraphQL API on 127.0.0.1. Example: node bin/serve.js --port 4000
const { parseArgs } = require('node:util');
const { createServer, listen } = require('../src/server');

const { values } = parseArgs({ options: {
  port: { type: 'string', default: '4000' },
  store: { type: 'string', default: 'clinicsupply.json' },
  today: { type: 'string' },
} });

listen(createServer({ store: values.store, today: values.today ?? null }), Number(values.port))
  .then((s) => console.log(`POST http://127.0.0.1:${s.address().port}/graphql  (store ${values.store})`));
