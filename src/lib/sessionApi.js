import AsyncStorage from '@react-native-async-storage/async-storage';
import { calculateSettlement, createSeededRandom } from './bettingEngine';

const generatePotSeed = () => Math.floor(Math.random() * 1e9) + 1;
const getSetRandomFn = (setData) => (setData?.potSeed != null ? createSeededRandom(setData.potSeed) : Math.random);

// Pub/Sub cho offline mode
const localListeners = {};
const triggerLocalUpdate = async (pin, data) => {
  await AsyncStorage.setItem(`local_session_${pin}`, JSON.stringify(data));
  if (localListeners[pin]) {
    localListeners[pin].forEach(cb => cb(data));
  }
};

const getSessionData = async (pin) => {
  const val = await AsyncStorage.getItem(`local_session_${pin}`);
  return val ? JSON.parse(val) : null;
};

const saveSessionData = async (pin, data) => {
  await triggerLocalUpdate(pin, data);
};

const normalizePlayerNames = (names, existingNames = []) => {
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) {
    throw new Error('Danh sách người chơi phải là mảng tên.');
  }
  const cleanName = name => name.normalize('NFC').trim().replace(/\s+/g, ' ');
  const normalized = names.map(cleanName).filter(Boolean);
  const seen = new Set(existingNames
    .filter(name => typeof name === 'string')
    .map(name => cleanName(name).toLocaleLowerCase('vi-VN')));
  for (const name of normalized) {
    const key = name.toLocaleLowerCase('vi-VN');
    if (seen.has(key)) {
      throw new Error(`Tên "${name}" đã tồn tại. Vui lòng dùng tên khác hoặc thêm biệt danh.`);
    }
    seen.add(key);
  }
  return normalized;
};

export const savePlayerRoster = async (names) => {
  const normalized = normalizePlayerNames(names);
  await AsyncStorage.setItem('saved_player_roster_v1', JSON.stringify(normalized));
  return normalized;
};

export const getPlayerRoster = async () => {
  const value = await AsyncStorage.getItem('saved_player_roster_v1');
  if (value === null) return [];
  try {
    return normalizePlayerNames(JSON.parse(value));
  } catch (e) {
    throw new Error(`Danh sách đã lưu bị lỗi: ${e.message} Dữ liệu cũ chưa bị thay đổi.`);
  }
};

// Lấy hoặc tạo Device ID để định danh Host
export const getDeviceId = async () => {
  let deviceId = await AsyncStorage.getItem('device_id');
  if (!deviceId) {
    deviceId = 'dev_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
    await AsyncStorage.setItem('device_id', deviceId);
  }
  return deviceId;
};

// TẠO PHÒNG MỚI (100% Offline)
export const createSession = async (initialPlayerNames = []) => {
  const names = normalizePlayerNames(initialPlayerNames);
  const deviceId = await getDeviceId();
  const now = Date.now();
  const players = Object.fromEntries(names.map((name, index) => [
    `player_local_${now}_${index}`,
    { name, balance: 0 },
  ]));

  const sessionData = {
    meta: {
      hostId: deviceId,
      createdAt: now,
      isOffline: true,
      teams: ['teamA', 'teamB'],
    },
    players,
    sets: {},
  };

  const pin = 'L-' + Math.floor(1000 + Math.random() * 9000).toString();
  await AsyncStorage.setItem(`local_session_${pin}`, JSON.stringify(sessionData));
  return { pin, deviceId };
};

// THAM GIA PHÒNG (Dành cho tương thích)
export const joinSession = async (pin, memberName) => {
  const session = await getSessionData(pin);
  if (!session) {
    throw new Error('Phòng không tồn tại trên thiết bị này!');
  }
  const deviceId = await getDeviceId();
  const playerId = 'player_' + deviceId.slice(-6);

  if (!session.players) session.players = {};
  if (!session.players[playerId]) {
    const [name] = normalizePlayerNames(
      [memberName],
      Object.values(session.players).map(player => player.name)
    );
    if (!name) throw new Error('Vui lòng nhập tên người chơi.');
    session.players[playerId] = {
      name,
      balance: 0,
    };
    await saveSessionData(pin, session);
  }
  return { pin, playerId };
};

// LẮNG NGHE REALTIME
export const subscribeToSession = (pin, callback) => {
  if (!localListeners[pin]) {
    localListeners[pin] = [];
  }
  localListeners[pin].push(callback);

  // Đọc giá trị ban đầu và kiểm tra hạn sử dụng 24h
  getSessionData(pin).then(async (data) => {
    const createdAt = data?.meta?.createdAt || data?.createdAt;
    if (createdAt) {
      const ageMs = Date.now() - createdAt;
      if (ageMs > 24 * 60 * 60 * 1000) {
        await AsyncStorage.removeItem(`local_session_${pin}`);
        callback(null);
        return;
      }
    }
    callback(data);
  });

  return () => {
    localListeners[pin] = (localListeners[pin] || []).filter(cb => cb !== callback);
  };
};

// Bắt đầu set mới (Host)
export const startNewSet = async (pin, betAmount, previousTeams = null) => {
  const session = await getSessionData(pin);
  if (!session) return null;
  const setCount = session.sets ? Object.keys(session.sets).length : 0;
  const setId = `set_${setCount + 1}`;

  const teamsList = session.meta?.teams || ['teamA', 'teamB'];
  const teamsData = {};
  teamsList.forEach(t => {
    const letter = t.replace('team', '');
    teamsData[t] = {
      name: `Team ${letter}`,
      slots: previousTeams?.teams?.[t]?.slots || previousTeams?.[t]?.slots || {}
    };
  });

  if (!session.sets) session.sets = {};
  session.sets[setId] = {
    status: 'playing',
    winner: null,
    betAmount: betAmount,
    note: '',
    potSeed: generatePotSeed(),
    matchup: previousTeams?.matchup || 'teamA_teamB',
    playerBets: previousTeams?.playerBets || {},
    teams: teamsData,
    createdAt: Date.now(),
    // legacy fields
    teamA: teamsData.teamA || { slots: {} },
    teamB: teamsData.teamB || { slots: {} },
    ...(teamsData.teamC ? { teamC: teamsData.teamC } : {}),
  };
  await saveSessionData(pin, session);
  return setId;
};

// ponytail: helpers dùng chung cho `sets` (trận chính) và `sideSets` (kèo phụ)
const mutateSetEntry = async (pin, key, setId, mutator) => {
  const session = await getSessionData(pin);
  if (!session?.[key]?.[setId]) return;
  mutator(session[key][setId]);
  await saveSessionData(pin, session);
};

const getSetTeamsMap = (s) => s.teams || { teamA: s.teamA, teamB: s.teamB, teamC: s.teamC };

const settleSet = (s, winner) => calculateSettlement(
  getSetTeamsMap(s), s.matchup, winner, s.betAmount, s.playerBets || {}, getSetRandomFn(s)
).balanceChanges;

const applyBalanceDelta = (session, balanceChanges, sign) => {
  if (!session.players) session.players = {};
  Object.entries(balanceChanges).forEach(([pid, change]) => {
    if (session.players[pid]) session.players[pid].balance = (session.players[pid].balance || 0) + sign * change;
  });
};

const finishSetIn = async (pin, key, setId, winner) => {
  const session = await getSessionData(pin);
  const s = session?.[key]?.[setId];
  if (!s || s.status !== 'playing') return;
  const balanceChanges = settleSet(s, winner);
  applyBalanceDelta(session, balanceChanges, 1);
  s.status = 'completed';
  s.winner = winner;
  if (!s.originalWinner) s.originalWinner = winner;
  s.completedAt = Date.now();
  s.balanceChanges = balanceChanges; // ponytail: snapshot balance changes for exact undo
  await saveSessionData(pin, session);
};

const updateSetWinnerIn = async (pin, key, setId, newWinner) => {
  const session = await getSessionData(pin);
  const s = session?.[key]?.[setId];
  if (!s || s.status !== 'completed' || s.winner === newWinner) return false;
  if (!s.originalWinner) s.originalWinner = s.winner;
  applyBalanceDelta(session, s.balanceChanges || settleSet(s, s.winner), -1);
  const newChanges = settleSet(s, newWinner);
  applyBalanceDelta(session, newChanges, 1);
  s.winner = newWinner;
  s.balanceChanges = newChanges;
  s.isEdited = newWinner !== s.originalWinner;
  await saveSessionData(pin, session);
  return true;
};

const undoSetIn = async (pin, key, setId) => {
  const session = await getSessionData(pin);
  const s = session?.[key]?.[setId];
  if (!s || s.status !== 'completed') return;
  // ponytail: use snapshot balanceChanges when available to avoid recalculation drifts
  applyBalanceDelta(session, s.balanceChanges || settleSet(s, s.winner), -1);
  s.status = 'playing';
  s.winner = null;
  s.completedAt = null;
  s.isEdited = true;
  delete s.balanceChanges;
  await saveSessionData(pin, session);
};

const setTeamsMutator = (teams, legacy) => (s) => {
  s.teams = teams;
  s.potSeed = generatePotSeed();
  if (legacy) ['teamA', 'teamB', 'teamC'].forEach(t => { if (teams[t]) s[t] = teams[t]; });
};

// Cập nhật team (Thêm/Xóa người khỏi Team)
export const updateSetTeams = (pin, setId, teams) => mutateSetEntry(pin, 'sets', setId, setTeamsMutator(teams, true));

// Cập nhật tiền cược của set đang đấu
export const updateSetBetAmount = (pin, setId, betAmount) => mutateSetEntry(pin, 'sets', setId, s => { s.betAmount = betAmount; });

// Cập nhật ghi chú của set (đang đấu hoặc trong lịch sử)
export const updateSetNote = (pin, setId, note) => mutateSetEntry(pin, 'sets', setId, s => { s.note = typeof note === 'string' ? note : ''; });

// Cập nhật matchup (Đội đấu)
export const updateMatchup = async (pin, setId, matchup) => {
  const session = await getSessionData(pin);
  if (!session || !session.sets || !session.sets[setId]) return;
  session.sets[setId].matchup = matchup;
  session.sets[setId].potSeed = generatePotSeed();
  await saveSessionData(pin, session);
};

const applyPlayerBetUpdate = (playerBets, playerId, betValue) => {
  Object.entries(playerBets).forEach(([otherPid, otherBet]) => {
    if (otherPid === playerId) return;
    if (otherBet && typeof otherBet === 'object' && otherBet.sideOpponents && playerId in otherBet.sideOpponents) {
      delete otherBet.sideOpponents[playerId];
      if (Object.keys(otherBet.sideOpponents).length === 0) {
        if (otherBet.poolAmount !== undefined && otherBet.poolAmount !== null) {
          playerBets[otherPid] = otherBet.poolAmount;
        } else {
          delete playerBets[otherPid];
        }
      }
    }
  });

  if (betValue === null || betValue === undefined) {
    delete playerBets[playerId];
  } else {
    playerBets[playerId] = betValue;
  }
};

// Cập nhật tiền cược của cá nhân trong set
const playerBetMutator = (playerId, amount) => (s) => {
  if (!s.playerBets) s.playerBets = {};
  applyPlayerBetUpdate(s.playerBets, playerId, amount);
};
export const updatePlayerBet = (pin, setId, playerId, amount) => mutateSetEntry(pin, 'sets', setId, playerBetMutator(playerId, amount));

// Kết thúc set (Host bấm Thắng)
export const finishSet = (pin, setId, winner) => finishSetIn(pin, 'sets', setId, winner);

// Chỉnh sửa đội thắng của set trong lịch sử (đổi kết quả và gán/hủy tag isEdited)
export const updateSetWinner = (pin, setId, newWinner) => updateSetWinnerIn(pin, 'sets', setId, newWinner);

// HOÀN TÁC set (Undo)
export const undoSet = (pin, setId) => undoSetIn(pin, 'sets', setId);

// Thêm Đội mới (Dành cho Host)
export const addTeamToSession = async (pin, setId) => {
  const session = await getSessionData(pin);
  if (!session) return null;
  if (!session.meta.teams) session.meta.teams = ['teamA', 'teamB'];
  
  let nextLetter = 'A';
  for (let i = 0; i < 26; i++) {
    const char = String.fromCharCode(65 + i);
    const key = `team${char}`;
    if (!session.meta.teams.includes(key)) {
      nextLetter = char;
      break;
    }
  }
  const nextTeamKey = `team${nextLetter}`;
  
  session.meta.teams.push(nextTeamKey);
  session.meta.teams.sort();
  
  if (session.sets && session.sets[setId]) {
    const setData = session.sets[setId];
    if (!setData.teams) {
      setData.teams = {
        teamA: setData.teamA || { slots: {} },
        teamB: setData.teamB || { slots: {} },
        teamC: setData.teamC || { slots: {} }
      };
    }
    setData.teams[nextTeamKey] = { name: `Team ${nextLetter}`, slots: {} };
    setData[nextTeamKey] = { slots: {} }; // legacy
  }
  
  await saveSessionData(pin, session);
  return nextTeamKey;
};

// Xóa Đội (Dành cho Host)
export const deleteTeamFromSession = async (pin, setId, teamKey) => {
  const session = await getSessionData(pin);
  if (!session) return false;
  if (!session.meta.teams) return false;
  
  session.meta.teams = session.meta.teams.filter(t => t !== teamKey);
  
  if (session.sets && session.sets[setId]) {
    const setData = session.sets[setId];
    if (setData.teams) {
      delete setData.teams[teamKey];
    }
    delete setData[teamKey]; // legacy
  }
  
  if (session.sideMatches) {
    Object.keys(session.sideMatches).forEach(sideMatchId => {
      const sideMatch = session.sideMatches[sideMatchId];
      if (sideMatch.sets) {
        Object.keys(sideMatch.sets).forEach(sSetId => {
          const sSetData = sideMatch.sets[sSetId];
          if (sSetData.status === 'playing') {
            if (sSetData.teams) {
              delete sSetData.teams[teamKey];
            }
            delete sSetData[teamKey]; // legacy
          }
        });
      }
    });
  }

  await saveSessionData(pin, session);
  return true;
};

// Thêm người chơi thủ công (Dành cho Host)
export const addPlayerToSession = async (pin, playerName) => {
  const session = await getSessionData(pin);
  if (!session) return null;
  if (!session.players) session.players = {};
  const [name] = normalizePlayerNames(
    [playerName],
    Object.values(session.players).map(player => player.name)
  );
  if (!name) throw new Error('Vui lòng nhập tên người chơi.');
  const newPlayerId = 'player_local_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  session.players[newPlayerId] = {
    name,
    balance: 0,
  };
  await saveSessionData(pin, session);
  return newPlayerId;
};

const scrubTeamSlots = (team, playerId) => {
  let changed = false;
  Object.entries(team?.slots || {}).forEach(([slotId, pids]) => {
    if (!Array.isArray(pids) || !pids.includes(playerId)) return;
    changed = true;
    const rest = pids.filter(pid => pid !== playerId);
    if (rest.length) team.slots[slotId] = rest;
    else delete team.slots[slotId];
  });
  return changed;
};

// Xóa thành viên (chỉ khi buổi chơi chưa có set nào hoàn thành)
export const deletePlayerFromSession = async (pin, playerId) => {
  const session = await getSessionData(pin);
  if (!session?.players?.[playerId]) return false;
  const allSets = [...Object.values(session.sets || {}), ...Object.values(session.sideSets || {})];
  if (session.meta?.status === 'finished' || allSets.some(s => s?.status === 'completed')) {
    throw new Error('Không thể xóa: buổi chơi đã có set hoàn thành.');
  }
  delete session.players[playerId];
  allSets.forEach(s => {
    const teams = [...Object.values(s.teams || {}), s.teamA, s.teamB, s.teamC];
    // ponytail: legacy teamX có thể cùng tham chiếu với teams[X]; scrub lặp lại vô hại
    const changed = teams.map(t => scrubTeamSlots(t, playerId)).some(Boolean);
    if (changed) s.potSeed = generatePotSeed();
    if (s.playerBets) applyPlayerBetUpdate(s.playerBets, playerId, null);
  });
  await saveSessionData(pin, session);
  return true;
};

// Ghi chú cố định cho thành viên (cả buổi chơi)
export const updatePlayerNote = async (pin, playerId, note) => {
  const session = await getSessionData(pin);
  if (!session?.players?.[playerId]) return;
  const clean = typeof note === 'string' ? note.trim().slice(0, 200) : '';
  if (clean) session.players[playerId].note = clean;
  else delete session.players[playerId].note;
  await saveSessionData(pin, session);
};

// Đánh dấu đã thanh toán / Hoàn tác thanh toán
export const togglePlayerSettled = async (pin, playerId, isSettled) => {
  const session = await getSessionData(pin);
  if (!session || !session.players || !session.players[playerId]) return;
  session.players[playerId].isSettled = isSettled;
  await saveSessionData(pin, session);
};

// Kết thúc buổi chơi và chia tiền sân
export const finishSession = async (pin, totalCourtFee, splitMethod, customPerPlayerFee = 0) => {
  const session = await getSessionData(pin);
  if (!session || !session.players) return;

  const players = session.players;
  const playerIds = Object.keys(players);
  if (playerIds.length === 0) return;

  const shares = {};

  if (splitMethod === 'custom') {
    const perPlayer = Math.max(0, Number(customPerPlayerFee) || 0);
    if (perPlayer <= 0) return;
    playerIds.forEach(pid => {
      shares[pid] = perPlayer;
    });
  } else if (splitMethod === 'proportional') {
    // Đếm số set đã chơi của mỗi người chơi
    const sets = session.sets || {};
    const setsPlayed = {};
    playerIds.forEach(pid => {
      setsPlayed[pid] = 0;
    });

    Object.values(sets).forEach(s => {
      if (s.status !== 'completed') return;
      const teams = s.teams || { teamA: s.teamA, teamB: s.teamB, teamC: s.teamC };
      const pidsInSet = new Set();
      Object.values(teams).forEach(team => {
        if (team && team.slots) {
          Object.values(team.slots).forEach(slotPids => {
            if (Array.isArray(slotPids)) {
              slotPids.forEach(pid => pidsInSet.add(pid));
            }
          });
        }
      });
      pidsInSet.forEach(pid => {
        if (setsPlayed[pid] !== undefined) {
          setsPlayed[pid]++;
        }
      });
    });

    const sideSets = session.sideSets || {};
    Object.values(sideSets).forEach(s => {
      if (s.status !== 'completed') return;
      const teams = s.teams || { teamA: s.teamA, teamB: s.teamB };
      const pidsInSet = new Set();
      Object.values(teams).forEach(team => {
        if (team && team.slots) {
          Object.values(team.slots).forEach(slotPids => {
            if (Array.isArray(slotPids)) {
              slotPids.forEach(pid => pidsInSet.add(pid));
            }
          });
        }
      });
      pidsInSet.forEach(pid => {
        if (setsPlayed[pid] !== undefined) {
          setsPlayed[pid]++;
        }
      });
    });

    const totalSetsPlayed = Object.values(setsPlayed).reduce((sum, count) => sum + count, 0);

    if (totalSetsPlayed === 0) {
      // Fallback về chia đều nếu chưa có ai chơi set nào
      const rawShare = totalCourtFee / playerIds.length;
      const roundedShare = Math.ceil(rawShare / 1000) * 1000;
      playerIds.forEach(pid => {
        shares[pid] = roundedShare;
      });
    } else {
      playerIds.forEach(pid => {
        const rawShare = totalCourtFee * (setsPlayed[pid] / totalSetsPlayed);
        shares[pid] = Math.ceil(rawShare / 1000) * 1000;
      });
    }
  } else {
    // Chia đều: làm tròn lên 1.000đ cho tất cả
    const rawShare = totalCourtFee / playerIds.length;
    const roundedShare = Math.ceil(rawShare / 1000) * 1000;
    playerIds.forEach(pid => {
      shares[pid] = roundedShare;
    });
  }

  // ponytail: surplus stays as extra buffer rather than artificially discounting the first player
  const totalCollected = Object.values(shares).reduce((sum, val) => sum + val, 0);
  const effectiveTotal = totalCourtFee > 0 ? totalCourtFee : totalCollected;
  const surplus = Math.max(0, totalCollected - effectiveTotal);
  const deficit = Math.max(0, effectiveTotal - totalCollected);

  // Trừ tiền sân vào balance
  playerIds.forEach(pid => {
    players[pid].balance = (players[pid].balance || 0) - shares[pid];
  });

  if (!session.meta) session.meta = {};
  session.meta.status = 'finished';
  session.courtFee = {
    total: effectiveTotal,
    totalCollected,
    surplus,
    deficit,
    splitMethod,
    ...(splitMethod === 'custom' ? { perPlayerFee: Math.max(0, Number(customPerPlayerFee) || 0) } : {}),
    shares,
  };

  await saveSessionData(pin, session);
};

// Hoàn tác kết thúc buổi chơi
export const undoFinishSession = async (pin) => {
  const session = await getSessionData(pin);
  if (!session || !session.courtFee || !session.players) return;

  const players = session.players;
  const shares = session.courtFee.shares || {};

  Object.entries(shares).forEach(([pid, share]) => {
    if (players[pid]) {
      players[pid].balance = (players[pid].balance || 0) + share;
    }
  });

  if (session.meta) {
    session.meta.status = 'active';
  }
  delete session.courtFee;

  await saveSessionData(pin, session);
};

// Thêm kèo phụ mới
export const addSideMatch = async (pin, name, betAmount) => {
  const sideMatchId = 'sidematch_' + Date.now();
  const session = await getSessionData(pin);
  if (!session) return null;

  if (!session.sideMatches) session.sideMatches = {};
  session.sideMatches[sideMatchId] = {
    id: sideMatchId,
    name: name,
    betAmount: betAmount,
    createdAt: Date.now()
  };

  await saveSessionData(pin, session);

  // Tự động tạo set đấu đầu tiên cho kèo phụ này
  await startNewSideSet(pin, betAmount, sideMatchId);

  return sideMatchId;
};

// Xóa kèo phụ và tất cả các set liên quan
export const deleteSideMatch = async (pin, sideMatchId) => {
  const session = await getSessionData(pin);
  if (!session) return;
  const players = session.players || {};

  // Hoàn trả balance cho tất cả các set đã hoàn thành của kèo phụ này
  if (session.sideSets) {
    Object.entries(session.sideSets).forEach(([setId, s]) => {
      if (s.sideMatchId === sideMatchId) {
        if (s.status === 'completed' && s.balanceChanges) {
          Object.entries(s.balanceChanges).forEach(([pid, change]) => {
            if (players[pid]) {
              players[pid].balance = (players[pid].balance || 0) - change;
            }
          });
        }
        delete session.sideSets[setId];
      }
    });
  }

  if (session.sideMatches && session.sideMatches[sideMatchId]) {
    delete session.sideMatches[sideMatchId];
  }

  await saveSessionData(pin, session);
};

// ==================== SIDE SET OPERATIONS ====================

// Bắt đầu set kèo phụ mới
export const startNewSideSet = async (pin, betAmount, sideMatchId, previousTeams = null) => {
  const session = await getSessionData(pin);
  if (!session) return null;
  const setCount = session.sideSets ? Object.keys(session.sideSets).length : 0;
  const setId = `side_set_${setCount + 1}`;

  const teamsList = ['teamA', 'teamB'];
  const teamsData = {};
  teamsList.forEach(t => {
    const letter = t.replace('team', '');
    teamsData[t] = {
      name: `Team ${letter}`,
      slots: previousTeams?.teams?.[t]?.slots || previousTeams?.[t]?.slots || {}
    };
  });

  if (!session.sideSets) session.sideSets = {};
  session.sideSets[setId] = {
    sideMatchId: sideMatchId,
    status: 'playing',
    winner: null,
    betAmount: betAmount,
    note: '',
    potSeed: generatePotSeed(),
    matchup: 'teamA_teamB',
    playerBets: {},
    teams: teamsData,
    createdAt: Date.now(),
  };
  await saveSessionData(pin, session);
  return setId;
};

// Cập nhật đội kèo phụ (Thêm/Xóa người)
export const updateSideSetTeams = (pin, setId, teams) => mutateSetEntry(pin, 'sideSets', setId, setTeamsMutator(teams, false));

// Cập nhật tiền cược kèo phụ đang đấu
export const updateSideSetBetAmount = (pin, setId, betAmount) => mutateSetEntry(pin, 'sideSets', setId, s => { s.betAmount = betAmount; });

// Cập nhật ghi chú set kèo phụ
export const updateSideSetNote = (pin, setId, note) => mutateSetEntry(pin, 'sideSets', setId, s => { s.note = typeof note === 'string' ? note : ''; });

// Kết thúc / chỉnh sửa / hoàn tác set kèo phụ
export const finishSideSet = (pin, setId, winner) => finishSetIn(pin, 'sideSets', setId, winner);
export const updateSideSetWinner = (pin, setId, newWinner) => updateSetWinnerIn(pin, 'sideSets', setId, newWinner);
export const undoSideSet = (pin, setId) => undoSetIn(pin, 'sideSets', setId);

// Cập nhật cược riêng của thành viên trong kèo phụ
export const updateSidePlayerBet = (pin, setId, playerId, amount) => mutateSetEntry(pin, 'sideSets', setId, playerBetMutator(playerId, amount));
