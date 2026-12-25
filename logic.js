// Bill Split logic: whole-cent math, settlement, and the share-link format.
// Pure functions only. Loaded before app.js and checked by test.mjs.

var MAX_CENTS = 999999999;

// Parse "12", "12.5", "$12.50" or "12,50" into whole cents. Returns null if invalid.
function parseAmount(text) {
  var m = String(text).trim().match(/^\$?\s*(\d+)(?:[.,](\d{0,2}))?$/);
  if (!m) return null;
  var cents = Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_CENTS) return null;
  return cents;
}

function formatCents(cents) {
  var sign = cents < 0 ? '-' : '';
  var abs = Math.abs(cents);
  return sign + '$' + Math.floor(abs / 100).toLocaleString('en-US') + '.' + String(abs % 100).padStart(2, '0');
}

// Positive balance = this person is owed money. Negative = this person owes money.
// Every expense is split equally; leftover cents go to the first people in the share list.
function computeBalances(people, expenses) {
  var ids = people.map(function (p) { return p.id; });
  var known = new Set(ids);
  var bal = new Map(ids.map(function (id) { return [id, 0]; }));
  for (var i = 0; i < expenses.length; i++) {
    var e = expenses[i];
    if (!known.has(e.payer) || !Number.isInteger(e.cents) || e.cents <= 0) continue;
    var parts = e.shares == null ? ids : e.shares.filter(function (id) { return known.has(id); });
    parts = Array.from(new Set(parts));
    if (parts.length === 0) continue;
    bal.set(e.payer, bal.get(e.payer) + e.cents);
    var base = Math.floor(e.cents / parts.length);
    var extra = e.cents % parts.length;
    for (var j = 0; j < parts.length; j++) {
      bal.set(parts[j], bal.get(parts[j]) - base - (j < extra ? 1 : 0));
    }
  }
  return bal;
}

// Pay each debtor from the largest creditor until every balance in the group is zero.
// The group must sum to zero. A group of m people settles in at most m - 1 payments.
function payWithin(group, payments) {
  var debtors = group.filter(function (p) { return p.cents < 0; })
    .map(function (p) { return { name: p.name, order: p.order, cents: -p.cents }; })
    .sort(function (a, b) { return b.cents - a.cents || a.order - b.order; });
  var creditors = group.filter(function (p) { return p.cents > 0; })
    .map(function (p) { return { name: p.name, order: p.order, cents: p.cents }; })
    .sort(function (a, b) { return b.cents - a.cents || a.order - b.order; });
  var i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    var d = debtors[i], c = creditors[j];
    var amt = Math.min(d.cents, c.cents);
    if (amt > 0) payments.push({ from: d.name, to: c.name, cents: amt, fromOrder: d.order, toOrder: c.order });
    d.cents -= amt;
    c.cents -= amt;
    if (d.cents === 0) i++;
    if (c.cents === 0) j++;
  }
}

// Split people with nonzero balances into as many zero-sum groups as possible.
// With k people and g groups, k - g payments are needed, and no settlement can use fewer.
// Returns null when there are too many people for the exact search.
function zeroSumGroups(ps) {
  var k = ps.length;
  var full = (1 << k) - 1;
  var sums = new Float64Array(full + 1);
  for (var mask = 1; mask <= full; mask++) {
    var bit = mask & -mask;
    sums[mask] = sums[mask ^ bit] + ps[31 - Math.clz32(bit)].cents;
  }
  var dp = new Int16Array(full + 1).fill(-1);
  dp[0] = 0;
  for (mask = 1; mask <= full; mask++) {
    if (sums[mask] !== 0) continue;
    var low = mask & -mask;
    var best = -1;
    for (var sub = mask; sub; sub = (sub - 1) & mask) {
      if (!(sub & low) || sums[sub] !== 0) continue;
      var rest = dp[mask ^ sub];
      if (rest >= 0 && rest + 1 > best) best = rest + 1;
    }
    dp[mask] = best;
  }
  if (dp[full] < 0) return null;
  var groups = [];
  var left = full;
  while (left) {
    var lb = left & -left;
    for (var s = left; s; s = (s - 1) & left) {
      if (!(s & lb) || sums[s] !== 0) continue;
      if (dp[left ^ s] === dp[left] - 1) {
        var g = [];
        for (var i = 0; i < k; i++) if (s & (1 << i)) g.push(ps[i]);
        groups.push(g);
        left ^= s;
        break;
      }
    }
  }
  return groups;
}

// Return the smallest set of payments that settles the bill.
function settleUp(people, expenses) {
  var bal = computeBalances(people, expenses);
  var active = [];
  people.forEach(function (p, i) {
    var cents = bal.get(p.id);
    if (cents !== 0) active.push({ name: p.name, cents: cents, order: i });
  });
  var groups = active.length > 0 && active.length <= 14 ? zeroSumGroups(active) : null;
  var payments = [];
  if (groups) {
    groups.forEach(function (g) { payWithin(g, payments); });
  } else if (active.length > 0) {
    payWithin(active, payments);
  }
  payments.sort(function (a, b) { return a.fromOrder - b.fromOrder || a.toOrder - b.toOrder; });
  return {
    payments: payments.map(function (p) { return { from: p.from, to: p.to, cents: p.cents }; }),
    balances: people.map(function (p) { return { name: p.name, cents: bal.get(p.id) }; })
  };
}

function b64urlEncode(bytes) {
  var s = '';
  for (var i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error('Bad link');
  var bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  var out = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Bill: { p: [name...], e: [[payerIndex, cents, shareIndexes | null]...] }
// Payload: "g" + base64url(gzip(json)) when the browser can gzip, else "j" + base64url(json).
async function encodeBill(bill) {
  var bytes = new TextEncoder().encode(JSON.stringify(bill));
  if (typeof CompressionStream === 'function') {
    try {
      var gz = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
      return 'g' + b64urlEncode(gz);
    } catch (err) {
      // Fall back to plain JSON below.
    }
  }
  return 'j' + b64urlEncode(bytes);
}

async function decodeBill(payload) {
  if (typeof payload !== 'string' || payload.length < 2 || payload.length > 20000) throw new Error('Bad link');
  var kind = payload[0];
  var bytes = b64urlDecode(payload.slice(1));
  if (kind === 'g') {
    if (typeof DecompressionStream !== 'function') throw new Error('Bad link');
    bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  } else if (kind !== 'j') {
    throw new Error('Bad link');
  }
  var bill = JSON.parse(new TextDecoder().decode(bytes));
  if (!bill || typeof bill !== 'object' || !Array.isArray(bill.p) || !Array.isArray(bill.e)) throw new Error('Bad bill');
  return bill;
}

function toBill(people, expenses) {
  var idx = new Map(people.map(function (p, i) { return [p.id, i]; }));
  return {
    p: people.map(function (p) { return p.name; }),
    e: expenses.map(function (e) {
      var shares = e.shares == null ? null : e.shares.map(function (id) { return idx.get(id); }).filter(function (i) { return i !== undefined; });
      return [idx.get(e.payer), e.cents, shares];
    })
  };
}

function fromBill(bill, newId) {
  if (!bill || typeof bill !== 'object' || !Array.isArray(bill.p) || !Array.isArray(bill.e)) throw new Error('Bad bill');
  if (bill.p.length > 60 || bill.e.length > 1000) throw new Error('Bill is too big');
  var people = [];
  var seen = new Set();
  for (var i = 0; i < bill.p.length; i++) {
    var raw = bill.p[i];
    if (typeof raw !== 'string') throw new Error('Bad name');
    var name = raw.trim().replace(/\s+/g, ' ').slice(0, 24);
    if (!name || seen.has(name.toLowerCase())) throw new Error('Bad name');
    seen.add(name.toLowerCase());
    people.push({ id: newId(), name: name });
  }
  var expenses = [];
  for (var j = 0; j < bill.e.length; j++) {
    var item = bill.e[j];
    if (!Array.isArray(item) || item.length !== 3) throw new Error('Bad expense');
    var payer = item[0], cents = item[1], shares = item[2];
    if (!Number.isInteger(payer) || payer < 0 || payer >= people.length) throw new Error('Bad payer');
    if (!Number.isInteger(cents) || cents <= 0 || cents > MAX_CENTS) throw new Error('Bad amount');
    var shareIds = null;
    if (shares !== null) {
      if (!Array.isArray(shares) || shares.length === 0 || shares.length > people.length) throw new Error('Bad shares');
      shareIds = [];
      for (var s = 0; s < shares.length; s++) {
        var si = shares[s];
        if (!Number.isInteger(si) || si < 0 || si >= people.length) throw new Error('Bad shares');
        if (shareIds.indexOf(people[si].id) === -1) shareIds.push(people[si].id);
      }
    }
    expenses.push({ id: newId(), payer: people[payer].id, cents: cents, shares: shareIds });
  }
  return { people: people, expenses: expenses };
}
