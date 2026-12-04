import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../massebot.js', import.meta.url), 'utf8');
const direction = {NORTH: 0, EAST: 1, SOUTH: 2, WEST: 3};
const Mage = vm.runInNewContext([
  source.slice(source.indexOf('class MB2ClassCombatBase'), source.indexOf('// ===== src/13ec-combat-knowledge.js')),
  source.slice(source.indexOf('class MB2MageOffensePlanner'), source.indexOf('// ===== src/13g-knight-combat.js')),
  'MB2MageCombat',
].join('\n'), {
  CONST: {TYPES: {MONSTER: 1}, DIRECTION: direction},
  MB2Native: {raw: value => value},
  MB2StartLoop() {},
});

function fixture(key, settings, positions = [[2, 0], [3, 0]]) {
  const creatures = positions.map(([x, y], i) => ({id: i + 1, type: 1, getPosition: () => ({x, y, z: 7})}));
  let facing = direction.EAST;
  const turns = [], casts = [];
  const gc = {
    player: {getLookDirection: () => facing},
    keyboard: {__setTurn: value => turns.push(value)},
  };
  const mage = new Mage({
    storage: {get: () => JSON.stringify({[key]: {enabled: true, ...settings}})},
    adapter: {gc: () => gc},
    world: {
      playerPosition: () => ({x: 0, y: 0, z: 7}),
      visibleCreatures: () => creatures,
      isCombatAlive: () => true,
      isShootable: () => true,
    },
    combatAI: {config: {enabled: true}},
    spells: {canCast: () => true, cast: spell => (casts.push(spell), true)},
    coordinator: {request: () => true},
    clock: {timeout() {}},
  });
  const target = creatures[0];
  return {mage, target, turns, casts, face: value => { facing = value; }, plan: () => mage.planner.evaluate(target).winner};
}

test('Client facing casts both Energy Beams without sending turns and rechecks the facing before casting', () => {
  for (const [key, spell] of [['energyBeam', 'Energy Beam'], ['greatEnergyBeam', 'Great Energy Beam']]) {
    const f = fixture(key, {aimMode: 'client', autoTurn: true});
    const candidate = f.plan();
    assert.equal(candidate.hitCount, 2);
    assert.equal(f.mage._executeCandidate(f.target, candidate), true);
    assert.deepEqual(f.casts, [spell]);

    f.face(direction.WEST);
    assert.equal(f.plan(), null);
    assert.equal(f.mage._executeCandidate(f.target, candidate), false);
    assert.deepEqual(f.turns, []);
    assert.deepEqual(f.casts, [spell]);
  }
});

test('Client facing counts the Energy Wave side tiles and respects Min monsters', () => {
  const f = fixture('energyWave', {aimMode: 'client', autoTurn: false, minCount: 3}, [[2, 1], [3, 0], [1, 1]]);
  assert.equal(f.plan(), null);
  f.mage.config.energyWave.minCount = 2;
  const candidate = f.plan();
  assert.deepEqual([...candidate.hitIds], [1, 2]);
  assert.equal(f.mage._executeCandidate(f.target, candidate), true);
  assert.deepEqual(f.casts, ['Energy Wave']);
  assert.deepEqual(f.turns, []);
});

test('saved Auto-turn settings still control bot and manual facing for old profiles', () => {
  const botAim = fixture('energyBeam', {});
  const manual = fixture('energyBeam', {autoTurn: false});
  for (const f of [botAim, manual]) {
    f.face(direction.WEST);
    assert.equal(f.mage._executeCandidate(f.target, f.plan()), false);
    assert.deepEqual(f.casts, []);
  }
  assert.deepEqual(botAim.turns, [direction.EAST]);
  assert.deepEqual(manual.turns, []);
});
