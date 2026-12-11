// Запуск: node prototype/test/lich-final-combat.js
"use strict";
const assert = require("node:assert/strict");
global.window = global;
require("../js/config.js");
require("../js/state.js");
require("../js/sim.js");
require("../js/forge-motion.js");

const { Sim, State, CONFIG } = DWR;
const dt = 0.025;
function scenario(planSeen = true) {
  State.reset();
  const run = Sim.createRun();
  run.lichFinal = { planSeen };
  const rooms = CONFIG.locations.lichCastle.rooms;
  Sim.spawnRoom(run, rooms[rooms.length - 1]);
  run.equipped = new Set(["fireball", "preciseShot", "powerStrike", "hunterMark", "block", "multishot", "fireTornado", "bomb"]);
  run.autoSkills.clear();
  for (const hero of Object.values(run.heroes)) {
    hero.atkT = Infinity;
    hero.critChance = 0;
  }
  run.heroes.warrior.hp = run.heroes.warrior.maxHp = 10000;
  run.heroes.ranger.focus = CONFIG.resources.focus.max;
  run.heroes.warrior.rage = CONFIG.resources.rage.max;
  run.bombsLeft = 1;
  const [boss] = run.enemies;
  assert.equal(boss.kind, "castleLich");
  return { run, boss };
}
function advance(run, seconds) {
  for (let t = 0; t < seconds - 1e-9; t += dt) Sim.tick(run, dt);
}
function until(run, condition, maxSeconds = 12) {
  for (let t = 0; t < maxSeconds && !condition(); t += dt) Sim.tick(run, dt);
  assert.ok(condition(), "Условие боя не наступило");
}
function expose(run, boss) {
  boss.summonT = boss.drainT = Infinity;
  boss.hp = boss.maxHp * boss.def.finalDuel.exposeAt + 1;
  assert.ok(Sim.useTargeted(run, "preciseShot", boss.uid));
  until(run, () => boss.amulet);
  return boss.amulet;
}
function check(name, test) {
  test();
  console.log("PASS", name);
}

check("Некротический луч и ровно одна активная волна скелетов", () => {
  const { run, boss } = scenario();
  until(run, () => run.fx.some(f => f.type === "necroticBeam" && f.caster === boss));
  until(run, () => run.enemies.length === 4);
  assert.deepEqual(run.enemies.slice(1).map(unit => unit.kind), boss.def.summon.minions);
  boss.drainT = Infinity;
  boss.summonT = 0;
  advance(run, 4);
  assert.equal(run.enemies.length, 4);
  run.enemies[1].alive = false;
  advance(run, 4);
  assert.equal(run.fx.filter(f => f.type === "summon" && f.caster === boss).length, 1);
  assert.ok(run.enemies.filter(e => e.summonedBy === boss.uid && e.alive).length <= 3);
});

check("Похищение даёт три импульса, лечит только на снятое с учётом блока и щита здоровье", () => {
  const { run, boss } = scenario();
  const warrior = run.heroes.warrior;
  boss.hp -= 500;
  const initial = boss.hp;
  boss.atkT = boss.summonT = Infinity;
  boss.drainT = 0;
  until(run, () => Sim.specialAttackKey(boss) === "lifeDrain");
  assert.equal(boss.attack.lockedTarget, warrior);
  warrior.blockT = 5;
  warrior.effects.set("healBarrier", { id: "healBarrier", capacity: 6, left: 5 });
  until(run, () => run.fx.filter(f => f.type === "necroticBeam").length === 3);
  const lost = warrior.maxHp - warrior.hp;
  assert.ok(lost > 0 && lost < boss.def.finalDuel.drain.damage);
  assert.equal(boss.hp - initial, lost);
});

check("Вторая фаза готовит залп только вслед за призывом, убийство слуги защищает раненого", () => {
  const { run, boss } = scenario();
  boss.summonT = boss.drainT = boss.atkT = Infinity;
  boss.hp = boss.maxHp / 2 + 1;
  assert.ok(Sim.useTargeted(run, "fireball", boss.uid));
  until(run, () => boss.secondPhase);
  advance(run, 6);
  assert.equal(boss.attack, null);
  boss.summonT = 0;
  until(run, () => run.enemies.length === 4);
  advance(run, 3.9);
  assert.notEqual(boss.attack?.swampMove, "swampVolley");
  until(run, () => boss.attack?.swampMove === "swampVolley");
  const minion = run.enemies[1];
  minion.hp = 1;
  run.heroes.ranger.hp = 1;
  assert.ok(Sim.useTargeted(run, "preciseShot", minion.uid));
  until(run, () => run.fx.some(f => f.type === "swampVolleyShielded"));
  assert.equal(run.fx.find(f => f.type === "swampVolleyShielded").unit.id, "ranger");
});

check("Непрочитанный план уводит Лича в портал без записи победы и сохраняет монеты", () => {
  const { run, boss } = scenario(false);
  State.beginRaid("lichCastle", false);
  State.reachRaidBoss();
  const initialCoins = State.data.coins;
  run.stats.fireDmg = boss.maxHp * 2;
  assert.ok(Sim.useTargeted(run, "fireball", boss.uid));
  until(run, () => boss.escape);
  assert.equal(boss.hp, boss.maxHp * 0.1);
  assert.equal(run.over, null);
  until(run, () => run.over);
  assert.equal(boss.escape.finished, true);
  assert.deepEqual(run.events.map(e => [e.type, e.outcome]), [["lichFinale", "unknown"]]);
  assert.equal(State.finishLichRaid(run.events[0].outcome, 14), true);
  assert.equal(State.data.coins, initialCoins + 14);
  assert.equal(State.data.raidStats.active, null);
  assert.equal(State.data.raidStats.win, 0);
  assert.equal(State.data.raidStats.retreat, 0);
  assert.equal(State.data.lichCastleDone, false);
  assert.equal(State.data.lichFinalRoute, null);
  assert.deepEqual(State.data.lichEndings, []);
});

check("Сильный крит проходит порог второй фазы и открывает амулет на 10% здоровья", () => {
  const { run, boss } = scenario();
  run.stats.fireDmg = boss.maxHp * 2;
  run.heroes.priest.critChance = 1;
  assert.ok(Sim.useTargeted(run, "fireball", boss.uid));
  until(run, () => boss.amulet);
  assert.equal(boss.secondPhase, true);
  assert.equal(boss.alive, true);
  assert.equal(boss.hp, boss.maxHp * 0.1);
  assert.equal(run.over, null);
  assert.deepEqual(run.events, []);
});

check("Если Лич убивает отряд, сохраняется обычный вайп", () => {
  const { run } = scenario();
  State.beginRaid("lichCastle", false);
  State.reachRaidBoss();
  for (const hero of Object.values(run.heroes)) hero.hp = 1;
  until(run, () => run.over, 30);
  assert.equal(run.over, "wipe");
  assert.ok(run.events.some(event => event.type === "wipe"));
  assert.ok(run.events.every(event => event.type !== "lichFinale"));
  State.markRaidWipe();
  State.finishRaid("wipe");
  assert.equal(State.data.raidStats.wipe, 1);
  assert.equal(State.data.raidStats.locations.lichCastle.wipe, 1);
  assert.deepEqual(State.data.raidStats.recentOutcomes, ["wipe"]);
  assert.equal(State.data.lichCastleDone, false);
  assert.deepEqual(State.data.lichEndings, []);
});

check("Все пять дальнобойных атакующих навыков могут разбить амулет", () => {
  for (const skill of ["fireball", "preciseShot", "multishot", "fireTornado", "bomb"]) {
    const { run, boss } = scenario();
    const amulet = expose(run, boss);
    amulet.hp = 1;
    run.skillCooldowns.clear();
    run.heroes.ranger.focus = CONFIG.resources.focus.max;
    until(run, () => !run.heroes.ranger.attackPose && !run.attacks.length);
    if (skill === "bomb") assert.ok(Sim.useGround(run, skill, amulet.x));
    else if (skill === "fireTornado") assert.ok(Sim.useInstant(run, skill));
    else if (skill === "multishot") {
      run.heroes.ranger.atkT = 0;
      Sim.setAuto(run, skill, true);
    } else assert.ok(Sim.useTargeted(run, skill, amulet.uid));
    until(run, () => run.over, 9);
    assert.ok(boss.reducedToAsh, skill);
  }
});

check("При повороте Лича прицел и снаряд совпадают с камнем на груди в кадре каста", () => {
  for (const facing of [-1, 1]) {
    const { run, boss } = scenario();
    boss.atkT = Infinity;
    boss.facing = facing;
    const amulet = expose(run, boss);
    const pose = DWR.ForgeMotion.lichWindowPose;
    const chest = DWR.ForgeMotion.lichChestPoint(boss, pose.pose, pose.poseT);
    const center = Sim.amuletCenter(amulet);
    // Камень расположен в (171, 114) относительно угла кадра. Опора — (187, 198).
    assert.ok(Math.abs(center.x - (boss.x + facing * 16 * boss.h / 132)) < 1e-8);
    assert.ok(Math.abs(center.y + 84 * boss.h / 132) < 1e-8);
    assert.ok(Math.hypot(center.x - chest.x, center.y - chest.y) < 1e-8);
    assert.ok(Sim.useTargeted(run, "fireball", amulet.uid));
    until(run, () => run.fx.some(f => f.type === "fireImpact"));
    const hit = run.fx.find(f => f.type === "fireImpact");
    assert.ok(Math.hypot(hit.x - chest.x, hit.y - chest.y) < 1e-8);
  }
});

check("Амулет сохраняет здоровье между окнами, его разрушение засчитывает победу", () => {
  const { run, boss } = scenario();
  State.beginRaid("lichCastle", false);
  State.reachRaidBoss();
  const initialCoins = State.data.coins;
  const amulet = expose(run, boss);
  assert.equal(boss.amuletWindow, 10);
  assert.equal(Sim.useTargeted(run, "fireball", boss.uid), false);
  assert.equal(Sim.useTargeted(run, "powerStrike", amulet.uid), false);
  assert.equal(Sim.useTargeted(run, "hunterMark", amulet.uid), false);
  assert.ok(Sim.useTargeted(run, "fireball", amulet.uid));
  run.heroes.ranger.atkT = run.heroes.warrior.atkT = 0;
  advance(run, 9.975);
  const remaining = amulet.hp;
  assert.equal(remaining, amulet.maxHp - CONFIG.skills.fireball.dmg);
  assert.equal(boss.hp, boss.maxHp * 0.1);
  run.heroes.ranger.atkT = run.heroes.warrior.atkT = Infinity;
  advance(run, dt);
  assert.equal(amulet.alive, false);
  assert.equal(boss.amuletWindow, 0);
  assert.equal(boss.hp, boss.maxHp * 0.25);
  run.heroes.ranger.focus = CONFIG.resources.focus.max;
  const next = expose(run, boss);
  assert.notEqual(amulet.uid, next.uid);
  assert.equal(next.hp, remaining);
  assert.equal(Sim.useTargeted(run, "fireball", amulet.uid), false);
  run.stats.fireDmg = remaining;
  assert.ok(Sim.useTargeted(run, "fireball", next.uid));
  until(run, () => run.over);
  assert.equal(boss.reducedToAsh, true);
  assert.equal(boss.alive, false);
  assert.deepEqual(run.events.map(e => [e.type, e.outcome]), [["lichFinale", "victory"]]);
  assert.equal(State.finishLichRaid(run.events[0].outcome, 114), true);
  assert.equal(State.data.coins, initialCoins + 114);
  assert.equal(State.data.raidStats.win, 1);
  assert.equal(State.data.raidStats.locations.lichCastle.bossVictories, 1);
  assert.equal(State.data.lichCastleDone, true);
  assert.equal(State.data.lichFinalRoute, "victory");
  assert.deepEqual(State.data.lichEndings, ["victory"]);
});

check("Старые концовки остаются в истории, а новые попытки могут записать только победу", () => {
  State.restore({ lichCastleDone: true, lichFinalRoute: "priestess", lichEndings: ["fear", "priestess"] });
  State.beginRaid("lichCastle", false);
  assert.equal(State.finishLichRaid("fear"), false);
  assert.equal(State.finishLichRaid("priestess"), false);
  assert.equal(State.data.lichFinalRoute, "priestess");
  assert.deepEqual(State.data.lichEndings, ["fear", "priestess"]);
  assert.equal(State.finishLichRaid("victory"), true);
  assert.equal(State.data.lichFinalRoute, "victory");
  assert.deepEqual(State.data.lichEndings, ["fear", "priestess", "victory"]);
});
