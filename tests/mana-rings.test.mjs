import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../massebot.js', import.meta.url), 'utf8');
const section = source.slice(source.indexOf('class MB2RingManager'), source.indexOf('// ===== src/13k-mining.js'));
const healing = 3098, life = 3052, other = 50;

function fixture(config = {}) {
  let now = 100000, ring = null;
  const { RingManager } = vm.runInNewContext(section + ';({RingManager:MB2RingManager})', {
    Date: { now: () => now },
    MB2StartLoop() {},
    MB2KnownStat: value => typeof value === 'number' && Number.isFinite(value) ? value : null,
  });
  const player = { soul: 20, manaPct: 65 };
  const items = {
    [healing]: {id: healing, properties: {name: 'ring of healing', slotType: 'ring'}},
    [life]: {id: life, properties: {name: 'life ring', slotType: 'ring'}},
  };
  const client = { itemDefinitionsByCid: items };
  const readings = new Map(), open = new Map(), requests = [], packets = [];
  const canonical = thing => typeof thing === 'number' ? thing : thing.base ?? thing.id;
  const manager = new RingManager({
    storage: {get: () => JSON.stringify({enabled: true, mode: 'mana-rings', ...config}), set() {}},
    adapter: { gc: () => client, playerSnapshot: () => player, exactCountCapability: () => ({ready: true}) },
    events: {emit() {}},
    diagnostics: {warn() {}, error() {}},
    items: {
      findByName: name => Object.values(items).filter(def => def.properties.name === name).map(def => ({cid: def.id, def})),
      searchName: () => [],
      name: ref => items[canonical(ref)]?.properties.name,
    },
    equipment: {
      get: () => ring,
      canonicalCid: canonical,
      matchesCid: (ref, cid) => canonical(ref) === cid,
      equipByCid: cid => (packets.push(['equip', cid]), true),
      toggleByCid: cid => (packets.push(['unequip', cid]), true),
    },
    inventory: {
      exactCountReading(cid, _fluidType, maxAge) {
        const reading = readings.get(cid);
        return reading && now - reading.at <= maxAge ? reading : null;
      },
      countOpenByCid: cid => open.get(cid) ?? 0,
      countExact(cid) {
        return new Promise(resolve => requests.push({cid, resolve}));
      },
    },
  });
  return {
    manager, player, packets, open, requests,
    tick(ms = 1500) {now += ms; manager.tick();},
    wear(cid, transformed = false) {ring = cid == null ? null : {id: transformed ? cid + 5000 : cid, base: cid};},
    reading(cid, count) {readings.set(cid, {cid, count, at: now});},
    async answer(count) {
      const request = requests.shift();
      assert.ok(request);
      readings.set(request.cid, {cid: request.cid, count, at: ++now});
      request.resolve(count);
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

test('a stock reading from closed backpacks switches from Life Ring to Ring of Healing and back once it runs out', async () => {
  const f = fixture();
  f.wear(life, true);
  f.tick();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].cid, healing);
  assert.deepEqual(f.packets, []);
  await f.answer(1);
  f.tick();
  assert.deepEqual(f.packets, [['equip', healing]]);
  f.wear(healing, true);
  f.tick();
  assert.equal(f.manager.state.pending, null);

  f.wear(null);
  f.open.set(life, 3);
  f.tick();
  assert.deepEqual(f.packets, [['equip', healing], ['equip', life]]);
  assert.equal(f.requests[0].cid, healing);
  await f.answer(0);
  f.wear(life, true);
  f.tick();
  assert.equal(f.manager.state.lastReason, 'using-life-ring');
});

test('falling Soul Points can switch a worn Ring of Healing to Life Ring without replacing unrelated rings', () => {
  const f = fixture({healingRingAboveSoul: 5});
  f.wear(healing, true);
  f.open.set(life, 2);
  f.player.soul = 5;
  f.tick();
  assert.deepEqual(f.packets, [['equip', life]]);
  assert.equal(f.manager.state.pending.cid, life);

  const g = fixture();
  g.wear(other);
  g.open.set(healing, 2);
  g.tick();
  assert.deepEqual(g.packets, []);
  assert.equal(g.manager.state.lastReason, 'other-ring-equipped');
});

test('optional ring saving keeps rings off until mana falls below the lower threshold or Soul recovers', () => {
  const f = fixture({pauseManaRingsAtLowSoul: true, equipManaPercent: 60, unequipManaPercent: 75});
  f.wear(healing, true);
  f.open.set(healing, 5);
  f.open.set(life, 4);
  f.player.soul = 3;
  f.player.manaPct = 75;
  f.tick();
  assert.deepEqual(f.packets, [['unequip', healing]]);
  f.wear(null);
  f.player.manaPct = 68;
  f.tick();
  assert.equal(f.manager.state.lastReason, 'mana-rings-paused-low-soul');
  assert.equal(f.packets.length, 1);
  f.player.manaPct = 60;
  f.tick();
  assert.deepEqual(f.packets, [['unequip', healing], ['equip', life]]);
  assert.equal(f.manager.snapshot().soul, 3);
});

test('slot confirmation is tied to the dispatched ring even when the preferred ring changes', () => {
  const f = fixture();
  f.open.set(healing, 20);
  f.open.set(life, 20);
  f.tick();
  f.player.soul = 0;
  f.tick();
  assert.deepEqual(f.packets, [['equip', healing]]);
  assert.equal(f.manager.state.lastReason, 'awaiting-equip-confirmation');
  f.wear(healing, true);
  f.tick();
  assert.deepEqual(f.packets, [['equip', healing], ['equip', life]]);
  assert.equal(f.manager.state.unconfirmedTimeouts, 0);
});

test('Always equip still uses the configured ring name with no Soul Points requirement', () => {
  const f = fixture({mode: 'always', ringName: 'life ring'});
  f.player.soul = null;
  f.tick();
  assert.deepEqual(f.packets, [['equip', life]]);
  assert.deepEqual(f.requests, []);
});
