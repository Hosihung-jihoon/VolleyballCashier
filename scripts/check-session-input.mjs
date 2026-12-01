// Chạy component thật bằng JSX transform sẵn có; thay runtime React Native/Router.
// Kiểm tra dependency của effect qua các lần render, không kiểm tra chuỗi mã nguồn.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from '@babel/core';
import { calculateSettlement, createSeededRandom } from '../src/lib/bettingEngine.js';

const slots = [];
const effects = [];
let cursor = 0;
let dirty = false;
let selectedFixture;
let notifySession;
const sameDeps = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
const react = {
  useState(initial) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], value => {
      const next = typeof value === 'function' ? value(slots[index]) : value;
      if (!Object.is(next, slots[index])) {
        slots[index] = next;
        dirty = true;
      }
    }];
  },
  useEffect(setup, deps) {
    const index = cursor++;
    const previous = slots[index];
    if (!previous || !sameDeps(previous.deps, deps)) {
      slots[index] = { deps };
      effects.push(setup);
    }
  },
  useRef(initial) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = { current: initial };
    return slots[index];
  },
  useMemo(factory, deps) {
    const index = cursor++;
    const previous = slots[index];
    if (!previous || !sameDeps(previous.deps, deps)) {
      slots[index] = { deps, value: factory() };
    }
    return slots[index].value;
  },
};
const jsx = (type, props) => ({ type, props });
const chainableGesture = () => {
  const g = {};
  ['activateAfterLongPress', 'runOnJS', 'onStart', 'onUpdate', 'onFinalize'].forEach(method => {
    g[method] = () => g;
  });
  return g;
};
const native = {
  Platform: { OS: 'web' },
  StyleSheet: { create: styles => styles },
  Animated: {
    ValueXY: class { constructor(v) { this.x = v?.x || 0; this.y = v?.y || 0; } setValue() {} },
    View: 'AnimatedView',
    subtract: (a, b) => (Number(a) || 0) - (Number(b) || 0),
  },
  Vibration: { vibrate: () => {} },
  Keyboard: {
    isVisible: () => false,
    metrics: () => null,
    addListener: () => ({ remove() {} }),
    scheduleLayoutAnimation: () => {},
  },
  BackHandler: {
    addEventListener: () => ({ remove() {} }),
  },
  ...Object.fromEntries(['Alert', 'KeyboardAvoidingView', 'Modal', 'ScrollView', 'Text', 'TextInput', 'TouchableOpacity', 'View'].map(name => [name, name])),
};
const api = {
  subscribeToSession(_pin, notify) { notifySession = notify; notify(selectedFixture); return () => {}; },
};
const compile = relPath => transformSync(fs.readFileSync(new URL(relPath, import.meta.url), 'utf8'), {
  filename: relPath,
  configFile: false,
  babelrc: false,
  plugins: [['@babel/plugin-transform-react-jsx', { runtime: 'automatic' }], '@babel/plugin-transform-modules-commonjs'],
}).code;
const { code } = { code: compile('../src/app/session.js') };
const keyboardSafeModule = { exports: {} };
const draggableModule = { exports: {} };
const module = { exports: {} };
let keyboardSafeLoaded = false;
let draggableLoaded = false;
const context = vm.createContext({
  module,
  exports: module.exports,
  require(name) {
    if (name === 'react') return react;
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (name === 'react-native') return native;
    if (name === 'react-native-gesture-handler') {
      return { Gesture: { Pan: chainableGesture }, GestureDetector: 'GestureDetector', GestureHandlerRootView: 'GestureHandlerRootView' };
    }
    if (name === 'react-native-safe-area-context') return { useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
    if (name === '../components/keyboard-safe-view') {
      if (!keyboardSafeLoaded) {
        keyboardSafeLoaded = true;
        vm.runInContext(compile('../src/components/keyboard-safe-view.js'), vm.createContext({
          module: keyboardSafeModule,
          exports: keyboardSafeModule.exports,
          require: context.require,
        }));
      }
      return keyboardSafeModule.exports;
    }
    if (name === '../components/draggable-player') {
      if (!draggableLoaded) {
        draggableLoaded = true;
        vm.runInContext(compile('../src/components/draggable-player.js'), vm.createContext({
          module: draggableModule,
          exports: draggableModule.exports,
          require: context.require,
        }));
      }
      return draggableModule.exports;
    }
    if (name === 'expo-router') return { router: {}, useLocalSearchParams: () => ({ pin: 'L-CHECK', role: 'host' }) };
    if (name === '@react-native-async-storage/async-storage') return { setItem: async () => {} };
    if (name === '@expo/vector-icons') return { Ionicons: 'Icon' };
    if (name === '../constants/theme') {
      return {
        DuoTheme: {
          colors: {
            primaryLight: '#EFF6FF',
            primaryDark: '#1D4ED8',
            yellowLight: '#FEF3C7',
            yellowDark: '#B45309',
            teamA: {},
            teamB: {},
            teamC: {},
            teamResting: {},
          },
          borderRadius: {},
          shadows: {},
        },
      };
    }
    if (name === '../lib/sessionApi') return api;
    if (name === '../lib/bettingEngine') return { calculateSettlement, createSeededRandom };
    throw new Error(`Unexpected import: ${name}`);
  },
});
vm.runInContext(code, context);
const render = () => {
  let tree;
  for (let attempt = 0; attempt < 10; attempt++) {
    cursor = 0;
    dirty = false;
    tree = module.exports.default();
    for (const effect of effects.splice(0)) effect();
    if (!dirty) return tree;
  }
  throw new Error('Component did not settle');
};
const nodes = tree => {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
};
const expandNodes = tree => {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(expandNodes);
  if (typeof tree.type === 'function' && tree.type.name === 'TeamColumn') {
    return [tree, ...expandNodes(tree.type(tree.props))];
  }
  return [tree, ...expandNodes(tree.props?.children)];
};
const text = tree => {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
  if (!tree || typeof tree !== 'object') return '';
  if (Array.isArray(tree)) return tree.map(text).join('');
  return text(tree.props?.children);
};
const clickText = (tree, label) => {
  const target = nodes(tree).find(node => node.props?.onPress && text(node) === label);
  assert.ok(target, `Missing action: ${label}; available: ${nodes(tree).filter(node => node.props?.onPress).map(text).join(' | ')}`);
  target.props.onPress();
  return render();
};
const clickContaining = (tree, label) => {
  const target = nodes(tree).find(node => node.props?.onPress && text(node).includes(label));
  assert.ok(target, `Missing action containing ${label}; available: ${nodes(tree).filter(node => node.props?.onPress).map(text).join(' | ')}`);
  target.props.onPress();
  return render();
};
const sideInput = tree => {
  const inputs = nodes(tree).filter(node => node.type === 'TextInput' && node.props.keyboardType === 'numeric');
  assert.ok(inputs.length, 'Missing side bet input');
  return inputs.at(-1);
};
const fixture = () => ({
  meta: { teams: ['teamA', 'teamB'] }, players: {}, sets: {}, sideSets: {},
  sideMatches: { a: { name: 'Kèo A', betAmount: 5000 }, b: { name: 'Kèo B', betAmount: 10000 } },
});
selectedFixture = fixture();
let tree = render();
tree = clickText(tree, 'Trận đấu chính');
tree = clickContaining(tree, 'Kèo A');
assert.equal(sideInput(tree).props.value, '5.000');
sideInput(tree).props.onChangeText('12345');
tree = render();
assert.equal(sideInput(tree).props.value, '12.345');
// AsyncStorage returns a fresh object after an unrelated player update, with the same side-set bet.
const updatedFixture = fixture();
updatedFixture.players = { guest: { name: 'Khách', balance: 0 } };
notifySession(updatedFixture);
tree = render();
assert.equal(sideInput(tree).props.value, '12.345', 'Unrelated session update must preserve side bet draft');
console.log('PASS SIDE-INPUT-01 unrelated update preserves draft');

// Chuyển kèo phải nhận mức cược của kèo mới, kể cả quay về kèo A.
tree = clickContaining(tree, 'Kèo B');
assert.equal(sideInput(tree).props.value, '10.000');
tree = clickContaining(tree, 'Kèo A');
assert.equal(sideInput(tree).props.value, '5.000');
console.log('PASS SIDE-INPUT-02 switching matches syncs their own bet');

const sideSet = (betAmount, status = 'completed') => ({
  sideMatchId: 'a', status, winner: null, betAmount,
  teams: { teamA: { slots: {} }, teamB: { slots: {} } },
});
let current = { ...fixture(), sideSets: { side_set_9: sideSet(5000), side_set_10: sideSet(0) } };
notifySession(current);
tree = render();
assert.equal(sideInput(tree).props.value, '0', 'Latest set is sorted numerically and zero is not a missing value');
current = { ...current, sideSets: { ...current.sideSets, side_set_10: sideSet(20000) } };
notifySession(current);
tree = render();
assert.equal(sideInput(tree).props.value, '20.000');
console.log('PASS SIDE-INPUT-03 saved changes and zero bet sync correctly');

sideInput(tree).props.onChangeText('30000');
tree = render();
assert.equal(sideInput(tree).props.value, '30.000');
current = { ...current, sideSets: { ...current.sideSets, side_set_11: sideSet(20000) } };
notifySession(current);
tree = render();
assert.equal(sideInput(tree).props.value, '20.000', 'New set ID resets draft even when saved amount is unchanged');
console.log('PASS SIDE-INPUT-04 new set with same amount resets previous draft');

sideInput(tree).props.onChangeText('25000');
tree = render();
current = JSON.parse(JSON.stringify(current));
current.sideSets.side_set_11.teams.teamA.slots.slot_1 = ['guest'];
current.sideSets.side_set_12 = { ...sideSet(99000), sideMatchId: 'b' };
notifySession(current);
tree = render();
assert.equal(sideInput(tree).props.value, '25.000', 'Team changes and another match must not reset draft');
console.log('PASS SIDE-INPUT-05 unrelated side updates preserve draft');

current = { ...current, sets: {
  set_8: { status: 'completed', winner: 'teamB' },
  set_9: { status: 'completed', winner: 'teamA' },
  set_10: { status: 'completed', winner: 'teamA' },
} };
notifySession(current);
tree = render();
const streak = nodes(tree).find(node => Array.isArray(node.props?.children)
  && node.props.children.some(child => child?.type === 'Icon' && child.props.name === 'flame'));
assert.ok(streak, 'Missing win streak badge');
assert.equal(text(streak), '2');
console.log('PASS SIDE-INPUT-06 win streak remains correct');
const flattenStyles = (style) => {
  if (!style) return {};
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyles));
  return style;
};
const findSharePills = (tree) => expandNodes(tree).filter(node => {
  if (node.type !== 'View' || !Array.isArray(node.props?.style)) return false;
  const child = node.props.children;
  return child?.type === 'Text' && /^\d+k$/.test(text(child));
});

// POT-BADGE-01: 4v5 asymmetric pot renders compact Pot bar and highlighted 7k badge on member card
tree = clickContaining(tree, 'Kèo A');
tree = clickText(tree, 'Trận đấu chính');
const potPlayers = Object.fromEntries(
  ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6'].map((id, idx) => [id, { name: `P${idx + 1}`, balance: 0 }])
);
current = {
  ...fixture(),
  players: potPlayers,
  sets: {
    set_1: {
      status: 'playing',
      matchup: 'teamA_teamB',
      betAmount: 5000,
      potSeed: 42,
      teams: {
        teamA: { slots: { s1: ['a1'], s2: ['a2'], s3: ['a3'], s4: ['a4'] } },
        teamB: { slots: { s1: ['b1'], s2: ['b2'], s3: ['b3'], s4: ['b4'], s5: ['b5'] } },
      },
    },
  },
};
notifySession(current);
tree = render();
const expanded4v5 = expandNodes(tree);
assert.ok(expanded4v5.some(n => text(n) === 'Pot 25k'), 'Missing compact Pot 25k header');
assert.ok(expanded4v5.some(n => text(n) === '4 vs 5'), 'Missing 4 vs 5 meta chip');
const pills4v5 = findSharePills(tree);
assert.equal(pills4v5.length, 9, 'Expected 9 per-player share pills in 4v5 set');
const pillCounts = pills4v5.reduce((acc, node) => {
  const label = text(node.props.children);
  acc[label] = (acc[label] || 0) + 1;
  return acc;
}, {});
assert.deepEqual(pillCounts, { '5k': 5, '6k': 3, '7k': 1 });
const sevenKPill = pills4v5.find(node => text(node.props.children) === '7k');
assert.equal(flattenStyles(sevenKPill.props.style).backgroundColor, '#FEF3C7');
assert.equal(flattenStyles(sevenKPill.props.children.props.style).color, '#B45309');
const sixKPill = pills4v5.find(node => text(node.props.children) === '6k');
assert.equal(flattenStyles(sixKPill.props.children.props.style).color, '#1D4ED8');
const fiveKPill = pills4v5.find(node => text(node.props.children) === '5k');
assert.equal(flattenStyles(fiveKPill.props.children.props.style).color, '#475569');
console.log('PASS POT-BADGE-01 4v5 renders compact Pot bar and highlighted member pills');

// POT-BADGE-02: Balanced 5v5 hides Pot bar and member share pills
current = {
  ...current,
  sets: {
    set_2: {
      status: 'playing',
      matchup: 'teamA_teamB',
      betAmount: 5000,
      potSeed: 42,
      teams: {
        teamA: { slots: { s1: ['a1'], s2: ['a2'], s3: ['a3'], s4: ['a4'], s5: ['b6'] } },
        teamB: { slots: { s1: ['b1'], s2: ['b2'], s3: ['b3'], s4: ['b4'], s5: ['b5'] } },
      },
    },
  },
};
notifySession(current);
tree = render();
assert.ok(!expandNodes(tree).some(n => n.type === 'Text' && text(n).startsWith('Pot ')), 'Balanced 5v5 should hide Pot bar');
assert.equal(findSharePills(tree).length, 0, 'Balanced 5v5 should hide player share pills');
console.log('PASS POT-BADGE-02 balanced 5v5 hides Pot bar and player share pills');
console.log('Session input check OK (8 cases)');
