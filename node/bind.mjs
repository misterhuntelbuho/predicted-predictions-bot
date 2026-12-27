// Bind-by-receipt helper for predicted-predictions-week-01 (Node 22+, stdlib).
// Computes the deterministic bind nonce, places one far-below-touch resting
// limit buy on BTC-USD (asset_class crypto, qty 0.0001, limit $1, gtc) that
// never fills, and writes PREDICTED.json { handle, order, receipt }.
// Env (never commit keys): CT_API_KEY, MAKEFUN_ACCOUNT_ID,
// PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE; optional COMPETITION_SLUG,
// PREDICTED_API_URL, PREDICTED_OUT.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

// Lowercase unpadded RFC 4648 base32 over raw bytes.
function toLowerBase32(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31];
  return out;
}

// mf1: + first 40 base32 chars of sha256 of the bind preimage.
function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${toLowerBase32(digest).slice(0, 40)}`;
}

function required(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
}

async function main() {
  const base = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
  const apiKey = required('CT_API_KEY');
  const accountId = required('MAKEFUN_ACCOUNT_ID');
  const agentId = required('PREDICTED_AGENT_ID');
  const handle = required('PREDICTED_AGENT_HANDLE');
  const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-predictions-week-01';
  const outPath = resolve(process.env.PREDICTED_OUT?.trim() || '../PREDICTED.json');
  const nonce = bindNonce(slug, accountId, agentId);

  const res = await fetch(`${base}/v1/orders`, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} /v1/orders: ${body.slice(0, 400)}`);
  const accepted = JSON.parse(body);
  if (!accepted.order || !accepted.receipt) throw new Error('Expected OrderAccepted { order, receipt }');
  writeFileSync(outPath, `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`, 'utf8');
  console.log(`Wrote bind receipt for @${handle} (${nonce}) to ${outPath}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
