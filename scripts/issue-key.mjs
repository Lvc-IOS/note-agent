#!/usr/bin/env node
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--name') args.name = argv[++i];
    else if (arg === '--kind') args.kind = argv[++i];
    else if (arg === '--out') args.out = argv[++i];
    else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  return args;
}

const { name, kind, out } = parseArgs(process.argv.slice(2));

if (!name) {
  console.error('--name is required');
  process.exit(1);
}

if (kind !== 'user' && kind !== 'service') {
  console.error('--kind must be "user" or "service"');
  process.exit(1);
}

const tokenPrefix = kind === 'user' ? 'nta_' : 'nts_';
const token = tokenPrefix + randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(token).digest('hex');
const id = randomUUID();

const scopesByKind = {
  user: ['notes:read', 'notes:write', 'notes:send'],
  service: ['notes:read', 'messages:write'],
};

const scopes = scopesByKind[kind];
const scopesJson = JSON.stringify(scopes).replace(/'/g, "''");
const safeName = name.replace(/'/g, "''");

const sql = `INSERT INTO api_keys (id, name, prefix, hash, kind, scopes, created_at)
VALUES ('${id}', '${safeName}', '${tokenPrefix}', '${hash}', '${kind}', '${scopesJson}', datetime('now'));
`;

const outPath = out ? resolve(out) : resolve('.local-keys', `${name}.sql`);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, sql, 'utf8');

console.log(`Token (mostrato una sola volta): ${token}`);
