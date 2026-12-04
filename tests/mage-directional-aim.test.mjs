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
  const creatures = positions.map((_, i) => ({
    id: i + 1, type: 1,
    getPosition: () => ({x: positions[i][0], y: positions[i][1], z: 7}),
  }));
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
  return {
    mage, target, turns, casts,
    face: value => { facing = value; },
    moveTarget: (x, y) => { positions[0] = [x, y]; },
    plan: () => mage.planner.evaluate(target).winner,
  };
}

test('Client aim casts both Energy Beams while facing away and rechecks the geometry before casting', () => {
  for (const [key, spell] of [['energyBeam', 'Energy Beam'], ['greatEnergyBeam', 'Great Energy Beam']]) {
    const f = fixture(key, {aimMode: 'client', autoTurn: true});
    f.face(direction.WEST);
    const candidate = f.plan();
    assert.equal(candidate.hitCount, 2);
    assert.equal(f.mage._executeCandidate(f.target, candidate), true);
    assert.deepEqual(f.casts, [spell]);

    f.moveTarget(2, 1);
    assert.equal(f.plan(), null);
    assert.equal(f.mage._executeCandidate(f.target, candidate), false);
    assert.deepEqual(f.turns, []);
    assert.deepEqual(f.casts, [spell]);
  }
});

test('Client aim casts Energy Wave with side hits while facing away and respects Min monsters', () => {
  const f = fixture('energyWave', {aimMode: 'client', autoTurn: false, minCount: 3}, [[2, 1], [3, 0], [1, 1]]);
  f.face(direction.WEST);
  assert.equal(f.plan(), null);
  f.mage.config.energyWave.minCount = 2;
  const candidate = f.plan();
  assert.deepEqual([...candidate.hitIds], [1, 2]);
  assert.equal(f.mage._executeCandidate(f.target, candidate), true);
  assert.deepEqual(f.casts, ['Energy Wave']);
  assert.deepEqual(f.turns, []);

  f.moveTarget(1, 1);
  assert.equal(f.plan(), null);
  assert.equal(f.mage._executeCandidate(f.target, candidate), false);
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
