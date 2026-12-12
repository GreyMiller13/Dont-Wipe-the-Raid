// Запуск: node prototype/test/frost-pass.js [--mechanics | --balance | --ancient | --save]
"use strict";
const assert = require("node:assert/strict");

global.window = global;
require("../js/config.js");
require("../js/state.js");
require("../js/sim.js");

const { CONFIG: cfg, Sim: sim, State: state } = DWR;
const dt = 0.025;

function randomWith(seed, fn) {
  const original = Math.random;
  Math.random = typeof seed === "function" ? seed : () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

const panel = ["heal", "block", "taunt", "potion", "dispel", "fireball", "fireTornado", "massHeal", "noiseBomb", "preciseShot"];
const entryPlan = {
  panelSlots: 5, wHp: 10, wArmor: 3, wDmg: 9, wTempo: 3, wRageKill: 2,
  rDmg: 10, rSpeed: 6, rFocusKill: 2, rFocusRegen: 1, rPrecision: 2, preciseBoss: 2,
  healPow: 8, healHaste: 4, healWard: 1, fireballUnlock: 1, manaPool: 2, manaRegen: 3,
  manaOnKill: 2, manaOnRoom: 2, fireDmg: 3, pHp: 3, rHp: 3,
  potionStock: 4, potionStr: 2, noiseBombStock: 2, blockDur: 2
};
const nextPlan = {
  ...entryPlan, wHp: 10, wArmor: 4, wDmg: 10, wTempo: 3, wRageRegen: 2,
  rDmg: 10, rSpeed: 7, rFocusRegen: 2, rPrecision: 3, preciseBoss: 2,
  healPow: 8, healHaste: 4, healWard: 2, manaRegen: 3, manaOnKill: 2, manaOnRoom: 3,
  fireDmg: 3, pHp: 4, rHp: 4, potionStock: 4
};
const plans = [
  { name: "Основа", ranks: entryPlan },
  { name: "Усиление", ranks: nextPlan },
  { name: "Специализация", ranks: { ...nextPlan, rSpeed: 9, healPow: 10, wTempo: 4,
    massHealHaste: 2, massHealCost: 1, fireTornadoHaste: 2, fireTornadoDamage: 2,
    fireDmg: 4, manaOnKill: 3, manaOnRoom: 4, manaPool: 3, potionStock: 5,
    rPrecision: 4, preciseBoss: 3, noiseBombStock: 3, blockHeal: 2 } }
];

function buyRanks(id, rank) {
  if (state.nodeCount(id) >= rank) return;
  const { parent, requiresLevel } = state.nodeDef(id);
  if (parent) buyRanks(parent, requiresLevel);
  while (state.nodeCount(id) < rank) assert.ok(state.buyNode(id), `Не куплен узел ${id}`);
}

function prepareRaid(location, plan) {
  state.reset();
  const predecessors = [];
  for (let id = cfg.locations[location].unlockAfter; id; id = cfg.locations[id].unlockAfter) predecessors.unshift(id);
  for (const id of predecessors) {
    state.completeLocation(id);
    assert.ok(state.openTreasure(id));
  }
  if (predecessors.includes("swamp")) assert.ok(state.takeLichDiary("swamp"));
  if (predecessors.includes("ancientMagic")) assert.ok(state.takeRuneManuscript("ancientMagic"));
  assert.ok(state.locationUnlocked(location));
  // Кампания до рейда уже пройдена. Точный бюджет показывает цена купленных рангов.
  state.data.coins = 40000;
  for (const [id, rank] of Object.entries(plan.ranks)) buyRanks(id, rank);
  for (const id of panel) if (!state.hasSkill(id)) buyRanks(id, 1);
  assert.equal(state.data.panel.length, panel.length);
  assert.ok(panel.every(state.hasSkill));
  state.data.panel = panel.slice();
  for (const id of panel) if (cfg.skills[id].auto) state.setAuto(id, false);
  return { ...state.data.upgradeSpent };
}

const fraction = hero => hero.hp / hero.maxHp;
const livingHeroes = run => Object.values(run.heroes).filter(hero => hero.alive);
const isCasting = (enemy, id) => !enemy.attack?.hit && sim.specialAttackKey(enemy) === id;

function decide(run, room, tactics) {
  const { warrior, priest } = run.heroes;
  const heroes = livingHeroes(run).sort((a, b) => fraction(a) - fraction(b));
  const active = run.enemies.filter(sim.targetable);
  const target = heroes[0];
  if (!target || !active.length) return;
  const beam = active.find(enemy => isCasting(enemy, "silverSentinelBeam"));
  const iceArea = active.find(enemy => isCasting(enemy, "iceVortex") || isCasting(enemy, "iceBreath"));
  const yetiArea = active.find(enemy => isCasting(enemy, "yetiSlam") || isCasting(enemy, "yetiRoar"));
  const howl = active.find(enemy => isCasting(enemy, "packCall") && enemy.hp > 55);
  const lateRoom = room.tier >= 2 && run.noiseBombsLeft > 2 && fraction(target) < 0.9;
  const frostInterrupt = room.boss ? iceArea : lateRoom && (yetiArea ?? (active.length >= 3 ? howl : undefined));
  const interrupt = beam ?? (tactics ? frostInterrupt : undefined);
  if (interrupt && run.noiseBombsLeft > 0 && !run.bombThrows.some(bomb => bomb.id === "noiseBomb")) {
    const { t, windup } = interrupt.attack;
    if (t >= 0.12 && windup - t > cfg.skills.noiseBomb.flight + dt &&
        (room.boss || run.noiseBombsLeft > 1)) sim.useGround(run, "noiseBomb", interrupt.x);
  }
  const impendingArea = beam || tactics && (iceArea || yetiArea) || active.some(enemy => isCasting(enemy, "silverSentinelDischarge"));
  if (fraction(warrior) < 0.68 || impendingArea && fraction(warrior) < 0.86) sim.useInstant(run, "block");
  if (active.some(enemy => enemy.flanking && !enemy.taunted)) sim.useInstant(run, "taunt");
  if (fraction(target) < (room.boss ? 0.43 : 0.3)) sim.usePotion(run, target.id);

  const frozen = heroes.find(hero => hero.effects.get("frozen")?.left > 1.05);
  const tankControl = active.length >= 2 && (warrior.effects.get("stunned")?.left > 1.35 || warrior.effects.has("dryadVines"));
  const buffed = active.find(sim.canDispelEnemy);
  if (tactics && frozen) sim.useDispel(run, frozen.id);
  else if (tactics && tankControl && priest.mana >= 20) sim.useDispel(run, warrior.id);
  if (buffed && tactics && priest.mana >= 20) sim.useDispel(run, buffed.uid);

  const missing = heroes.map(hero => hero.maxHp - hero.hp);
  const massHeal = cfg.skills.massHeal.heal + run.stats.massHealPower;
  if (missing.filter(hp => hp >= massHeal * 0.7).length >= 2 &&
      (fraction(target) < 0.75 || missing.every(hp => hp >= massHeal * 0.55))) sim.useInstant(run, "massHeal");
  if (target.maxHp - target.hp >= priest.heal * 0.66 || fraction(target) < 0.57) sim.useHeal(run, target.id);

  const priority = active.find(enemy => enemy.kind === "sealKeeper") ?? sim.nearestEnemy(run, warrior.x);
  if (!priority) return;
  if (priority.hp > 38 || priority.armor > 0) sim.useTargeted(run, "preciseShot", priority.uid);
  if (priest.mana >= sim.skillStatus(run, "fireTornado").cost + (room.boss ? 17 : 10) &&
      fraction(target) >= 0.63 && (room.boss || active.length >= 2)) sim.useInstant(run, "fireTornado");
  if (priest.mana >= (room.boss ? 12 : 6) && priority.hp >= 21) sim.useTargeted(run, "fireball", priority.uid);
}

function canLeaveCombat(run) {
  return !sim.inBattle(run) && !run.heroes.warrior.returnToFormation && !sim.hasHeroDamageEffect(run) &&
    !livingHeroes(run).some(hero => hero.effects.has("frozen") || hero.effects.has("riftImpaled")) &&
    !run.bombThrows.length && !run.groundWaves.length && !run.tornadoes.some(tornado => !tornado.caster.id) &&
    !run.attacks.some(attack => attack.target.id && attack.target.alive && !attack.resolved && !attack.cancelled) &&
    !(run.heroes.priest.attackPose?.spell && !run.heroes.priest.attackPose.released);
}

function raid(location, seed, tactics) {
  return randomWith(seed, () => {
    const loc = cfg.locations[location];
    const run = sim.createRun(location);
    const result = { cleared: 0, failedRoom: null, timedOut: false, raidSeconds: 0, bossSeconds: null, bossHp: null,
      survivors: 0, potions: 0, noiseBombs: 0 };
    const potions = run.potionsLeft, noiseBombs = run.noiseBombsLeft;
    let coins = 0;
    state.beginRaid(location, false);
    for (const [level, index] of loc.rooms.entries()) {
      const room = cfg.rooms[index];
      sim.spawnRoom(run, index);
      if (room.boss) state.reachRaidBoss();
      let ticks = 0;
      while (!run.over && !canLeaveCombat(run) && ticks < 220 / dt) {
        if (ticks % 6 === 0 && sim.inBattle(run)) decide(run, room, tactics);
        sim.tick(run, dt);
        state.advanceRaidTime(dt);
        for (const event of run.events) {
          if (event.type !== "kill") continue;
          if (!event.unit.noLoot) coins += event.boss ? loc.loot.boss : loc.loot.normal;
          if (event.boss) state.completeLocation(location);
        }
        run.fx.length = run.events.length = 0;
        ticks++;
      }
      if (room.boss) {
        result.bossSeconds = state.data.raidStats.locations[location].bestBossSeconds ?? ticks * dt;
        const boss = run.enemies.find(enemy => enemy.boss);
        result.bossHp = Math.round(100 * boss.hp / boss.maxHp);
      }
      if (run.over || !canLeaveCombat(run)) {
        result.failedRoom = level + 1;
        result.timedOut = !run.over && ticks >= 220 / dt;
        break;
      }
      result.cleared++;
      const { priest } = run.heroes;
      // Как на экране рейда: можно дождаться готовности лечения и потратить оставшуюся ману.
      for (let t = 0; !room.boss && t < 10 && priest.alive && priest.mana >= sim.skillStatus(run, "heal").cost; t += dt) {
        const allies = livingHeroes(run).sort((a, b) => fraction(a) - fraction(b));
        const target = allies.find(hero => hero.maxHp - hero.hp >= priest.heal * 0.55);
        if (!target) break;
        sim.useHeal(run, target.id);
        sim.tick(run, dt);
        state.advanceRaidTime(dt);
        run.fx.length = run.events.length = 0;
      }
    }
    if (result.failedRoom === null) {
      sim.spawnRoom(run, loc.treasure);
      assert.ok(state.openTreasure(location));
      if (location === "ancientMagic") assert.ok(state.takeRuneManuscript(location));
      coins += loc.loot.chest;
    }
    result.survivors = livingHeroes(run).length;
    result.potions = potions - run.potionsLeft;
    result.noiseBombs = noiseBombs - run.noiseBombsLeft;
    result.raidSeconds = state.data.raidStats.active.seconds;
    state.finishRaid(result.failedRoom === null ? "win" : run.over ? "wipe" : "retreat", coins);
    return result;
  });
}

function average(items, field) {
  return items.length ? (items.reduce((sum, item) => sum + item[field], 0) / items.length).toFixed(1) : "—";
}

function requestedPlan() {
  const name = process.env.FROST_TEST_PLAN;
  if (!name) return null;
  const plan = plans.find(item => item.name === name);
  assert.ok(plan, `Неизвестная сборка: ${name}`);
  return plan;
}

function checkBalance(plan, ancient, frost, unanswered) {
  if (!ancient || !frost || ancient.length < 32) return;
  const won = score => score.failedRoom === null;
  const count = ancient.length;
  if (plan === plans[0]) {
    // Учитываем время на освоение локации. Контроль реакции сравниваем строго по первой попытке.
    for (const [location, scores] of [["ancientMagic", ancient], ["frostPass", frost]]) {
      const victories = scores.filter(score => score.victoryByAttempt !== null);
      assert.ok(victories.length >= count * 0.9, "Базовая сборка проходит " + location + " за шесть попыток без дополнительных покупок");
      assert.ok(scores.some(won) && scores.some(score => !won(score)), "У базовой сборки есть и победы, и поражения с первой попытки");
    }
    const netWins = frost.reduce((total, score, i) => total + Number(won(score)) - Number(won(unanswered[i])), 0);
    assert.ok(netWins >= count * 0.2, "Ответы на морозные атаки должны заметно повышать шанс победы");
  } else if (plan === plans[1]) {
    for (const scores of [ancient, frost]) {
      assert.ok(scores.every(score => score.victoryByAttempt !== null), "Усиленная сборка проходит оба рейда за три попытки");
      const wins = scores.filter(won);
      assert.ok(wins.length >= count * 0.75, "Усиленная сборка стабильно проходит рейд с первой попытки");
      assert.ok(average(wins, "bossSeconds") >= 45, "Босс даёт время увидеть обе фазы");
      assert.ok(average(wins, "potions") >= 2, "Обе локации требуют расходников");
    }
  }
}

function balance(locations) {
  const count = Number(process.env.FROST_TEST_SEEDS ?? 32);
  assert.ok(Number.isInteger(count) && count > 0, "FROST_TEST_SEEDS должен быть положительным целым числом");
  const seeds = Array.from({ length: count }, (_, i) => (Math.imul(i + 1, 0x9e3779b9) ^ 0x517cc1b7) >>> 0);
  const only = requestedPlan();
  for (const plan of only ? [only] : plans) {
    const comparison = new Map();
    for (const location of locations) {
      for (const tactics of location === "frostPass" ? [true, false] : [true]) {
        const spent = prepareRaid(location, plan);
        const scores = seeds.map(seed => {
          prepareRaid(location, plan);
          const first = raid(location, seed, tactics);
          first.victoryByAttempt = first.failedRoom === null ? 1 : null;
          const attempts = plan === plans[0] ? 6 : 3;
          for (let i = 2; tactics && !first.victoryByAttempt && i <= attempts; i++) {
            assert.ok(!first.timedOut);
            const heroes = sim.createRun(location).heroes;
            const stats = state.stats();
            for (const [id, hp] of Object.entries({warrior: stats.wHp, ranger: stats.rHp, priest: stats.pHp})) {
              assert.equal(heroes[id].maxHp, cfg.heroes[id].hp + hp, "Поражение не меняет ОЗ героя");
            }
            const retry = raid(location, seed + 9421 * i, tactics);
            assert.ok(!retry.timedOut, "Повторный бой должен завершиться");
            if (retry.failedRoom === null) first.victoryByAttempt = i;
          }
          return first;
        });
        comparison.set(tactics ? location : "unanswered", scores);
        const wins = scores.filter(score => score.failedRoom === null);
        const bossLosses = scores.filter(score => score.failedRoom && score.bossSeconds !== null);
        const losses = {};
        for (const score of scores) if (score.failedRoom) losses[score.failedRoom] = (losses[score.failedRoom] ?? 0) + 1;
        console.log(`${plan.name}, ${spent.coins} монет и ${spent.runes} рун, ${cfg.locations[location].name}${tactics ? "" : " без реакций на морозные атаки"}`);
        console.log(`  победы ${wins.length}/${count}, без потерь ${wins.filter(score => score.survivors === 3).length}/${count}, рейд ${average(wins, "raidSeconds")} с, босс ${average(wins, "bossSeconds")} с, зелья ${average(scores, "potions")}, шумовые бомбы ${average(scores, "noiseBombs")}, поражения ${JSON.stringify(losses)}`);
        if (bossLosses.length) console.log(`  в поражениях у босса осталось в среднем ${average(bossLosses, "bossHp")}% ОЗ`);
        assert.ok(!scores.some(score => score.timedOut), "Рейд должен завершаться победой или вайпом");
      }
    }
    checkBalance(plan, comparison.get("ancientMagic"), comparison.get("frostPass"), comparison.get("unanswered"));
  }
}

function stepUntil(run, seconds, predicate, beforeTick = () => {}) {
  for (let tick = 0; tick < Math.ceil(seconds / dt); tick++) {
    beforeTick();
    run.fx.length = run.events.length = 0;
    sim.tick(run, dt);
    if (predicate()) return (tick + 1) * dt;
  }
  assert.fail(`Условие не выполнено за ${seconds} с: ${predicate}`);
}

function stepFor(run, seconds) {
  // При вычитании одного шага из 2,2 с получается 87,00000000000001 шага.
  let left = Math.ceil(seconds / dt - 1e-9);
  stepUntil(run, seconds, () => --left === 0);
}

function near(actual, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `Получено ${actual}, ожидалось ${expected}`);
}

function disableEnemyActions(enemy) {
  enemy.atkT = 1e6;
  for (const id of Object.keys(enemy.frostCooldowns ?? {})) enemy.frostCooldowns[id] = 1e6;
}

function fixture(...kinds) {
  state.reset();
  const run = sim.createRun();
  cfg.rooms.push({ boss: true, enemies: kinds });
  try {
    sim.spawnRoom(run, cfg.rooms.length - 1);
  } finally {
    cfg.rooms.pop();
  }
  run.autoSkills.clear();
  for (const id of ["fireball", "fireTornado", "dispel"]) run.equipped.add(id);
  run.bombsLeft = run.noiseBombsLeft = 4;
  run.heroes.priest.mana = run.heroes.priest.manaMax = 100;
  for (const hero of livingHeroes(run)) {
    hero.atkT = 1e6;
    hero.hp = hero.maxHp = 1000;
    hero.critChance = 0;
  }
  run.enemies.forEach(disableEnemyActions);
  return run;
}

function checkCold() {
  const { rooms, treasure } = cfg.locations.frostPass;
  const cold = rooms.map(index => cfg.rooms[index].coldDps);
  assert.ok(cold.every((dps, i) => dps > (cold[i - 1] ?? 0)), "Стужа нарастает с каждой боевой комнатой");
  const run = fixture();
  const { warrior, ranger } = run.heroes;
  const hitByCold = () => run.fx.filter(fx => fx.type === "hurt" && fx.kind === "frostPassCold");
  sim.spawnRoom(run, rooms[0]);
  run.enemies.forEach(disableEnemyActions);
  warrior.blockT = 8;
  sim.applyStatus(warrior, "sacrifice", 8);
  stepFor(run, 1 - dt);
  assert.ok(livingHeroes(run).every(hero => hero.hp === 1000));
  stepFor(run, dt);
  assert.deepEqual(hitByCold().map(fx => fx.unit.id), run.heroOrder);
  for (const hero of livingHeroes(run)) near(hero.hp, 1000 - cold[0]);

  ranger.alive = false;
  ranger.hp = 0;
  stepFor(run, 0.6);
  sim.spawnRoom(run, rooms.at(-1));
  run.enemies.forEach(disableEnemyActions);
  assert.equal(run.coldT, 0);
  stepFor(run, 1 - dt);
  for (const hero of livingHeroes(run)) near(hero.hp, 1000 - cold[0]);
  stepFor(run, dt);
  assert.deepEqual(hitByCold().map(fx => fx.unit.id), ["warrior", "priest"]);
  const expected = 1000 - cold[0] - cold.at(-1);
  for (const hero of livingHeroes(run)) near(hero.hp, expected);

  run.enemies.forEach(enemy => { enemy.alive = false; });
  stepFor(run, 2);
  assert.equal(sim.inBattle(run), false);
  for (const hero of livingHeroes(run)) near(hero.hp, expected);
  assert.equal(ranger.hp, 0);
  sim.spawnRoom(run, treasure);
  assert.equal(run.coldDps, 0);
  stepFor(run, 2);
  for (const hero of livingHeroes(run)) near(hero.hp, expected);
}

function checkPack() {
  for (const stopWith of ["noiseBomb", "bomb", null]) {
    const run = fixture("whiteWolf");
    const [wolf] = run.enemies;
    const move = wolf.def.packCall;
    assert.equal(move.at, 0.4);
    assert.equal(move.windup, 1.325);
    assert.equal(wolf.walking, false);
    wolf.hp = wolf.maxHp * move.at + 1;
    stepFor(run, 0.5);
    assert.ok(wolf.walkDistance > 0);
    assert.equal(wolf.packCallUsed, undefined);
    wolf.hp--;
    stepUntil(run, 1, () => isCasting(wolf, "packCall"));
    assert.ok(wolf.packCallUsed);
    if (stopWith === "noiseBomb") {
      assert.equal(sim.useGround(run, "noiseBomb", wolf.x), true);
      stepUntil(run, 1, () => run.fx.some(fx => fx.type === "castInterrupted" && fx.unit === wolf));
      assert.ok(wolf.effects.has("stunned"));
      stepFor(run, 10);
      assert.equal(run.enemies.length, 1, "Прерванный вой не должен повторяться");
      continue;
    }
    if (stopWith === "bomb") {
      wolf.hp = 1;
      assert.equal(sim.useGround(run, "bomb", wolf.x), true);
      stepUntil(run, move.windup, () => !wolf.alive);
      assert.equal(wolf.attack, null);
      stepFor(run, move.windup);
      assert.equal(run.enemies.length, 1, "Убитый волк не завершает призыв");
      continue;
    }
    const castTime = stepUntil(run, move.windup + dt, () => run.fx.some(fx => fx.type === "summon" && fx.kind === "packCall"));
    near(castTime, move.windup);
    const adds = run.enemies.slice(1);
    assert.deepEqual(adds.map(enemy => enemy.kind), ["whiteWolfAdd", "whiteWolfAdd"]);
    assert.ok(adds.every(enemy => enemy.summonedBy === wolf.uid && enemy.noLoot));
    for (const add of adds) {
      add.hp = add.maxHp * 0.2;
      disableEnemyActions(add);
    }
    disableEnemyActions(wolf);
    stepFor(run, 7);
    assert.equal(run.enemies.length, 3, "Волки из стаи и уже вызвавший их волк не призывают подкрепление");

    const { warrior, ranger, priest } = run.heroes;
    run.stats.manaOnKill = 2;
    const [add] = adds;
    add.hp = 1;
    assert.equal(sim.useTargeted(run, "fireball", add.uid), true);
    // Убираем накопленный реген прямо перед каждым тиком, чтобы отследить прибавку за убийство.
    stepUntil(run, 2, () => run.events.some(event => event.type === "kill" && event.unit === add), () => {
      warrior.rage = ranger.focus = priest.manaTick = 0;
      priest.mana = 5;
    });
    assert.ok(add.noLoot);
    near(warrior.rage, cfg.resources.rage.regenPerSec * dt);
    near(ranger.focus, cfg.resources.focus.regenPerSec * dt);
    assert.equal(priest.mana, 5);
  }
}

function checkYeti() {
  const roarRun = fixture("snowYeti");
  const [roaring] = roarRun.enemies;
  roaring.frostCooldowns.yetiRoar = 0;
  stepUntil(roarRun, 1, () => isCasting(roaring, "yetiRoar"));
  const castTime = stepUntil(roarRun, 1.3 + dt, () => roarRun.fx.some(fx => fx.type === "yetiRoar"));
  near(castTime, 1.3);
  for (const hero of livingHeroes(roarRun)) {
    near(hero.effects.get("stunned").left, 3);
    assert.equal(hero.hp, 1000);
  }
  disableEnemyActions(roaring);
  stepFor(roarRun, 3 + dt);
  assert.ok(livingHeroes(roarRun).every(hero => !hero.effects.has("stunned")));

  const interruptRun = fixture("snowYeti");
  const [interrupted] = interruptRun.enemies;
  interrupted.frostCooldowns.yetiRoar = 0;
  stepUntil(interruptRun, 1, () => isCasting(interrupted, "yetiRoar"));
  stepFor(interruptRun, 0.6);
  assert.equal(sim.useGround(interruptRun, "noiseBomb", interrupted.x), true);
  stepUntil(interruptRun, cfg.skills.noiseBomb.flight + dt,
    () => interruptRun.fx.some(fx => fx.type === "castInterrupted" && fx.unit === interrupted));
  assert.ok(livingHeroes(interruptRun).every(hero => !hero.effects.has("stunned")));

  const waveRun = fixture("snowYeti");
  const [slamming] = waveRun.enemies;
  slamming.x = 725;
  waveRun.heroes.ranger.x = 1040;
  slamming.frostCooldowns.yetiSlam = 0;
  stepUntil(waveRun, 1, () => isCasting(slamming, "yetiSlam"));
  stepUntil(waveRun, slamming.def.yetiSlam.windup + dt, () => waveRun.groundWaves.length > 0);
  assert.deepEqual(waveRun.groundWaves.map(wave => [wave.kind, wave.direction]), [["yetiSlam", -1], ["yetiSlam", 1]]);
  disableEnemyActions(slamming);
  stepUntil(waveRun, 2, () => livingHeroes(waveRun).every(hero => hero.effects.has("stunned")));
  for (const hero of livingHeroes(waveRun)) {
    near(hero.effects.get("stunned").duration, 3);
    assert.equal(hero.hp, 1000 - Math.round(slamming.dmg * slamming.def.yetiSlam.dmgMul));
  }
  stepFor(waveRun, 1);
  assert.ok(livingHeroes(waveRun).every(hero => hero.hp === 1000 - Math.round(slamming.dmg * slamming.def.yetiSlam.dmgMul)),
    "Каждого героя задевает одна волна");

  const hitRun = fixture("snowYeti");
  const [hitting] = hitRun.enemies;
  hitting.x = hitRun.heroes.warrior.x + 95;
  hitting.atkT = 0;
  randomWith(() => 0, () => stepUntil(hitRun, 1, () => hitRun.heroes.warrior.effects.has("stunned")));
  near(hitRun.heroes.warrior.effects.get("stunned").duration, hitting.def.attack.stun);
}

function breakIceArmor(run, boss) {
  boss.armor = 1;
  assert.equal(sim.useGround(run, "bomb", boss.x), true);
  const shatterEffects = () => run.fx.filter(fx => fx.type === "armorShatter" && fx.unit === boss);
  stepUntil(run, 1, () => shatterEffects().length > 0);
  assert.equal(shatterEffects().length, 1);
  assert.equal(boss.armor, 0);
  assert.equal(boss.iceElemental.phase, "frenzy");
  assert.equal(boss.attack, null);
  near(boss.interval, boss.def.iceElemental.frenzy.interval);
  near(boss.atkT, boss.interval - dt);
  assert.equal(boss.hp, boss.maxHp, "Разрушение брони не пропускает избыточный урон");
  disableEnemyActions(boss);
}

function castFire(run, enemy, skill, multiplier, hitArmor = false) {
  const before = hitArmor ? enemy.armor : enemy.hp;
  const fired = skill === "fireball" ? sim.useTargeted(run, skill, enemy.uid) : sim.useInstant(run, skill);
  assert.equal(fired, true);
  stepUntil(run, 6, () => run.fx.some(fx => fx.type === "hurt" && fx.unit === enemy));
  const after = hitArmor ? enemy.armor : enemy.hp;
  near(before - after, cfg.skills[skill].dmg * multiplier);
  if (hitArmor) assert.equal(enemy.hp, enemy.maxHp);
}

function checkFireAndArmor() {
  for (const skill of ["fireball", "fireTornado"]) {
    for (const kind of ["whiteWolf", "whiteWolfAdd", "iceSpirit", "snowYeti"]) {
      const run = fixture(kind);
      const [enemy] = run.enemies;
      castFire(run, enemy, skill, 1.25);
    }
    const armorRun = fixture("iceElemental");
    const [armored] = armorRun.enemies;
    assert.equal(armored.iceElemental.phase, "armored");
    assert.ok(armored.def.fireDamageMultiplier < 1);
    castFire(armorRun, armored, skill, armored.def.fireDamageMultiplier, true);

    const frenzyRun = fixture("iceElemental");
    const [boss] = frenzyRun.enemies;
    breakIceArmor(frenzyRun, boss);
    const { fireDamageMultiplier } = boss.def.iceElemental.frenzy;
    assert.ok(fireDamageMultiplier > 1);
    castFire(frenzyRun, boss, skill, fireDamageMultiplier);
    boss.atkT = 0;
    stepUntil(frenzyRun, 2, () => Boolean(boss.attack));
    near(boss.attack.windup, boss.def.iceElemental.frenzy.attack.windup);
  }
}

function checkFrenzyAttackCadence() {
  const run = fixture("iceElemental");
  const [boss] = run.enemies;
  breakIceArmor(run, boss);
  boss.x = run.heroes.warrior.x + boss.def.stopRange - 10;
  boss.atkT = 0;
  const landed = () => run.fx.some(fx => fx.type === "meleeImpact" && fx.kind === "enemy");
  stepUntil(run, 1, landed);
  const fasterInterval = 1.65 / 1.2;
  for (let hit = 0; hit < 3; hit++) {
    const interval = stepUntil(run, fasterInterval + dt, landed);
    near(interval, fasterInterval, dt + 1e-9);
  }
}

function checkVortex() {
  for (const frenzy of [false, true]) {
    const run = fixture("iceElemental");
    const [boss] = run.enemies;
    run.heroes.ranger.x = cfg.canvas.w - 24;
    if (frenzy) breakIceArmor(run, boss);
    boss.frostCooldowns.iceVortex = 0;
    stepUntil(run, 1, () => isCasting(boss, "iceVortex"));
    const first = boss.attack;
    const { vortex } = boss.def.iceElemental;
    near(first.windup, frenzy ? 1.1 : 2.2);
    assert.equal(sim.useGround(run, "noiseBomb", boss.x), true);
    stepUntil(run, 1, () => run.fx.some(fx => fx.type === "castInterrupted" && fx.unit === boss));
    assert.ok(!first.hit && !boss.effects.has("stunned"));
    stepFor(run, first.windup);
    assert.equal(run.tornadoes.length, 0);

    boss.frostCooldowns.iceVortex = 0;
    stepUntil(run, 3, () => isCasting(boss, "iceVortex"));
    const cast = boss.attack;
    stepFor(run, cast.windup - dt);
    assert.equal(run.tornadoes.length, 0);
    assert.equal(cast.hit, false);
    stepFor(run, dt);
    const [projectile] = run.tornadoes;
    assert.equal(projectile.kind, "iceVortex");
    assert.equal(projectile.seconds, vortex.seconds);
    assert.equal(projectile.x, cast.originX);
    assert.equal(projectile.hit.size, 0);
    stepFor(run, dt);
    near(projectile.x, cast.originX + cast.direction * vortex.speed * dt);
    stepUntil(run, vortex.seconds + dt, () => !run.tornadoes.includes(projectile));
    assert.deepEqual([...projectile.hit].map(hero => hero.id), ["warrior", "priest"]);
  }
}

function checkFrostBolt() {
  for (const random of [0, 0.99]) randomWith(() => random, () => {
    const run = fixture("iceSpirit");
    const [spirit] = run.enemies;
    const { warrior, priest } = run.heroes;
    spirit.atkT = spirit.def.attack.windup;
    stepUntil(run, 1, () => isCasting(spirit, "frostBolt"));
    stepUntil(run, spirit.def.attack.windup + dt, () => run.attacks.some(attack => attack.kind === "frostBolt"));
    stepUntil(run, spirit.def.attack.flight + dt, () => warrior.hp < warrior.maxHp);
    assert.equal(warrior.hp, warrior.maxHp - spirit.dmg);
    assert.equal(warrior.effects.has("frostbite"), random === 0);
    assert.equal(warrior.effects.has("frozen"), random === 0);
    if (random) return;

    const bite = warrior.effects.get("frostbite");
    const frozen = warrior.effects.get("frozen");
    near(bite.duration, cfg.effects.frostbite.duration);
    near(frozen.duration, spirit.def.attack.freezeDuration);
    assert.ok(sim.skillStatus(run, "block").frozen);
    disableEnemyActions(spirit);
    const before = warrior.hp;
    stepFor(run, 1);
    near(before - warrior.hp, warrior.maxHp * (cfg.effects.frostbite.healthFraction + cfg.effects.frozen.healthFraction));
    assert.equal(sim.useDispel(run, warrior.id), true);
    stepFor(run, cfg.skills.dispel.castTime);
    assert.equal(warrior.effects.has("frostbite"), false);
    assert.equal(warrior.effects.has("frozen"), false);
    assert.equal(priest.hp, priest.maxHp);
  });
}

function checkBreath() {
  const run = fixture("iceElemental");
  const [boss] = run.enemies;
  const { warrior, priest, ranger } = run.heroes;
  boss.frostCooldowns.iceBreath = 0;
  stepFor(run, 3);
  assert.equal(boss.attack?.frostMove, undefined, "Дыхание доступно только после потери брони");
  boss.frostCooldowns.iceBreath = 10;
  breakIceArmor(run, boss);
  boss.x = 900;
  warrior.x = 800;
  priest.x = 680;
  ranger.x = 120;
  boss.frostCooldowns.iceBreath = 0;
  randomWith(() => 0, () => {
    stepUntil(run, 1, () => isCasting(boss, "iceBreath"));
    const attack = boss.attack;
    const { breath } = boss.def.iceElemental;
    stepFor(run, breath.windup - dt);
    assert.ok(livingHeroes(run).every(hero => hero.hp === hero.maxHp));
    stepUntil(run, breath.expand + dt, () => priest.effects.has("frozen"));
    assert.equal(attack.hit, true);
    for (const hero of [warrior, priest]) {
      near(hero.effects.get("frostbite").duration, cfg.effects.frostbite.duration);
      near(hero.effects.get("frozen").duration, breath.freezeDuration);
      assert.equal(hero.hp, hero.maxHp - Math.round(boss.dmg * breath.damageMul));
    }
    assert.equal(ranger.hp, ranger.maxHp);
    assert.equal(ranger.effects.size, 0);
    stepFor(run, breath.active);
    assert.deepEqual([...attack.hitHeroes], ["warrior", "priest"]);
  });
}

if (process.argv.includes("--save")) {
  prepareRaid("frostPass", requestedPlan() ?? plans[1]);
  console.log(JSON.stringify({ ...state.data, started: true, campaignId: require("node:crypto").randomUUID(), coins: 0 }));
} else if (process.argv.includes("--ancient")) balance(["ancientMagic"]);
else {
  if (!process.argv.includes("--balance")) {
    for (const [name, check] of [["Стужа и переход между комнатами", checkCold], ["Вой и волки из стаи", checkPack],
      ["Оглушение, прерывание рёва и волны йети", checkYeti], ["Огонь, разрушение брони и переход фазы", checkFireAndArmor],
      ["Частота обычных атак элементаля во второй фазе", checkFrenzyAttackCadence],
      ["Подготовка, прерывание и снаряд ледяного вихря", checkVortex],
      ["Ледяная стрела, обморожение, заморозка и рассеивание", checkFrostBolt], ["Ледяное дыхание во второй фазе", checkBreath]]) {
      randomWith(2419, check);
      console.log("PASS", name);
    }
  }
  if (!process.argv.includes("--mechanics")) balance(["ancientMagic", "frostPass"]);
}
