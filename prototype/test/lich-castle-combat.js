// Запуск: node prototype/test/lich-castle-combat.js
"use strict";
const assert = require("node:assert/strict");

global.window = global;
require("../js/config.js");
require("../js/state.js");
require("../js/sim.js");

const { CONFIG: cfg, Sim: sim, State: state } = DWR;
const dt = 0.025;
const castleRooms = cfg.locations.lichCastle.rooms;

function scenario(enemies) {
  state.reset();
  const run = sim.createRun();
  const roomIndex = castleRooms.find(index => String(cfg.rooms[index].enemies) === String(enemies));
  if (roomIndex === undefined) cfg.rooms.push({ tier: 0, enemies });
  try {
    sim.spawnRoom(run, roomIndex ?? cfg.rooms.length - 1);
  } finally {
    if (roomIndex === undefined) cfg.rooms.pop();
  }
  run.autoSkills.clear();
  run.equipped = new Set(["powerStrike", "preciseShot", "fireball", "fireTornado", "dispel", "taunt"]);
  run.bombsLeft = 1;
  run.noiseBombsLeft = 1;
  for (const hero of Object.values(run.heroes)) {
    hero.atkT = Infinity;
    hero.critChance = 0;
  }
  run.heroes.warrior.rage = cfg.resources.rage.max;
  run.heroes.ranger.focus = cfg.resources.focus.max;
  return run;
}

function advance(run, seconds) {
  for (let t = 0; t < seconds - 1e-9; t += dt) sim.tick(run, dt);
}

function waitFor(run, condition, seconds = 12) {
  for (let t = 0; t < seconds - 1e-9 && !condition(); t += dt) sim.tick(run, dt);
  assert.ok(condition(), "Условие не наступило за отведённое время");
}

function check(name, run) {
  run();
  console.log("PASS", name);
}

check("Обелиск неподвижен, призывает пачки скелетов и соблюдает лимит", () => {
  const run = scenario(["castleObelisk"]);
  const [obelisk] = run.enemies;
  const x = obelisk.x;
  assert.equal(run.enemies.length, 1);
  assert.equal(sim.useInstant(run, "taunt"), false);
  const { maxActive, cooldown, minions } = obelisk.def.summon;
  const active = () => run.enemies.filter(enemy => enemy.alive && enemy.summonedBy === obelisk.uid);
  waitFor(run, () => active().length > 0, 1.6);
  assert.deepEqual(active().map(unit => unit.kind), minions);
  assert.ok(active().every(unit => ["skeletonW", "skeletonA"].includes(unit.kind) && unit.x < x && unit.noLoot));
  for (const unit of active()) unit.atkT = Infinity;
  waitFor(run, () => active().length === maxActive, 6);
  for (const unit of active()) unit.atkT = Infinity;
  advance(run, cooldown * 2);
  assert.equal(active().length, maxActive);
  // Ритуалу нужны два свободных места. После второй потери он возобновляется сразу.
  const [first, second] = active();
  first.alive = false;
  advance(run, cooldown);
  assert.equal(active().length, maxActive - 1);
  assert.ok(!obelisk.ritual);
  second.alive = false;
  waitFor(run, () => active().length === maxActive, obelisk.def.summon.repeatSeconds + 2 * dt);
  assert.equal(obelisk.x, x);
  assert.equal(obelisk.walking, false);
});

check("Обычные удары не бьют обелиск, ручные и автоматические навыки доступны без скелетов", () => {
  const run = scenario(["castleObelisk"]);
  const [obelisk] = run.enemies;
  obelisk.summonT = Infinity;
  const { warrior, ranger } = run.heroes;
  warrior.x = obelisk.x - 100;
  warrior.atkT = ranger.atkT = 0;
  advance(run, 4);
  assert.equal(obelisk.hp, obelisk.maxHp);
  assert.equal(run.attacks.length, 0);
  assert.ok(sim.useTargeted(run, "powerStrike", obelisk.uid));
  assert.ok(sim.useTargeted(run, "fireball", obelisk.uid));
  run.autoSkills.add("preciseShot");
  advance(run, 2);
  const damage = run.combatRoom.heroes;
  assert.ok(damage.warrior.damage.powerStrike.health > 0);
  assert.ok(damage.priest.damage.fireball.health > 0);
  assert.ok(damage.ranger.damage.preciseShot.health > 0);
  assert.equal(obelisk.alive, true);
});

check("Бомба и Огненный смерч ранят одинокий обелиск", () => {
  const run = scenario(["castleObelisk"]);
  const [obelisk] = run.enemies;
  obelisk.summonT = Infinity;
  assert.ok(sim.useGround(run, "bomb", obelisk.x));
  assert.ok(sim.useInstant(run, "fireTornado"));
  advance(run, 5);
  const damage = run.combatRoom.heroes;
  assert.ok(damage.ranger.damage.bomb.health > 0);
  assert.ok(damage.priest.damage.fireTornado.health > 0);
});

check("Базовые атаки нацеливаются на скелетов, а взрыв фаербола задевает обелиск", () => {
  const run = scenario(["castleObelisk"]);
  const [obelisk] = run.enemies;
  waitFor(run, () => run.enemies.length > 1);
  const skeleton = run.enemies.at(-1);
  const distance = Math.abs(skeleton.x - obelisk.x);
  assert.ok(distance <= 110);
  const { ranger } = run.heroes;
  ranger.atkT = 0;
  sim.tick(run, dt);
  assert.equal(run.attacks.find(attack => attack.kind === "arrow")?.target.summonedBy, obelisk.uid);
  run.stats.fireballBlast = 7;
  assert.ok(sim.useTargeted(run, "fireball", skeleton.uid));
  advance(run, 2);
  assert.equal(obelisk.hp, obelisk.maxHp - 7);
});

check("Аура действует в своём радиусе при оглушении, смерть сменяет её меньшим взрывом", () => {
  const run = scenario(["plagueZombie"]);
  const [zombie] = run.enemies;
  const { warrior, ranger, priest } = run.heroes;
  const { plagueAura: aura, deathBurst: burst } = zombie.def;
  assert.ok(aura.radius > burst.radius);
  zombie.x = 900;
  warrior.x = zombie.x - burst.radius + 20;
  priest.x = zombie.x - (aura.radius + burst.radius) / 2;
  ranger.x = zombie.x - aura.radius - 20;
  sim.applyStatus(warrior, "stunned", 10);
  sim.applyStatus(zombie, "stunned", 10);
  advance(run, aura.tickSec);
  assert.ok(warrior.hp < warrior.maxHp && priest.hp < priest.maxHp);
  assert.equal(ranger.hp, ranger.maxHp);
  const priestHp = priest.hp;
  zombie.hp = 1;
  assert.ok(sim.useTargeted(run, "preciseShot", zombie.uid));
  waitFor(run, () => zombie.deathBurst);
  const warriorHp = warrior.hp;
  assert.ok(sim.inBattle(run));
  advance(run, burst.windup + dt);
  assert.equal(priest.hp, priestHp);
  assert.ok(warrior.hp < warriorHp);
  assert.ok(run.fx.some(effect => effect.type === "plagueBurst" && effect.radius === burst.radius));
  assert.equal(sim.inBattle(run), false);
});

check("При телепорте снаряд проходит мимо скрытой банши, после переноса она снова доступна", () => {
  const run = scenario(["castleBanshee"]);
  const [banshee] = run.enemies;
  banshee.bansheeTeleportT = 0;
  const fromX = banshee.x;
  sim.tick(run, dt);
  assert.equal(sim.specialAttackKey(banshee), "bansheeTeleport");
  assert.equal(banshee.x, fromX);
  assert.ok(sim.useTargeted(run, "fireball", banshee.uid));
  waitFor(run, () => run.attacks.some(attack => attack.kind === "fire" && attack.startX !== null));
  assert.ok(sim.targetable(banshee));
  waitFor(run, () => banshee.attack?.hidden);
  assert.equal(banshee.x, fromX);
  assert.equal(sim.targetable(banshee), false);
  assert.equal(sim.useTargeted(run, "preciseShot", banshee.uid), false);
  assert.ok(sim.inBattle(run));
  waitFor(run, () => banshee.attack?.hit);
  assert.equal(sim.targetable(banshee), false);
  assert.ok(Math.abs(banshee.x - fromX) > 184 && banshee.x < cfg.canvas.w);
  assert.ok(run.fx.some(effect => effect.type === "bansheeTeleport" && effect.fromX === fromX && effect.x === banshee.x));
  waitFor(run, () => !run.attacks.some(attack => attack.kind === "fire"));
  assert.equal(sim.targetable(banshee), false);
  assert.equal(banshee.hp, banshee.maxHp);
  waitFor(run, () => sim.targetable(banshee));
  assert.ok(sim.useTargeted(run, "preciseShot", banshee.uid));
  waitFor(run, () => banshee.hp < banshee.maxHp);
});

check("Ближний удар банши отнимает ресурс каждого класса", () => {
  for (const [id, resource] of [["warrior", "rage"], ["ranger", "focus"], ["priest", "mana"]]) {
    const run = scenario(["castleBanshee"]);
    const [banshee] = run.enemies;
    const hero = run.heroes[id];
    for (const unit of Object.values(run.heroes)) unit.alive = unit === hero;
    banshee.x = hero.x + banshee.def.stopRange;
    banshee.atkT = 0;
    hero[resource] = 4;
    waitFor(run, () => run.fx.some(effect => effect.type === "bansheeDrain"));
    const effect = run.fx.find(effect => effect.type === "bansheeDrain");
    assert.equal(effect.unit, hero);
    assert.equal(effect.resource, resource);
    assert.ok(effect.amount >= 4);
    assert.equal(hero[resource], 0);
  }
});

check("Крик оглушает весь отряд на 3 секунды, шумовая бомба прерывает подготовку", () => {
  for (const interrupt of [false, true]) {
    const run = scenario(["castleBanshee"]);
    const [banshee] = run.enemies;
    banshee.bansheeTeleportT = Infinity;
    banshee.bansheeScreamT = 0;
    sim.tick(run, dt);
    assert.equal(sim.specialAttackKey(banshee), "bansheeScream");
    if (interrupt) assert.ok(sim.useGround(run, "noiseBomb", banshee.x));
    waitFor(run, () => run.fx.some(effect => effect.type === (interrupt ? "castInterrupted" : "bansheeScream")));
    for (const hero of Object.values(run.heroes)) assert.equal(hero.effects.get("stunned")?.left, interrupt ? undefined : 3);
  }
});

check("Жрец атакует некротической магией, отражает урон и теряет отражение от рассеивания", () => {
  const run = scenario(["lichPriest"]);
  const [priest] = run.enemies;
  waitFor(run, () => run.attacks.some(attack => attack.kind === "necroticOrb"));
  waitFor(run, () => priest.effects.has("swampReflect"));
  assert.ok(sim.useTargeted(run, "fireball", priest.uid));
  waitFor(run, () => run.fx.some(effect => effect.type === "swampReflect"));
  assert.equal(priest.hp, priest.maxHp);
  waitFor(run, () => !run.heroes.priest.attackPose);
  assert.ok(sim.useDispel(run, priest.uid));
  waitFor(run, () => !priest.effects.has("swampReflect"));
});

check("Жрец поднимает максимум троих, в том числе зомби", () => {
  const run = scenario(["lichPriest", "plagueZombie", "skeletonW", "skeletonA", "skeletonW"]);
  const [priest, ...corpses] = run.enemies;
  priest.x = 1080;
  priest.atkT = Infinity;
  for (const unit of corpses) {
    unit.x = 800;
    unit.hp = 1;
    sim.applyStatus(unit, "stunned", 10);
  }
  assert.ok(sim.useGround(run, "bomb", 800));
  waitFor(run, () => priest.raiseCount === 3);
  const raised = run.enemies.filter(enemy => enemy.reanimated);
  assert.equal(raised.length, 3);
  assert.ok(raised.every(enemy => enemy.noLoot));
  assert.ok(raised.some(enemy => enemy.kind === "plagueZombie"));
  assert.equal(corpses.filter(enemy => enemy.raised).length, 3);
  for (const unit of raised) {
    unit.hp = 1;
    unit.x = 800;
    sim.applyStatus(unit, "stunned", 10);
  }
  run.bombsLeft = 1;
  assert.ok(sim.useGround(run, "bomb", 800));
  advance(run, 2);
  assert.ok(raised.every(unit => !unit.alive));
  advance(run, 4);
  assert.equal(priest.raiseCount, 3);
  assert.equal(run.enemies.filter(enemy => enemy.reanimated).length, 3);
});

check("Жрец может поднять того же зомби трижды, прерванный ритуал лимит не расходует", () => {
  const run = scenario(["plagueZombie", "lichPriest"]);
  const [first, priest] = run.enemies;
  priest.x = 1080;
  priest.atkT = Infinity;
  let zombie = first;
  function killZombie() {
    zombie.x = 800;
    zombie.hp = 1;
    sim.applyStatus(zombie, "stunned", 10);
    run.bombsLeft = 1;
    assert.ok(sim.useGround(run, "bomb", zombie.x));
  }
  for (let count = 1; count <= 3; count++) {
    killZombie();
    waitFor(run, () => priest.ritual?.corpse === zombie);
    if (count === 1) {
      assert.ok(sim.useGround(run, "noiseBomb", priest.x));
      waitFor(run, () => !priest.ritual);
      assert.equal(zombie.raiseBy, null);
      assert.equal(priest.raiseCount ?? 0, 0);
    }
    waitFor(run, () => priest.raiseCount === count);
    zombie = run.enemies.at(-1);
    assert.equal(zombie.kind, "plagueZombie");
    assert.equal(zombie.alive, true);
  }
  killZombie();
  advance(run, 6);
  assert.equal(zombie.alive, false);
  assert.equal(priest.raiseCount, 3);
  assert.ok(!priest.ritual);
});
