// Checks the bill math and the share-link format in logic.js. Run with: npm test
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const src = await readFile(new URL('./logic.js', import.meta.url), 'utf8');
const names = ['parseAmount', 'formatCents', 'computeBalances', 'settleUp', 'encodeBill', 'decodeBill', 'toBill', 'fromBill'];
const L = new Function(`${src}\n;return { ${names.join(', ')} };`)();

let idSeq = 0;
const newId = () => 'id' + ++idSeq;

function people(...list) {
  return list.map((name) => ({ id: newId(), name }));
}
function bill(ps, rows) {
  return rows.map(([payer, cents, shares]) => ({
    payer: ps[payer].id,
    cents,
    shares: shares == null ? null : shares.map((i) => ps[i].id)
  }));
}
function totalBy(payments, key) {
  const out = {};
  for (const p of payments) out[p[key]] = (out[p[key]] || 0) + p.cents;
  return out;
}

const tests = [];
function test(name, fn) { tests.push([name, fn]); }

test('parseAmount handles cents, dollar signs and bad input', () => {
  assert.equal(L.parseAmount('12.50'), 1250);
  assert.equal(L.parseAmount('12.5'), 1250);
  assert.equal(L.parseAmount('12'), 1200);
  assert.equal(L.parseAmount('$12.50'), 1250);
  assert.equal(L.parseAmount(' 12,50 '), 1250);
  assert.equal(L.parseAmount('0.01'), 1);
  assert.equal(L.parseAmount('0.1'), 10);
  assert.equal(L.parseAmount('0'), null);
  assert.equal(L.parseAmount('0.00'), null);
  assert.equal(L.parseAmount('-5'), null);
  assert.equal(L.parseAmount('1.234'), null);
  assert.equal(L.parseAmount('abc'), null);
  assert.equal(L.parseAmount(''), null);
  assert.equal(L.parseAmount('1,000'), null);
});

test('formatCents shows dollars and cents', () => {
  assert.equal(L.formatCents(1250), '$12.50');
  assert.equal(L.formatCents(5), '$0.05');
  assert.equal(L.formatCents(100000), '$1,000.00');
  assert.equal(L.formatCents(-333), '-$3.33');
});

test('three people, one pays for everyone', () => {
  const ps = people('Alex', 'Sam', 'Jo');
  const { payments, balances } = L.settleUp(ps, bill(ps, [[0, 3000, null]]));
  assert.deepEqual(payments, [
    { from: 'Sam', to: 'Alex', cents: 1000 },
    { from: 'Jo', to: 'Alex', cents: 1000 }
  ]);
  assert.equal(totalBy(balances, 'name').Alex, 2000);
  assert.equal(totalBy(balances, 'name').Sam, -1000);
  assert.equal(totalBy(balances, 'name').Jo, -1000);
});

test('$10.00 among three people keeps the extra cent exact', () => {
  const ps = people('Alex', 'Sam', 'Jo');
  const { payments, balances } = L.settleUp(ps, bill(ps, [[0, 1000, null]]));
  // Alex paid 1000 and owes 334. Sam and Jo owe 333 each.
  assert.equal(totalBy(balances, 'name').Alex, 666);
  assert.deepEqual(payments, [
    { from: 'Sam', to: 'Alex', cents: 333 },
    { from: 'Jo', to: 'Alex', cents: 333 }
  ]);
  assert.equal(payments.reduce((s, p) => s + p.cents, 0), 666);
});

test('someone paid more than their share, plus a shared side expense', () => {
  const ps = people('Alex', 'Sam', 'Jo');
  const ex = bill(ps, [
    [0, 5000, null],      // Alex pays $50 dinner for all
    [1, 1200, [1, 2]]     // Sam pays $12 coffee for Sam and Jo
  ]);
  const { payments, balances } = L.settleUp(ps, ex);
  // Sam paid $50 + $12 and owes $16.67 + $6.00, so Sam owes $10.67. Jo owes $22.66.
  assert.deepEqual(payments, [
    { from: 'Sam', to: 'Alex', cents: 1067 },
    { from: 'Jo', to: 'Alex', cents: 2266 }
  ]);
  const b = totalBy(balances, 'name');
  assert.deepEqual(b, { Alex: 3333, Sam: -1067, Jo: -2266 });
  assert.equal(payments.reduce((s, p) => s + p.cents, 0), 3333);
});

test('one expense is not shared by the payer', () => {
  const ps = people('Alex', 'Sam');
  const { payments } = L.settleUp(ps, bill(ps, [[0, 2000, [1]]]));
  assert.deepEqual(payments, [{ from: 'Sam', to: 'Alex', cents: 2000 }]);
});

test('uses the smallest number of payments (3, not 4)', () => {
  const ps = people('A', 'B', 'C', 'D', 'E');
  const ex = bill(ps, [
    [3, 300, [0]], // D pays $3 for A
    [4, 300, [0]], // E pays $3 for A
    [2, 400, [1]]  // C pays $4 for B
  ]);
  // Balances: A -600, B -400, C +400, D +300, E +300.
  const { payments, balances } = L.settleUp(ps, ex);
  assert.deepEqual(totalBy(balances, 'name'), { A: -600, B: -400, C: 400, D: 300, E: 300 });
  assert.deepEqual(payments, [
    { from: 'A', to: 'D', cents: 300 },
    { from: 'A', to: 'E', cents: 300 },
    { from: 'B', to: 'C', cents: 400 }
  ]);
});

test('single payer for themselves needs no payment', () => {
  const ps = people('Alex');
  const { payments } = L.settleUp(ps, bill(ps, [[0, 1250, null]]));
  assert.deepEqual(payments, []);
});

test('share link round-trips a bill', async () => {
  const ps = people('Alex', 'Sam', 'Jo', 'Kim');
  const ex = bill(ps, [
    [0, 5000, null],
    [1, 1200, [1, 2]],
    [3, 999, [0, 3]]
  ]);
  const original = L.toBill(ps, ex);
  const payload = await L.encodeBill(original);
  assert.ok(payload.startsWith('g') || payload.startsWith('j'));
  const decoded = await L.decodeBill(payload);
  assert.deepEqual(decoded, original);
  const restored = L.fromBill(decoded, newId);
  assert.deepEqual(L.toBill(restored.people, restored.expenses), original);
  const again = L.settleUp(restored.people, restored.expenses);
  assert.deepEqual(again, L.settleUp(ps, ex));
});

test('bad or tampered links are rejected', async () => {
  await assert.rejects(() => L.decodeBill('gAAAA'));
  await assert.rejects(() => L.decodeBill('x123'));
  await assert.rejects(() => L.decodeBill(''));
  assert.throws(() => L.fromBill({ p: ['A', 'B'], e: [[5, 100, null]] }, newId));
  assert.throws(() => L.fromBill({ p: ['A', 'B'], e: [[0, 12.5, null]] }, newId));
  assert.throws(() => L.fromBill({ p: ['A', 'a'], e: [] }, newId));
  assert.throws(() => L.fromBill({ p: ['A', 'B'], e: [[0, 100, []]] }, newId));
  assert.throws(() => L.fromBill({ p: ['A', 'B'], e: [[0, 100, [7]]] }, newId));
  assert.throws(() => L.fromBill({ p: ['A', 'B'], e: [0, 100, null] }, newId));
});

test('random bills always settle to zero with no wasted cents', () => {
  let seed = 42;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let round = 0; round < 300; round++) {
    const count = 1 + rnd(8);
    const ps = people(...Array.from({ length: count }, (_, i) => 'P' + i));
    const ex = [];
    for (let i = 0, n = rnd(8); i < n; i++) {
      const payer = rnd(count);
      const cents = 1 + rnd(20000);
      let shares = null;
      if (rnd(2) === 0) {
        const picked = ps.map((_, j) => j).filter(() => rnd(2) === 0);
        if (picked.length) shares = picked;
      }
      ex.push({ payer: ps[payer].id, cents, shares: shares && shares.map((j) => ps[j].id) });
    }
    const { payments, balances } = L.settleUp(ps, ex);
    const net = new Map(balances.map((b) => [b.name, b.cents]));
    assert.equal([...net.values()].reduce((a, b) => a + b, 0), 0, 'balances must sum to zero');
    for (const p of payments) {
      assert.ok(Number.isInteger(p.cents) && p.cents > 0, 'payments are whole positive cents');
      assert.notEqual(p.from, p.to, 'no self payments');
      net.set(p.from, net.get(p.from) + p.cents);
      net.set(p.to, net.get(p.to) - p.cents);
    }
    for (const [name, cents] of net) assert.equal(cents, 0, 'every balance clears: ' + name);
    assert.ok(payments.length <= Math.max(0, count - 1), 'at most n - 1 payments');
  }
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log('ok - ' + name);
  } catch (err) {
    failed++;
    console.error('FAIL - ' + name);
    console.error(err.message);
  }
}
console.log(failed ? `${failed} of ${tests.length} tests failed` : `all ${tests.length} tests passed`);
process.exitCode = failed ? 1 : 0;
