import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../massebot.js', import.meta.url), 'utf8');
function slice(begin, end) {
  return source.slice(source.indexOf(begin), source.indexOf(end));
}
const { Mage, World } = vm.runInNewContext([
  slice('class MB2WorldService', '// ===== src/06a-world-frame.js'),
  slice('class MB2ClassCombatBase', '// ===== src/13ec-combat-knowledge.js'),
  slice('class MB2MageOffensePlanner', '// ===== src/13g-knight-combat.js'),
  '({Mage: MB2MageCombat, World: MB2WorldService})',
].join('\n'), {
  CONST: {TYPES: {MONSTER: 1}},
  MB2Native: {raw: value => value},
  MB2SpellService: {isSuddenDeathRuneName: () => false},
  MB2StartLoop() {},
});

function monster(id, x, y, {z = 7, name = 'Skeleton', alive = true} = {}) {
  return {id, name, alive, type: 1, getPosition: () => ({x, y, z})};
}

function fixture(creatures, {walls = [], explosion = {}, gfb = {}} = {}) {
  const casts = [], damage = [];
  const world = {
    creatures: () => creatures,
    isCombatAlive: creature => creature.alive,
    playerPosition: () => ({x: 0, y: 0, z: 7}),
    standInfo: ({x, y}) => ({loaded: true, blocksShot: walls.some(p => p.x === x && p.y === y)}),
    _pos: p => p,
    traceLine: World.prototype.traceLine,
  };
  const mage = new Mage({
    storage: {get: () => JSON.stringify({explosion: {enabled: true, ...explosion}, gfb})},
    world,
    items: {findByName: () => [{cid: 42}]},
    inventory: {
      countOpenExact: () => 1,
      useByCidAt(cid, position) {casts.push({cid, position: {...position}}); return true;},
    },
    combatAI: {config: {enabled: true}},
    cooldowns: {runeAttack: () => ({remainingMs: 0})},
    combatKnowledge: {
      canDamage: (creature, element) => element !== 'fire' || creature.name !== 'Fire Elemental',
      scoreTargets: hits => ({damageScore: hits.length}),
    },
    coordinator: {request: () => true},
    clock: {timeout() {}},
    damageTracker: {arm: entry => damage.push(entry)},
  });
  return {mage, casts, damage};
}

test('Explosion casts on the empty tile between two monsters and records both expected hits', () => {
  const target = monster(1, 4, 0);
  const {mage, casts, damage} = fixture([target, monster(2, 6, 0)]);
  const {winner} = mage.planner.evaluate(target);

  assert.equal(winner.id, 'explosion');
  assert.equal(winner.type, 'rune-position');
  assert.equal(winner.element, 'physical');
  assert.equal(winner.hitCount, 2);
  assert.equal(mage._executeCandidate(target, winner), true);
  assert.deepEqual(casts, [{cid: 42, position: {x: 5, y: 0, z: 7}}]);
  assert.equal(damage[0].expectedHitCount, 2);
  assert.deepEqual([...damage[0].expectedTargetIds], [1, 2]);
});

test('Explosion counts the center and four cardinal neighbors and excludes diagonals', () => {
  const target = monster(1, 5, 1, {name: 'Fire Elemental'});
  const {mage} = fixture([
    target, monster(2, 5, 0), monster(3, 6, 1), monster(4, 5, 2), monster(5, 4, 1),
    monster(6, 6, 2), monster(7, 5, 1, {z: 8}), monster(8, 5, 1, {alive: false}),
  ]);
  const {winner} = mage.planner.evaluate(target);

  assert.deepEqual({...winner.position}, {x: 5, y: 1, z: 7});
  assert.deepEqual([...winner.hitIds], [1, 2, 3, 4, 5]);
  assert.equal(winner.hitCount, 5);
});

test('Explosion skips blocked impact tiles and honors its monster filter', () => {
  const target = monster(1, 4, 0);
  const {mage} = fixture([target, monster(2, 6, 0), monster(3, 4, 2, {name: 'Rat'})], {
    walls: [{x: 5, y: 0}],
    explosion: {monsterMode: 'only', monsters: ['Skeleton']},
  });
  const {winner, explosion} = mage.planner.evaluate(target);

  assert.notDeepEqual({...winner.position}, {x: 5, y: 0, z: 7});
  assert.deepEqual([...winner.hitIds], [1]);
  assert.equal(explosion.best.diagnostics.rejected['impact-blocks-projectile'], 1);
});

test('GFB keeps its 29-tile fire area and can still fire without a selected target', () => {
  const target = monster(1, 5, 0);
  const {mage} = fixture([target, monster(2, 2, 0), monster(3, 7, 2), monster(4, 5, 1, {name: 'Fire Elemental'})], {
    gfb: {enabled: true},
  });

  const {winner, gfb, explosion} = mage.planner.evaluate(null);
  assert.equal(winner.id, 'gfb');
  assert.equal(winner.element, 'fire');
  assert.deepEqual([...winner.hitIds], [1, 2, 3]);
  assert.equal(gfb.best.diagnostics.shape, 'gfb-29');
  assert.equal(explosion.reason, 'no-target');
  assert.equal(mage.planner.evaluate(target).winner.id, 'gfb');
});
