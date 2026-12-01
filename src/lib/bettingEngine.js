// lib/bettingEngine.js
export const createSeededRandom = (seed) => {
  let state = (Number(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const distributePot = (entries, pot, randomFn) => {
  if (pot <= 0 || entries.length === 0) {
    return Object.fromEntries(entries.map(e => [e.pid, 0]));
  }
  const totalWeight = entries.reduce((sum, e) => sum + e.weight, 0);
  if (totalWeight <= 0) {
    return Object.fromEntries(entries.map(e => [e.pid, 0]));
  }

  let baseSum = 0;
  const items = entries.map(e => {
    const exact = pot * (e.weight / totalWeight);
    const base = Math.floor(exact / 1000) * 1000;
    baseSum += base;
    return {
      pid: e.pid,
      base,
      frac: exact - base,
      rand: randomFn(),
    };
  });

  const remainingUnits = Math.round((pot - baseSum) / 1000);
  const ranked = [...items].sort((a, b) => {
    const fracDiff = b.frac - a.frac;
    if (Math.abs(fracDiff) >= 1e-6) return fracDiff;
    return b.rand - a.rand;
  });

  const shares = {};
  items.forEach(item => {
    shares[item.pid] = (shares[item.pid] || 0) + item.base;
  });
  for (let i = 0; i < remainingUnits && i < ranked.length; i++) {
    shares[ranked[i].pid] += 1000;
  }
  return shares;
};

export const calculateSettlement = (firstArg, ...args) => {
  let teamsMap = {};
  let matchup, winner, betAmount, playerBets, randomFn = Math.random;

  // Dynamically determine signature based on arguments
  if (firstArg && typeof firstArg === 'object' && !firstArg.slots) {
    // New signature: calculateSettlement(teamsMap, matchup, winner, betAmount, playerBets, randomFn)
    teamsMap = firstArg;
    [matchup, winner, betAmount, playerBets = {}, randomFn = Math.random] = args;
  } else {
    // Old signature: calculateSettlement(teamA, teamB, teamC, matchup, winner, betAmount, playerBets, randomFn)
    const [teamB, teamC, matchupVal, winnerVal, betAmountVal, playerBetsVal = {}, randomFnVal = Math.random] = args;
    teamsMap = {
      teamA: firstArg,
      teamB: teamB,
      teamC: teamC,
    };
    matchup = matchupVal;
    winner = winnerVal;
    betAmount = betAmountVal;
    playerBets = playerBetsVal;
    randomFn = randomFnVal;
  }

  // Parse matchup dynamically
  let playingKeys;
  if (matchup === 'A_B') playingKeys = ['teamA', 'teamB'];
  else if (matchup === 'B_C') playingKeys = ['teamB', 'teamC'];
  else if (matchup === 'A_C') playingKeys = ['teamA', 'teamC'];
  else if (typeof matchup === 'string') playingKeys = matchup.split('_');
  else playingKeys = [];

  const winnerKey = winner; 
  const loserKey = playingKeys.find(k => k !== winnerKey) || playingKeys[1];
  
  const winningTeam = teamsMap[winnerKey];
  const losingTeam = teamsMap[loserKey];

  const winningSlots = Object.values(winningTeam?.slots || {});
  const losingSlots = Object.values(losingTeam?.slots || {});

  let totalCollected = 0;
  const balanceChanges = {};

  const isMultiSideBet = (val) =>
    Boolean(val && typeof val === 'object' && ('poolAmount' in val || 'sideOpponents' in val));

  const getPoolBetAmount = (rawBet, defaultBet) => {
    if (rawBet === null || rawBet === undefined || rawBet === '') return defaultBet;
    if (typeof rawBet === 'number') return rawBet;
    if (typeof rawBet === 'string') return Number(rawBet) || 0;
    if (isMultiSideBet(rawBet)) {
      return rawBet.poolAmount !== undefined && rawBet.poolAmount !== null && rawBet.poolAmount !== ''
        ? (Number(rawBet.poolAmount) || 0)
        : defaultBet;
    }
    return Number(rawBet.amount) || 0;
  };

  const getBetInfo = (val) => {
    if (isMultiSideBet(val)) return null;
    if (val && typeof val === 'object') {
      return {
        amount: Number(val.amount) || 0,
        targetPlayerId: val.targetPlayerId || null
      };
    }
    if (typeof val === 'number') {
      return { amount: val, targetPlayerId: null };
    }
    if (typeof val === 'string') {
      return { amount: Number(val) || 0, targetPlayerId: null };
    }
    return null;
  };

  const settledDirectPairs = new Set();
  const directBets = {}; // pid -> { amount, targetPlayerId }
  const hasDirectBet = {}; // pid -> boolean
  
  const allPlayingPids = [];
  winningSlots.forEach(slot => slot.forEach(pid => allPlayingPids.push(pid)));
  losingSlots.forEach(slot => slot.forEach(pid => allPlayingPids.push(pid)));

  allPlayingPids.forEach(pid => {
    const rawBet = playerBets && playerBets[pid];
    const betInfo = getBetInfo(rawBet);
    if (betInfo && betInfo.targetPlayerId && allPlayingPids.includes(betInfo.targetPlayerId)) {
      directBets[pid] = betInfo;
      hasDirectBet[pid] = true;
      hasDirectBet[betInfo.targetPlayerId] = true;
    }
  });

  // ponytail: if direct bets starve one team's active pool while the other has active pool players,
  // release those direct bets to pool bets so remaining teammates are not left with 0 payout
  const winningActiveCount = winningSlots.flat().filter(pid => !hasDirectBet[pid]).length;
  const losingActiveCount = losingSlots.flat().filter(pid => !hasDirectBet[pid]).length;

  if ((winningActiveCount === 0 && losingActiveCount > 0) || (losingActiveCount === 0 && winningActiveCount > 0)) {
    Object.keys(directBets).forEach(pid => {
      delete hasDirectBet[pid];
      if (directBets[pid].targetPlayerId) {
        delete hasDirectBet[directBets[pid].targetPlayerId];
      }
      delete directBets[pid];
    });
  }

  // Settle direct bets first
  allPlayingPids.forEach(pid => {
    if (directBets[pid]) {
      const { amount, targetPlayerId } = directBets[pid];
      const pairKey = [pid, targetPlayerId].sort().join('_');
      if (!settledDirectPairs.has(pairKey)) {
        settledDirectPairs.add(pairKey);
        
        const isPidWinner = winningSlots.some(slot => slot.includes(pid));
        const isTargetWinner = winningSlots.some(slot => slot.includes(targetPlayerId));
        
        if (isPidWinner && !isTargetWinner) {
          balanceChanges[pid] = (balanceChanges[pid] || 0) + amount;
          balanceChanges[targetPlayerId] = (balanceChanges[targetPlayerId] || 0) - amount;
        } else if (!isPidWinner && isTargetWinner) {
          balanceChanges[pid] = (balanceChanges[pid] || 0) - amount;
          balanceChanges[targetPlayerId] = (balanceChanges[targetPlayerId] || 0) + amount;
        }
      }
    }
  });

  // 1-4. Chia Pot đối xứng theo thứ tự cặp đấu cố định (không tính kèo lệch)
  const leftKey = playingKeys[0];
  const rightKey = playingKeys[1];

  const collectEntries = (slots) => {
    const list = [];
    slots.forEach(slot => {
      const activeSlotPids = slot.filter(pid => !hasDirectBet[pid]);
      if (activeSlotPids.length === 0) return;
      activeSlotPids.forEach(pid => {
        const pBet = getPoolBetAmount(playerBets && playerBets[pid], betAmount);
        list.push({ pid, weight: pBet / activeSlotPids.length });
      });
    });
    return list;
  };

  const leftSlots = Object.values(teamsMap[leftKey]?.slots || {});
  const rightSlots = Object.values(teamsMap[rightKey]?.slots || {});
  const leftEntries = collectEntries(leftSlots);
  const rightEntries = collectEntries(rightSlots);

  const leftExpected = leftEntries.reduce((sum, e) => sum + e.weight, 0);
  const rightExpected = rightEntries.reduce((sum, e) => sum + e.weight, 0);
  const rawPot = (leftEntries.length > 0 && rightEntries.length > 0)
    ? Math.max(leftExpected, rightExpected)
    : 0;
  const pot = rawPot > 0 ? Math.ceil(rawPot / 1000) * 1000 : 0;
  totalCollected = pot;

  const leftShares = distributePot(leftEntries, pot, randomFn);
  const rightShares = distributePot(rightEntries, pot, randomFn);

  const leftSign = leftKey === winnerKey ? 1 : -1;
  leftEntries.forEach(({ pid }) => {
    balanceChanges[pid] = (balanceChanges[pid] || 0) + leftSign * (leftShares[pid] || 0);
  });

  const rightSign = rightKey === winnerKey ? 1 : -1;
  rightEntries.forEach(({ pid }) => {
    balanceChanges[pid] = (balanceChanges[pid] || 0) + rightSign * (rightShares[pid] || 0);
  });

  // 5. Kèo kèm riêng nhiều đối thủ (cộng thêm trên kèo chung)
  const winningPidSet = new Set(winningSlots.flat());
  const losingPidSet = new Set(losingSlots.flat());
  const settledSidePairs = new Set();

  allPlayingPids.forEach(pid => {
    const rawBet = playerBets && playerBets[pid];
    if (!isMultiSideBet(rawBet) || !rawBet.sideOpponents || typeof rawBet.sideOpponents !== 'object') {
      return;
    }

    Object.entries(rawBet.sideOpponents).forEach(([oppId, rawAmt]) => {
      const amt = Number(rawAmt) || 0;
      if (amt <= 0) return;
      const pidWon = winningPidSet.has(pid);
      const oppWon = winningPidSet.has(oppId);
      const oppPlaying = oppWon || losingPidSet.has(oppId);
      if (!oppPlaying || pidWon === oppWon) return;

      const pairKey = [pid, oppId].sort().join('_');
      if (settledSidePairs.has(pairKey)) return;
      settledSidePairs.add(pairKey);

      if (pidWon) {
        balanceChanges[pid] = (balanceChanges[pid] || 0) + amt;
        balanceChanges[oppId] = (balanceChanges[oppId] || 0) - amt;
      } else {
        balanceChanges[pid] = (balanceChanges[pid] || 0) - amt;
        balanceChanges[oppId] = (balanceChanges[oppId] || 0) + amt;
      }
    });
  });

  return { balanceChanges, fundAddition: 0, totalCollected };
};