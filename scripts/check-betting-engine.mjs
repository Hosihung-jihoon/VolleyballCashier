// Self-check cho src/lib/bettingEngine.js & logic chia tiền — chạy: npm test
import assert from 'node:assert/strict';
import { calculateSettlement, createSeededRandom } from '../src/lib/bettingEngine.js';

const team = (...slots) => ({
  slots: Object.fromEntries(slots.map((s, i) => [`slot_${i + 1}`, Array.isArray(s) ? s : [s]])),
});
const ids = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
const run = (a, b, winner, bet = 5000, bets = {}) =>
  calculateSettlement({ teamA: a, teamB: b }, 'teamA_teamB', winner, bet, bets, () => 0);
const sum = (o) => Object.values(o).reduce((x, y) => x + y, 0);

const cases = [
  ['ENG-01 5v5 A thắng', run(team(...ids('a', 5)), team(...ids('b', 5)), 'teamA'),
    { a1: 5000, a2: 5000, a3: 5000, a4: 5000, a5: 5000, b1: -5000, b2: -5000, b3: -5000, b4: -5000, b5: -5000 }],
  ['ENG-02 5v6 đội 6 thắng (pot 30k đối xứng)', run(team(...ids('a', 5)), team(...ids('b', 6)), 'teamB'),
    { a1: -6000, a2: -6000, a3: -6000, a4: -6000, a5: -6000, b1: 5000, b2: 5000, b3: 5000, b4: 5000, b5: 5000, b6: 5000 }],
  ['ENG-03 5v6 đội 5 thắng (pot 30k đối xứng)', run(team(...ids('a', 5)), team(...ids('b', 6)), 'teamA'),
    { a1: 6000, a2: 6000, a3: 6000, a4: 6000, a5: 6000, b1: -5000, b2: -5000, b3: -5000, b4: -5000, b5: -5000, b6: -5000 }],
  ['ENG-04 4v6 đội 4 thắng (pot 30k: 2×8k + 2×7k)', run(team(...ids('a', 4)), team(...ids('b', 6)), 'teamA'),
    { a1: 8000, a2: 8000, a3: 7000, a4: 7000, b1: -5000, b2: -5000, b3: -5000, b4: -5000, b5: -5000, b6: -5000 }],
  ['ENG-05 4v6 đội 6 thắng (pot 30k: bên 4 thua 2×8k + 2×7k)', run(team(...ids('a', 4)), team(...ids('b', 6)), 'teamB'),
    { a1: -8000, a2: -8000, a3: -7000, a4: -7000, b1: 5000, b2: 5000, b3: 5000, b4: 5000, b5: 5000, b6: 5000 }],
  ['ENG-06 thay người, slot thắng (3k + 2k = 5k)', run(team(['a1', 'a6'], 'a2', 'a3', 'a4', 'a5'), team(...ids('b', 5)), 'teamA'),
    { a1: 3000, a6: 2000, a2: 5000, a3: 5000, a4: 5000, a5: 5000, b1: -5000, b2: -5000, b3: -5000, b4: -5000, b5: -5000 }],
  ['ENG-07 thay người, slot thua (3k + 2k = 5k đối xứng)', run(team(['a1', 'a6'], 'a2', 'a3', 'a4', 'a5'), team(...ids('b', 5)), 'teamB'),
    { a1: -3000, a6: -2000, a2: -5000, a3: -5000, a4: -5000, a5: -5000, b1: 5000, b2: 5000, b3: 5000, b4: 5000, b5: 5000 }],
  ['ENG-08 cược riêng 10k bên thắng (pot 30k)', run(team(...ids('a', 5)), team(...ids('b', 5)), 'teamA', 5000, { a1: 10000 }),
    { a1: 10000, a2: 5000, a3: 5000, a4: 5000, a5: 5000, b1: -6000, b2: -6000, b3: -6000, b4: -6000, b5: -6000 }],
  ['ENG-09 cược riêng 10k bên thua (pot 30k)', run(team(...ids('a', 5)), team(...ids('b', 5)), 'teamA', 5000, { b1: 10000 }),
    { a1: 6000, a2: 6000, a3: 6000, a4: 6000, a5: 6000, b1: -10000, b2: -5000, b3: -5000, b4: -5000, b5: -5000 }],
  ['ENG-10 1-on-1 20k, A thắng', run(team(...ids('a', 5)), team(...ids('b', 5)), 'teamA', 5000, { a1: { amount: 20000, targetPlayerId: 'b1' } }),
    { a1: 20000, b1: -20000, a2: 5000, a3: 5000, a4: 5000, a5: 5000, b2: -5000, b3: -5000, b4: -5000, b5: -5000 }],
  ['ENG-11 1-on-1 20k, B thắng', run(team(...ids('a', 5)), team(...ids('b', 5)), 'teamB', 5000, { a1: { amount: 20000, targetPlayerId: 'b1' } }),
    { a1: -20000, b1: 20000, a2: -5000, a3: -5000, a4: -5000, a5: -5000, b2: 5000, b3: 5000, b4: 5000, b5: 5000 }],
  ['ENG-12 cược chung 0đ', run(team('a1'), team('b1'), 'teamA', 0), { a1: 0, b1: 0 }],
  ['ENG-13 cược riêng dạng chuỗi "8000" (pot 13k)', run(team('a1', 'a2'), team('b1', 'b2'), 'teamA', 5000, { b1: '8000' }),
    { a1: 7000, a2: 6000, b1: -8000, b2: -5000 }],
  ['ENG-14 3 đội, A_C, 1v2, C thắng (pot 10k)',
    calculateSettlement({ teamA: team('a1'), teamB: team('b1'), teamC: team('c1', 'c2') }, 'teamA_teamC', 'teamC', 5000, {}, () => 0),
    { a1: -10000, c1: 5000, c2: 5000 }],
  ['ENG-15 chữ ký cũ + matchup "A_B"', calculateSettlement(team('a1', 'a2'), team('b1', 'b2'), team('c1'), 'A_B', 'teamA', 5000),
    { a1: 5000, a2: 5000, b1: -5000, b2: -5000 }],
  ['ENG-16 4v5 gánh 2 suất (10k), A thắng tròn 25k',
    run(team('a1', 'a2', 'a3', 'a4'), team(...ids('b', 5)), 'teamA', 5000, { a1: 10000 }),
    { b1: -5000, b2: -5000, b3: -5000, b4: -5000, b5: -5000, a1: 10000, a2: 5000, a3: 5000, a4: 5000 }],
  ['ENG-17 4v5 gánh 2 suất (10k), B thắng tròn 25k',
    run(team('a1', 'a2', 'a3', 'a4'), team(...ids('b', 5)), 'teamB', 5000, { a1: 10000 }),
    { a1: -10000, a2: -5000, a3: -5000, a4: -5000, b1: 5000, b2: 5000, b3: 5000, b4: 5000, b5: 5000 }],
  ['ENG-19 2v1 B1 cược 10k chọn A1: A thắng -> A1 5k, A2 5k, B1 -10k',
    run(team('a1', 'a2'), team('b1'), 'teamA', 5000, { b1: { amount: 10000, targetPlayerId: 'a1' } }),
    { b1: -10000, a1: 5000, a2: 5000 }],
  ['ENG-20 2v1 B1 cược 10k chọn A1: B thắng -> A1 -5k, A2 -5k, B1 10k',
    run(team('a1', 'a2'), team('b1'), 'teamB', 5000, { b1: { amount: 10000, targetPlayerId: 'a1' } }),
    { a1: -5000, a2: -5000, b1: 10000 }],
  ['ENG-21 4v5 không lệch kèo: A thắng nhận 7k, 6k, 6k, 6k',
    run(team('a1', 'a2', 'a3', 'a4'), team(...ids('b', 5)), 'teamA', 5000, {}),
    { a1: 7000, a2: 6000, a3: 6000, a4: 6000, b1: -5000, b2: -5000, b3: -5000, b4: -5000, b5: -5000 }],
  ['ENG-22 4v5 không lệch kèo: B thắng, A trả 7k, 6k, 6k, 6k',
    run(team('a1', 'a2', 'a3', 'a4'), team(...ids('b', 5)), 'teamB', 5000, {}),
    { a1: -7000, a2: -6000, a3: -6000, a4: -6000, b1: 5000, b2: 5000, b3: 5000, b4: 5000, b5: 5000 }],
  ['ENG-24 Kèo kèm nhiều đối thủ cộng thêm trên kèo chung: A1 kèm B1 10k + B2 15k, A thắng',
    run(team('a1', 'a2'), team('b1', 'b2'), 'teamA', 5000, { a1: { sideOpponents: { b1: 10000, b2: 15000 } } }),
    { a1: 30000, a2: 5000, b1: -15000, b2: -20000 }],
  ['ENG-25 Kèo kèm nhiều đối thủ cộng thêm trên kèo chung: B thắng',
    run(team('a1', 'a2'), team('b1', 'b2'), 'teamB', 5000, { a1: { sideOpponents: { b1: 10000, b2: 15000 } } }),
    { a1: -30000, a2: -5000, b1: 15000, b2: 20000 }],
  ['ENG-26 Kết hợp poolAmount (gánh 10k) + kèm nhiều đối thủ (B1 10k, B2 5k), A thắng',
    run(team('a1', 'a2'), team('b1', 'b2', 'b3'), 'teamA', 5000, { a1: { poolAmount: 10000, sideOpponents: { b1: 10000, b2: 5000 } } }),
    { a1: 25000, a2: 5000, b1: -15000, b2: -10000, b3: -5000 }],
  ['ENG-27 Chống tính trùng 2 chiều khi cả A1 và B1 cùng khai báo kèo kèm nhau',
    run(team('a1', 'a2'), team('b1', 'b2'), 'teamA', 5000, {
      a1: { sideOpponents: { b1: 10000 } },
      b1: { sideOpponents: { a1: 10000 } },
    }),
    { a1: 15000, a2: 5000, b1: -15000, b2: -5000 }],
  ['ENG-28 Bỏ qua đối thủ đang nghỉ hoặc cùng đội trong sideOpponents',
    calculateSettlement(
      { teamA: team('a1', 'a2'), teamB: team('b1', 'b2'), teamC: team('c1') },
      'teamA_teamB',
      'teamA',
      5000,
      { a1: { sideOpponents: { b1: 10000, a2: 20000, c1: 30000 } } },
      () => 0
    ),
    { a1: 15000, a2: 5000, b1: -15000, b2: -5000 }],
];

for (const [name, result, expected] of cases) {
  assert.deepEqual(result.balanceChanges, expected, name);
  assert.equal(sum(result.balanceChanges), 0, `${name}: tổng phải = 0 (zero-sum)`);
}

// ENG-18: Kiểm tra logic làm tròn lên tiền sân
const courtFeeTotal = 200000;
const totalPlayers = 17;
const perPlayerShare = Math.ceil((courtFeeTotal / totalPlayers) / 1000) * 1000;
const totalCollected = perPlayerShare * totalPlayers;
const surplus = totalCollected - courtFeeTotal;
assert.equal(perPlayerShare, 12000, 'ENG-18: 200k / 17 mỗi người 12.000đ');
assert.equal(totalCollected, 204000, 'ENG-18: Tổng thu 204.000đ');
assert.equal(surplus, 4000, 'ENG-18: Thừa 4.000đ');

// ENG-23: Kiểm tra phân bổ ngẫu nhiên 7k trên kèo 4v5 (luôn 3×6k + 1×7k, đội 5 luôn ±5k)
{
  const seenWinner4 = new Set();
  const seenLoser4 = new Set();
  const team4 = team('a1', 'a2', 'a3', 'a4');
  const team5 = team(...ids('b', 5));
  for (let i = 0; i < 100; i++) {
    const resA = calculateSettlement({ teamA: team4, teamB: team5 }, 'teamA_teamB', 'teamA', 5000, {}).balanceChanges;
    assert.equal(sum(resA), 0, 'ENG-23a: zero-sum');
    assert.deepEqual([resA.a1, resA.a2, resA.a3, resA.a4].sort((x, y) => x - y), [6000, 6000, 6000, 7000], 'ENG-23a: 3 người 6k, 1 người 7k');
    assert.deepEqual([resA.b1, resA.b2, resA.b3, resA.b4, resA.b5], [-5000, -5000, -5000, -5000, -5000], 'ENG-23a: đội 5 trả 5k');
    seenWinner4.add(['a1', 'a2', 'a3', 'a4'].find(k => resA[k] === 7000));

    const resB = calculateSettlement({ teamA: team4, teamB: team5 }, 'teamA_teamB', 'teamB', 5000, {}).balanceChanges;
    assert.equal(sum(resB), 0, 'ENG-23b: zero-sum');
    assert.deepEqual([resB.a1, resB.a2, resB.a3, resB.a4].sort((x, y) => x - y), [-7000, -6000, -6000, -6000], 'ENG-23b: 3 người -6k, 1 người -7k');
    assert.deepEqual([resB.b1, resB.b2, resB.b3, resB.b4, resB.b5], [5000, 5000, 5000, 5000, 5000], 'ENG-23b: đội 5 nhận 5k');
    seenLoser4.add(['a1', 'a2', 'a3', 'a4'].find(k => resB[k] === -7000));
  }
  assert.equal(seenWinner4.size, 4, 'ENG-23a: cả 4 người đều có cơ hội nhận 7k');
  assert.equal(seenLoser4.size, 4, 'ENG-23b: cả 4 người đều có cơ hội chịu 7k');
}

// ENG-29: createSeededRandom đối xứng (cùng potSeed thì người 7k lúc thắng và lúc thua là cùng 1 người)
{
  const team4 = team('a1', 'a2', 'a3', 'a4');
  const team5 = team(...ids('b', 5));
  const seenSeeded = new Set();
  for (let seed = 1001; seed <= 1100; seed++) {
    const winA = calculateSettlement({ teamA: team4, teamB: team5 }, 'teamA_teamB', 'teamA', 5000, {}, createSeededRandom(seed)).balanceChanges;
    const winB = calculateSettlement({ teamA: team4, teamB: team5 }, 'teamA_teamB', 'teamB', 5000, {}, createSeededRandom(seed)).balanceChanges;
    for (const pid of Object.keys(winA)) {
      assert.equal(winA[pid], -winB[pid], `ENG-29 seed=${seed} ${pid}: thắng và thua phải đối xứng 100%`);
    }
    seenSeeded.add(['a1', 'a2', 'a3', 'a4'].find(k => winA[k] === 7000));
  }
  assert.equal(seenSeeded.size, 4, 'ENG-29: nhiều seed khác nhau chia đều cơ hội 7k cho cả 4 người');
}

console.log(`OK ${cases.length + 3} cases`);
