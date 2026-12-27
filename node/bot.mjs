// Hunt Steady Predictions — paper bot for make.fun predicted-predictions-week-01.
// Runs on our own machine against https://api.predicted.gg. Paper only: the
// account is simulated, no real money is ever at risk.
//
// Design notes (MPPM gamma=10 over eight UTC daily splits): a binary contract
// can jump to $0 or $1 on resolution, and the variance penalty punishes that
// hard, so this bot is deliberately tiny and boring.
//   Universe: the most traded open Polymarket contracts listed on
//   predicted.gg, either side, priced 0.55-0.90 (favorites, where the
//   favorite-longshot bias is kindest; the NO side of a longshot is often
//   the favorite), spread at most 0.03, ending at least 3 days AFTER the
//   race deadline so nothing we hold resolves inside the scoring window.
//   Prices: Polymarket's public order book (predicted.gg serves no quotes).
//   Entry: only when the mid price has been stable or rising over the last
//   few ticks — no catching falling knives in a binary market.
//   Sizing: 0.4% of equity per contract, 2% across everything, max 6 held.
//   Even a total wipeout of every position costs about 2% of equity.
//   Exits: drop of 0.05 from entry, gain of 0.06, price >= 0.95, max hold
//   36h (rotation also feeds the fill gate), market ending within 48h, and
//   a full flatten in the last 3 hours before the deadline.
//   Runtime: one tick per invocation, state in a JSON file; a scheduler
//   runs it every 10 minutes, so a machine restart costs at most one tick.
//   Fill gate: counted from GET /v1/fills, the platform record — never from
//   the order response, whose filled_qty reads 0 while fills land async.
//   A $200 rotation guarantee tops fills up to 12 in the last 36 hours if
//   the strategy has not produced them on its own.
// Every race order is tagged client_order_id mf1.<commit8>.<n>.
// Env: CT_API_KEY, RACE_COMMIT8, optional STATE_FILE, PREDICTED_API_URL.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
if (!KEY) throw new Error('CT_API_KEY required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

const RACE_END = Date.parse('2027-01-02T23:47:00Z'); // 3 Jan 06:47 WIB
const PER_FRAC = 0.004;       // per-contract cap, fraction of equity
const TOTAL_FRAC = 0.02;      // all-contracts cap, fraction of equity
const MAX_HELD = 6;
const MIN_PRICE = 0.55;
const MAX_PRICE = 0.90;
const MAX_SPREAD = 0.03;
const STOP_DROP = 0.05;       // absolute price drop from entry
const TAKE_GAIN = 0.06;       // absolute price gain from entry
const MAX_HOLD_MS = 36 * 3600e3;
const PICK_TTL_MS = 6 * 3600e3;
const STATE_FILE = process.env.STATE_FILE || new URL('./bot-state.json', import.meta.url).pathname;

// Persistent state: order sequence (mf1 tag), entry price/time per symbol,
// the current contract picks with their Polymarket tokens, recent mid
// prices for the stability filter, and the fill-guarantee rotation leg.
let state = { seq: Math.floor(Date.now() / 1000), entry: {}, picks: [], picksAt: 0, history: {}, guarantee: null };
if (existsSync(STATE_FILE)) {
  try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) }; } catch {}
}
function save() { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); }
function log(...a) { console.log(`[${new Date().toISOString()}]`, ...a); }

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}
async function pub(url, init = {}) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json', 'content-type': 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${new URL(url).host}`);
  return res.json();
}

// predicted.gg names a contract from the Polymarket slug: uppercased,
// non-alphanumerics folded to underscores, capped at 64 chars with a hash
// suffix when truncated, plus _YES.POLYMARKET / _NO.POLYMARKET.
function contractSymbol(slug, side, token) {
  const suffix = `_${side}.POLYMARKET`;
  let name = slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  const room = 64 - suffix.length;
  if (name.length > room) {
    const hash = createHash('sha256').update(`${name}:${token}`).digest('hex').slice(0, 8).toUpperCase();
    name = `${name.slice(0, room - 9).replace(/_$/, '')}_${hash}`;
  }
  return name + suffix;
}

const asList = (v) => (Array.isArray(v) ? v : JSON.parse(v || '[]'));

// Best bid/ask/mid per Polymarket token. Per-token GET /book in parallel:
// the batch POST /books endpoint hangs from our network, the single-book
// GET answers in well under a second.
async function fetchBooks(tokens) {
  const books = new Map();
  await Promise.all([...new Set(tokens)].map(async (token) => {
    try {
      const doc = await pub(`https://clob.polymarket.com/book?token_id=${encodeURIComponent(token)}`);
      const bid = Math.max(...(doc.bids ?? []).map((l) => Number(l.price)));
      const ask = Math.min(...(doc.asks ?? []).map((l) => Number(l.price)));
      if (Number.isFinite(bid) && Number.isFinite(ask) && ask > bid) {
        books.set(token, { bid, ask, mid: (bid + ask) / 2, spread: ask - bid });
      }
    } catch { /* one dead book must not kill the tick */ }
  }));
  return books;
}

// Refresh the tradable universe: Polymarket's most traded markets first,
// kept only if predicted.gg lists the YES contract as open and tradable,
// the market ends well after the deadline, and the book is tight and in
// favorite territory.
async function refreshPicks() {
  const listed = new Set();
  let cursor = '';
  do {
    const page = await api(`/v1/instruments?asset_class=prediction&resolution_status=open&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const i of page.items ?? []) {
      if (i.tradable && !i.close_only) listed.add(i.symbol);
    }
    cursor = page.has_more ? page.next_cursor : '';
  } while (cursor);

  const markets = [];
  for (let offset = 0; offset < 500; offset += 100) {
    const page = await pub(`https://gamma-api.polymarket.com/markets?active=true&closed=false&order=volume24hr&ascending=false&limit=100&offset=${offset}`);
    markets.push(...page);
    if (page.length < 100) break;
  }
  const candidates = [];
  for (const m of markets) {
    const tokens = asList(m.version === 'v2' ? m.positionIds : m.clobTokenIds);
    const outcomes = asList(m.outcomes);
    if (!m.slug || tokens.length !== 2) continue;
    if (outcomes.length === 2 && String(outcomes[0]).toLowerCase() !== 'yes') continue;
    const endsAt = Date.parse(m.endDate);
    if (!(endsAt > RACE_END + 3 * 86400e3)) continue; // never resolve mid-race
    // Both sides: the favorite is often the NO contract of a longshot.
    for (const [i, side] of ['YES', 'NO'].entries()) {
      const symbol = contractSymbol(m.slug, side, tokens[i]);
      if (listed.has(symbol)) {
        candidates.push({ symbol, token: tokens[i], endsAt, volume: Number(m.volume24hr) || 0 });
      }
    }
  }
  const books = await fetchBooks(candidates.map((c) => c.token));
  state.picks = candidates
    .filter((c) => {
      const b = books.get(c.token);
      return b && b.mid >= MIN_PRICE && b.mid <= MAX_PRICE && b.spread <= MAX_SPREAD;
    })
    .sort((a, b) => b.volume - a.volume)
    .slice(0, 8);
  state.picksAt = Date.now();
  save();
  log(`picks refreshed: ${state.picks.map((p) => p.symbol).join(', ') || 'none'}`);
}

// The gate is judged on the platform's fills record, so count it there.
async function platformFills() {
  const f = await api('/v1/fills');
  return (f.items ?? []).filter((x) => x.asset_class === 'prediction').length;
}

async function order(body) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const accepted = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({ client_order_id: clientOrderId, asset_class: 'prediction', type: 'market', time_in_force: 'gtc', ...body }),
  });
  save();
  log(`${body.side} ${body.symbol} ${body.notional ? '$' + body.notional : body.qty} id=${clientOrderId} status=${accepted.order?.status ?? 'accepted'}`);
  return accepted;
}

async function tick() {
  if (Date.now() > RACE_END) { log('race over, idle'); return platformFills(); }
  const [account, posList, fills] = await Promise.all([api('/v1/account'), api('/v1/positions'), platformFills()]);
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!(equity > 0)) throw new Error('equity unavailable');
  const positions = new Map((posList.items ?? []).filter((p) => Number(p.qty) > 0).map((p) => [String(p.symbol), p]));

  if (!state.picks.length || Date.now() - state.picksAt > PICK_TTL_MS) await refreshPicks();
  const meta = new Map(state.picks.map((p) => [p.symbol, p]));
  const symbols = [...new Set([...meta.keys(), ...positions.keys()])];
  const books = await fetchBooks(symbols.map((s) => meta.get(s)?.token).filter(Boolean));
  const price = new Map();
  for (const s of symbols) {
    const b = meta.get(s) && books.get(meta.get(s).token);
    if (b) {
      price.set(s, b);
      const hist = [...(state.history[s] ?? []), b.mid].slice(-36);
      state.history[s] = hist;
    }
  }
  save();

  let invested = 0;
  for (const [s, p] of positions) invested += Number(p.qty) * (price.get(s)?.mid ?? Number(p.avg_entry_price ?? 0));
  log(`equity=${equity.toFixed(2)} invested=${invested.toFixed(2)} fills=${fills} held=${positions.size} picks=${state.picks.length}`);

  const flatten = Date.now() > RACE_END - 3 * 3600e3;

  // Exits first: a binary contract that starts sliding rarely comes back,
  // and rotation is what feeds the fill gate.
  for (const [symbol, pos] of positions) {
    const b = price.get(symbol);
    const entry = state.entry[symbol];
    const entryPrice = entry?.price ?? Number(pos.avg_entry_price ?? b?.mid ?? 0);
    const heldMs = entry?.at ? Date.now() - entry.at : 0;
    const endsAt = meta.get(symbol)?.endsAt ?? entry?.endsAt ?? Infinity;
    const reason = flatten ? 'final-flatten'
      : b && b.mid <= entryPrice - STOP_DROP ? 'stop'
      : b && (b.mid >= entryPrice + TAKE_GAIN || b.mid >= 0.95) ? 'take'
      : endsAt - Date.now() < 48 * 3600e3 ? 'ending-soon'
      : heldMs > MAX_HOLD_MS ? 'max-hold'
      : null;
    if (!reason) continue;
    await order({ symbol, side: 'sell', qty: String(pos.qty) });
    delete state.entry[symbol];
    if (state.guarantee?.symbol === symbol) state.guarantee = null;
    save();
    log(`exit ${symbol} reason=${reason} entry=${entryPrice.toFixed(3)} now=${b ? b.mid.toFixed(3) : '?'}`);
    positions.delete(symbol);
    invested -= Number(pos.qty) * (b?.mid ?? entryPrice);
  }
  if (flatten) return platformFills();

  // Entries: favorites with a tight book whose price is stable or rising.
  let opened = 0;
  for (const pick of state.picks) {
    if (opened >= 2 || positions.size >= MAX_HELD) break;
    if (positions.has(pick.symbol)) continue;
    const b = price.get(pick.symbol);
    if (!b || b.mid < MIN_PRICE || b.mid > MAX_PRICE || b.spread > MAX_SPREAD) continue;
    const hist = state.history[pick.symbol] ?? [];
    if (hist.length < 4) continue; // let a few ticks prove stability first
    const avg = hist.reduce((a, x) => a + x, 0) / hist.length;
    if (b.mid < avg - 0.004 || b.mid < hist[0] - 0.01) continue;
    const room = Math.min(equity * PER_FRAC, equity * TOTAL_FRAC - invested);
    if (room < 50) break;
    await order({ symbol: pick.symbol, side: 'buy', notional: room.toFixed(2) });
    state.entry[pick.symbol] = { price: b.mid, at: Date.now(), endsAt: pick.endsAt };
    save();
    positions.set(pick.symbol, { symbol: pick.symbol, qty: room / b.mid });
    invested += room;
    opened += 1;
  }
  return platformFills();
}

// Fill guarantee: the gate needs >=10 window fills on the platform record.
// Inside the last 36 hours, if fills are still short of 12, rotate a tiny
// $200 position in the most liquid pick each tick. The spread cost is a
// few dollars; missing the gate scores valid=0.
async function fillGuarantee(fills) {
  if (fills >= 12 || Date.now() < RACE_END - 36 * 3600e3 || Date.now() > RACE_END - 3 * 3600e3) return;
  const pick = state.picks[0];
  if (!pick) return;
  const posList = await api('/v1/positions');
  const pos = (posList.items ?? []).find((p) => p.symbol === pick.symbol && Number(p.qty) > 0);
  if (pos && state.guarantee?.symbol === pick.symbol) {
    await order({ symbol: pick.symbol, side: 'sell', qty: String(pos.qty) });
    delete state.entry[pick.symbol];
    state.guarantee = null;
    save();
    log('fill-guarantee sell', pick.symbol);
  } else if (!pos) {
    const book = (await fetchBooks([pick.token])).get(pick.token);
    await order({ symbol: pick.symbol, side: 'buy', notional: '200.00' });
    // Real entry price, so the normal stop/take logic reads this leg sanely
    // if the guarantee rotation ever misses a tick.
    state.entry[pick.symbol] = { price: book?.mid ?? 0.7, at: Date.now(), endsAt: pick.endsAt };
    state.guarantee = { symbol: pick.symbol };
    save();
    log('fill-guarantee buy $200', pick.symbol);
  }
}

log(`bot tick commit8=${COMMIT8}`);
try {
  const fills = await tick();
  await fillGuarantee(fills);
  log(`tick done fills=${await platformFills()}`);
} catch (err) {
  log('tick error:', err.message);
  process.exitCode = 1;
}
