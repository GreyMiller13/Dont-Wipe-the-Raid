// Запуск: node prototype/test/swamp-combat.js [--mechanics | --balance]
"use strict";
const assert = require("node:assert/strict");

global.window = global;
require("../js/config.js");
require("../js/state.js");
require("../js/sim.js");

const { CONFIG: cfg, Sim: sim, State: state } = DWR;
const dt = 0.025;
const bossKind = "swampLich";
const swamp = cfg.locations.swamp;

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

function stepUntil(run, predicate, seconds, onTick = () => {}) {
  for (let i = 0; i < Math.ceil(seconds / dt); i++) {
    run.fx.length = run.events.length = 0;
    sim.tick(run, dt);
    onTick(run);
    if (predicate(run)) return (i + 1) * dt;
  }
  assert.fail("Условие не выполнено за " + seconds + " с");
}

function stepFor(run, seconds, onTick) {
  let left = Math.ceil(seconds / dt);
  stepUntil(run, () => --left <= 0, seconds, onTick);
}

function fixture(...enemies) {
  state.reset();
  const run = sim.createRun();
  const index = cfg.rooms.length;
  cfg.rooms.push({ enemies, boss: true });
  try {
    sim.spawnRoom(run, index);
  } finally {
    cfg.rooms.pop();
  }
  run.autoSkills.clear();
  run.equipped.add("dispel");
  run.equipped.add("block");
  run.bombsLeft = 2;
  run.noiseBombsLeft = 2;
  for (const hero of Object.values(run.heroes)) {
    hero.atkT = 1e6;
    hero.maxHp = hero.hp = 10000;
    hero.critChance = 0;
  }
  return run;
}

function idleSpecials(boss) {
  boss.summonT = boss.swampMarkT = boss.swampVolleyT = 1e6;
  boss.atkT = 1e6;
}

function recordWave(run) {
  let wave;
  stepUntil(run, () => {
    wave = run.fx.find(event => event.type === "summon")?.minions;
    return wave !== undefined;
  }, 24);
  return wave;
}

function liveSummons(run, boss) {
  return run.enemies.filter(enemy => enemy.alive && enemy.summonedBy === boss.uid);
}

function checkWaveRules() {
  const run = fixture(bossKind);
  const [boss] = run.enemies;
  const { summon, swamp: moves } = boss.def;
  boss.swampMarkT = boss.swampVolleyT = 1e6;
  const first = recordWave(run);
  const second = recordWave(run);
  assert.deepEqual(first.map(unit => unit.kind), summon.waves[0]);
  assert.deepEqual(second.map(unit => unit.kind), summon.waves[1]);
  stepFor(run, summon.cooldown + summon.repeatSeconds + 2, () => {
    assert.equal(liveSummons(run, boss).length, 3);
    assert.ok(!boss.ritual || boss.ritual.hit);
  });
  first[0].alive = false;
  recordWave(run);
  assert.equal(liveSummons(run, boss).length, summon.maxActive);
  stepFor(run, summon.cooldown + 2, () => {
    assert.equal(liveSummons(run, boss).filter(unit => unit.kind === "swampKnight").length, 1);
  });
  assert.equal(Boolean(boss.swampPhase), false);
  boss.hp = Math.floor(boss.maxHp * moves.phaseAt);
  stepUntil(run, () => boss.swampPhase, 5);
  for (const unit of liveSummons(run, boss)) unit.alive = false;
  recordWave(run);
  assert.ok(boss.summonT <= summon.phaseCooldown + dt, "во второй фазе волны должны идти чаще");
}

function checkMarkAndEscape() {
  for (const purged of [true, false]) {
    const run = fixture(bossKind);
    const [boss] = run.enemies;
    idleSpecials(boss);
    boss.swampMarkT = 0;
    boss.atkT = 0;
    let target;
    stepUntil(run, () => {
      target = Object.values(run.heroes).find(hero => hero.effects.has("swampMark"));
      return Boolean(target);
    }, 5);
    assert.notEqual(target.id, "warrior");
    const mark = target.effects.get("swampMark");
    assert.ok(Math.abs(mark.left - 3) <= dt);
    if (purged) {
      assert.equal(sim.useDispel(run, target.id), true);
      let fired = false;
      stepFor(run, 4.2, () => { fired ||= run.attacks.some(shot => shot.kind === "swampMark"); });
      assert.equal(target.effects.has("swampMark"), false);
      assert.equal(fired, false, "рассеянная печать не должна выпускать снаряд");
    } else {
      stepUntil(run, () => run.attacks.some(shot => shot.kind === "swampMark" && shot.target === target), 4);
      assert.equal(target.effects.has("swampMark"), false);
    }
  }

  const run = fixture(bossKind);
  const [boss] = run.enemies;
  const minions = recordWave(run);
  boss.swampMarkT = boss.swampVolleyT = boss.summonT = 1e6;
  boss.hp = 1;
  assert.equal(state.treasureAvailable("swamp"), false);
  assert.equal(sim.useGround(run, "bomb", boss.x), true);
  stepUntil(run, () => Boolean(boss.escape), 3);
  assert.equal(state.treasureAvailable("swamp"), false);
  stepUntil(run, () => run.events.some(event => event.type === "bossEscaped" && event.unit === boss), 3);
  assert.ok(minions.every(unit => !unit.alive));
  assert.ok(!run.attacks.some(shot => shot.caster === boss && !shot.cancelled && !shot.resolved));
  state.beginRaid("swamp", false);
  state.reachRaidBoss();
  state.completeLocation("swamp");
  const runes = state.data.runes;
  assert.equal(state.openTreasure("swamp"), true);
  assert.equal(state.data.runes, runes + 1);
  assert.equal(state.openTreasure("swamp"), false);
}

function checkVolley() {
  for (const [own, killDuringCast] of [[0, false], [4, false], [2, true]]) {
    const run = fixture(bossKind, ...Array(own + 1).fill("swampGhost"));
    const [boss, foreignGhost, ...minions] = run.enemies;
    idleSpecials(boss);
    const { volley } = boss.def.swamp;
    assert.deepEqual([volley.damage, volley.perSummon, volley.maxBonus], [64, 0.65, 1.8]);
    for (const unit of minions) unit.summonedBy = boss.uid;
    for (const unit of [foreignGhost, ...minions]) unit.atkT = 1e6;
    const { priest, ranger } = run.heroes;
    priest.maxHp = 120;
    priest.hp = 35;
    ranger.maxHp = 1500;
    ranger.hp = 500;
    boss.swampVolleyT = 0;
    stepUntil(run, () => boss.attack?.swampMove === "swampVolley", 4);
    assert.equal(boss.attack.windup, 2.4);
    if (killDuringCast) {
      minions[0].hp = 1;
      run.equipped.add("preciseShot");
      ranger.focus = cfg.skills.preciseShot.cost;
      assert.equal(sim.useTargeted(run, "preciseShot", minions[0].uid), true);
    }
    run.potionsLeft = 1;
    assert.equal(sim.usePotion(run, priest.id), true);
    assert.ok(priest.hp < ranger.hp && priest.hp / priest.maxHp > ranger.hp / ranger.maxHp);
    stepFor(run, volley.windup - dt, () => {
      assert.ok(!run.attacks.some(shot => shot.kind === "swampVolley"));
      assert.equal(Boolean(boss.ritual && !boss.ritual.hit), false);
      assert.ok(!Object.values(run.heroes).some(hero => hero.effects.has("swampMark")));
    });
    const before = run.heroOrder.map(id => run.heroes[id].hp);
    stepFor(run, dt);
    const shots = run.attacks.filter(shot => shot.kind === "swampVolley");
    const shielded = own === 0 || killDuringCast;
    const targets = run.heroOrder.filter(id => !(shielded && id === ranger.id));
    assert.deepEqual(shots.map(shot => shot.target.id), targets);
    const expected = 64 * (1 + Math.min(1.8, 0.65 * (own - Number(killDuringCast))));
    assert.ok(shots.every(shot => Math.abs(shot.damage - expected) < 1e-8));
    assert.equal(run.fx.some(f => f.type === "swampVolleyShielded" && f.caster === boss && f.unit === ranger), shielded);
    stepFor(run, volley.flight);
    for (const [i, id] of run.heroOrder.entries()) {
      assert.equal(before[i] - run.heroes[id].hp, targets.includes(id) ? Math.min(before[i], Math.round(expected)) : 0);
    }
  }
  const run = fixture(bossKind);
  const [boss] = run.enemies;
  let time = 0, lastWave = -Infinity, mark = false, volleyCasts = 0, checkedAttack;
  stepFor(run, 50, () => {
    time += dt;
    if (run.fx.some(event => event.type === "summon")) lastWave = time;
    mark = Object.values(run.heroes).some(hero => hero.effects.has("swampMark"));
    const cast = boss.attack;
    if (!cast || cast.hit || cast.swampMove !== "swampVolley" || checkedAttack === cast) return;
    volleyCasts++;
    checkedAttack = cast;
    assert.ok(time - lastWave >= boss.def.swamp.volley.afterSummon - dt);
    assert.equal(mark, false, "залп не накладывается на активную печать");
    assert.ok(!boss.ritual || boss.ritual.hit, "залп не накладывается на призыв");
  });
  assert.ok(volleyCasts >= 2);
}

function checkPhaseVolley() {
  const run = fixture(bossKind);
  const [boss] = run.enemies;
  idleSpecials(boss);
  boss.hp = Math.floor(boss.maxHp * 0.45) + 1;
  stepFor(run, dt);
  assert.equal(boss.swampPhase, false);
  run.equipped.add("preciseShot");
  run.heroes.ranger.focus = cfg.skills.preciseShot.cost;
  assert.equal(sim.useTargeted(run, "preciseShot", boss.uid), true);
  const arrow = run.attacks.find(shot => shot.kind === "precise");
  stepUntil(run, () => arrow.t + dt >= arrow.windup + arrow.flight, 2);
  boss.summonT = boss.swampMarkT = 0;
  stepFor(run, dt);
  assert.ok(boss.hp < boss.maxHp * 0.45);
  assert.equal(boss.swampPhase, true);
  assert.equal(boss.attack?.swampMove, "swampVolley", "При переходе на вторую фазу залп опережает печать и призыв");
  assert.ok(!boss.ritual);
}

function checkMinions() {
  for (const [id, resource] of Object.entries({ warrior: "rage", priest: "mana", ranger: "focus" })) {
    const run = fixture("swampGhost");
    const [ghost] = run.enemies;
    const target = run.heroes[id];
    for (const hero of Object.values(run.heroes)) hero.alive = hero === target;
    target[resource] = cfg.resources[resource].max;
    let effect;
    stepUntil(run, () => {
      effect = run.fx.find(event => event.type === "swampDrain");
      return Boolean(effect);
    }, 10);
    assert.equal(effect.caster, ghost);
    assert.equal(effect.unit, target);
    assert.equal(effect.resource, resource);
    assert.equal(effect.amount, ghost.def.drain[resource]);
    assert.ok(target[resource] < cfg.resources[resource].max);
  }

  randomWith(() => 0, () => {
    const run = fixture("swampVampire");
    const [vampire] = run.enemies;
    const target = run.heroes.warrior;
    target.rage = cfg.resources.rage.max;
    vampire.hp -= 30;
    const hp = vampire.hp;
    const targetHp = target.hp;
    stepUntil(run, () => run.fx.some(event => event.type === "swampLifeSteal"), 10);
    assert.equal(vampire.hp - hp, targetHp - target.hp, "вампир лечится на фактически нанесённый урон");
    assert.ok(target.effects.has("swampSleep"));
    assert.equal(sim.skillStatus(run, "block").ready, false);
    assert.equal(sim.useDispel(run, target.id), true);
    stepUntil(run, () => !target.effects.has("swampSleep"), 1);
    assert.equal(sim.skillStatus(run, "block").ready, true);
  });

  for (const stopCast of [true, false]) {
    const run = fixture("swampKnight");
    const [knight] = run.enemies;
    knight.smashT = 1e6;
    stepUntil(run, () => knight.attack?.guarding && !knight.attack.hit, 12);
    if (stopCast) {
      assert.equal(sim.useGround(run, "noiseBomb", knight.x), true);
      stepUntil(run, () => run.fx.some(event => event.type === "castInterrupted"), 2);
      assert.equal(knight.effects.has("swampReflect"), false);
      continue;
    }
    stepUntil(run, () => knight.effects.has("swampReflect"), 3);
    knight.atkT = 1e6;
    const before = { knight: knight.hp, armor: knight.armor, warrior: run.heroes.warrior.hp };
    assert.equal(sim.useGround(run, "bomb", knight.x), true);
    stepUntil(run, () => run.fx.some(event => event.type === "swampReflect"), 2);
    assert.equal(knight.hp, before.knight);
    assert.equal(knight.armor, before.armor);
    assert.equal(before.warrior - run.heroes.warrior.hp, cfg.skills.bomb.dmg);
    assert.equal(sim.useDispel(run, knight.uid), true);
    stepUntil(run, () => !knight.effects.has("swampReflect"), 1);
    assert.equal(sim.useGround(run, "bomb", knight.x), true);
    stepUntil(run, () => knight.armor < before.armor, 2);
    assert.equal(knight.armor, Math.max(0, before.armor - cfg.skills.bomb.dmg));
    assert.equal(knight.hp, before.knight);
  }
}

function checkVampireFire() {
  for (const skill of ["fireball", "fireTornado"]) {
    const run = fixture("swampVampire");
    const [vampire] = run.enemies;
    vampire.atkT = 1e6;
    vampire.maxHp = vampire.hp = 1000;
    run.equipped.add(skill);
    assert.equal(skill === "fireball" ? sim.useTargeted(run, skill, vampire.uid) : sim.useInstant(run, skill), true);
    stepUntil(run, () => vampire.hp < 1000, 8);
    assert.equal(1000 - vampire.hp, cfg.skills[skill].dmg * vampire.def.fireDamageMultiplier);
  }

  const run = fixture("swampGhost", "swampVampire");
  const [ghost, vampire] = run.enemies;
  ghost.x = 850;
  vampire.x = 910;
  ghost.atkT = vampire.atkT = 1e6;
  const oldHp = vampire.hp;
  run.equipped.add("fireball");
  run.stats.fireballBlast = 12;
  assert.equal(sim.useTargeted(run, "fireball", ghost.uid), true);
  stepUntil(run, () => vampire.hp < oldHp, 4);
  assert.equal(oldHp - vampire.hp, run.stats.fireballBlast * vampire.def.fireDamageMultiplier);
}

function checkKnightArmorAndWave() {
  const armorRun = fixture("swampKnight");
  const [armored] = armorRun.enemies;
  armored.atkT = armored.guardT = armored.smashT = 1e6;
  assert.equal(armored.armor, armored.def.armor);
  assert.equal(armored.maxArmor, armored.armor);
  const fullHp = armored.hp;
  for (let i = 0; i < 2; i++) {
    const armor = armored.armor;
    assert.equal(sim.useGround(armorRun, "bomb", armored.x), true);
    stepUntil(armorRun, () => armored.armor < armor, 2);
    assert.equal(armored.hp, fullHp);
  }
  assert.equal(armored.armor, 0);
  assert.equal(armored.effects.has("kragRage"), false);

  for (const interrupt of [false, true]) {
    const run = fixture("swampKnight");
    const [knight] = run.enemies;
    const { warrior, priest, ranger } = run.heroes;
    warrior.x = 720;
    priest.x = 24;
    ranger.x = cfg.canvas.w - 24;
    knight.x = 844;
    knight.guardT = 1e6;
    knight.atkT = 0;
    knight.smashT = 0;
    stepUntil(run, () => sim.specialAttackKey(knight) === "swampSmash" && !knight.attack.hit, 3);
    if (interrupt) {
      assert.equal(sim.useGround(run, "noiseBomb", knight.x), true);
      stepUntil(run, () => run.fx.some(event => event.type === "castInterrupted"), 2);
      assert.equal(run.groundWaves.length, 0);
      assert.equal(knight.attack, null);
      continue;
    }
    stepUntil(run, () => run.groundWaves.length > 0, 3);
    const [left, right] = run.groundWaves;
    const damage = Math.round(left.damage);
    assert.deepEqual([left.direction, right.direction], [-1, 1]);
    assert.equal(left.range + right.range, cfg.canvas.w);
    assert.equal(left.hit, right.hit);
    stepUntil(run, () => run.groundWaves.length === 0, 3);
    assert.deepEqual([...left.hit].sort(), [...run.heroOrder].sort());
    assert.ok(Object.values(run.heroes).every(hero => hero.maxHp - hero.hp === damage),
      "волна поражает каждого живого героя ровно один раз");
    assert.ok(Object.values(run.heroes).every(hero => hero.effects.has("stunned")));
  }
}

function mechanics() {
  randomWith(221028, () => {
    assert.equal(swamp.rooms.length + Number(swamp.treasure != null), 10);
    assert.equal(cfg.rooms[swamp.rooms.at(-1)].boss, true);
    assert.equal(cfg.rooms[swamp.treasure].chest, true);
    state.reset();
    assert.equal(state.locationUnlocked("swamp"), false);
    state.completeLocation("dragonCity");
    assert.equal(state.locationUnlocked("swamp"), true);
    for (const [name, check] of [
      ["состав и лимиты волн, ускорение на второй фазе", checkWaveRules],
      ["печать, рассеивание, побег, разовая руна", checkMarkAndEscape],
      ["залп за 2,4 с, усиление живыми слугами и защита раненого героя", checkVolley],
      ["приоритет залпа при переходе ниже 45% здоровья", checkPhaseVolley],
      ["высасывание ресурса, лечение и сон, отражение и контрмеры", checkMinions],
      ["уязвимость вампира к фаерболу, взрыву и смерчу", checkVampireFire],
      ["стартовая броня рыцаря, волна через всю комнату и прерывание", checkKnightArmorAndWave]
    ]) {
      check();
      console.log("PASS", name);
    }
  });
}

const basePlan = {
  panelSlots: 3, wHp: 10, wArmor: 3, wDmg: 9, rDmg: 10, rSpeed: 6, healPow: 7, healHaste: 2,
  potionStock: 2, potionStr: 1, fireballUnlock: 1, manaPool: 2, manaRegen: 2,
  manaOnKill: 1, manaOnRoom: 2, pHp: 2, rHp: 2, wTempo: 2, rFocusKill: 2
};
// В полной кампании отряд входит в топи примерно с 10–11 тысячами монет.
// После поражения можно продолжить развитие, а не упереться в потолок первой сборки.
const nextRanks = { wArmor: 4, healHaste: 4, pHp: 3, rHp: 3, potionStock: 4, potionStr: 2,
  healPow: 8, wTempo: 3, rSpeed: 7, manaRegen: 3, manaOnKill: 2, wDmg: 10,
  // Тратим оставшиеся монеты на восстановление ресурсов и щит жрицы.
  rFocusRegen: 2, healWard: 2, wRageRegen: 2, manaOnRoom: 3 };
const builds = [
  {
    name: "защита и прицельный урон",
    investment: 10500,
    skills: ["block", "dispel", "preciseShot", "bomb", "noiseBomb"],
    panel: ["heal", "block", "taunt", "hunterMark", "potion", "preciseShot", "dispel", "noiseBomb"],
    upgrades: { noiseBombStock: 1, blockDur: 2, rPrecision: 2, preciseBoss: 2 }
  },
  {
    name: "урон по волнам",
    investment: 10500,
    skills: ["block", "dispel", "multishot", "fireball", "fireTornado"],
    panel: ["heal", "block", "taunt", "potion", "dispel", "fireball", "fireTornado", "multishot"],
    upgrades: { fireDmg: 2, healWard: 1, potionStock: 3, fireTornadoHaste: 1, manaOnKill: 2 }
  }
];

function buyRanks(plan) {
  for (const [id, target] of Object.entries(plan)) {
    while (state.nodeCount(id) < target && state.nodeBuyable(id)) assert.ok(state.buyNode(id));
  }
}

function prepareRaid(build, investment = build.investment, firstUncleared = "swamp") {
  state.reset();
  let priorFullClears = 0;
  for (const [id, loc] of Object.entries(cfg.locations)) {
    if (id === firstUncleared) break;
    if (!loc.progress || loc.treasure == null) continue;
    state.completeLocation(id);
    assert.ok(state.openTreasure(id));
    const loot = loc.loot ?? { normal: cfg.loot.coinPerGoblin, boss: cfg.loot.coinPerBoss, chest: cfg.loot.coinPerChest };
    priorFullClears += loot.chest + loc.rooms.reduce((total, index) => {
      const room = cfg.rooms[index];
      return total + (room.boss ? loot.boss : loot.normal * room.enemies.length);
    }, 0);
  }
  assert.ok(state.locationUnlocked(firstUncleared));
  // Предыдущие боссы уже пройдены. Бюджет включает их сундуки и монеты повторных забегов.
  state.data.coins = investment;
  for (const id of build.skills) {
    const { parent, requiresLevel } = state.nodeDef(id);
    if (parent) buyRanks({ [parent]: requiresLevel });
    assert.ok(state.buyNode(id), `Не куплен узел ${id}`);
  }
  buyRanks(basePlan);
  buyRanks(build.upgrades);
  state.data.panel = build.panel.slice(0, state.data.panel.length);
  for (const id of ["heal", "preciseShot", "fireball", "fireTornado", "dispel"]) state.setAuto(id, false);
  state.setAuto("multishot", true);
  state.setAuto("righteousFury", true);
  return priorFullClears;
}

function actions(run, roomIsBoss, tactics) {
  const { warrior, priest } = run.heroes;
  const active = run.enemies.filter(unit => sim.targetable(unit));
  const lich = active.find(unit => unit.kind === bossKind);
  const fraction = hero => hero.hp / hero.maxHp;
  const allies = Object.values(run.heroes).filter(hero => hero.alive).sort((a, b) => fraction(a) - fraction(b));
  const target = allies[0];
  if (!target) return;
  const reflection = active.find(unit => unit.effects.has("swampReflect"));
  const mark = allies.find(hero => hero.effects.has("swampMark"));
  const slept = allies.find(hero => hero.effects.has("swampSleep"));
  const shockwave = active.find(unit => unit.attack?.heavy && !unit.attack.hit && unit.def.smash?.field);
  const interrupt = shockwave ?? (lich?.ritual && !lich.ritual.hit ? lich
    : active.find(unit => unit.attack?.guarding && !unit.attack?.hit));
  const volley = lich?.attack?.swampMove === "swampVolley" && !lich.attack.hit;
  const marked = mark?.effects.get("swampMark");
  const chargeAge = interrupt && (interrupt.ritual?.t ?? interrupt.attack.t);
  const bombWindow = interrupt && (interrupt.ritual?.duration ?? interrupt.attack.windup) -
    chargeAge >= cfg.skills.noiseBomb.flight + 0.075;
  if (tactics && bombWindow && chargeAge >= 0.3 && (roomIsBoss || run.noiseBombsLeft > 1)) {
    sim.useGround(run, "noiseBomb", interrupt.x);
  }
  if (tactics && marked && marked.left < 2.5) sim.useDispel(run, mark.id);
  else if (tactics && reflection && (active.length === 1 || warrior.hp < 0.7 * warrior.maxHp)) {
    sim.useDispel(run, reflection.uid);
  } else if (tactics && slept?.id === "warrior" && warrior.hp < 0.45 * warrior.maxHp) {
    sim.useDispel(run, warrior.id);
  }
  const cityBuff = tactics && active.find(unit => unit.def.city && sim.canDispelEnemy(unit));
  if (cityBuff) sim.useDispel(run, cityBuff.uid);
  if (fraction(warrior) < 0.64 || (volley || shockwave) && fraction(warrior) < 0.82) sim.useInstant(run, "block");
  if (active.some(unit => unit.flanking || unit.taunted === false && unit.attack?.lockedTarget?.id === "priest")) {
    sim.useInstant(run, "taunt");
  }
  const deficit = Math.min(priest.heal, 38);
  if (target.maxHp - target.hp >= deficit || fraction(target) < 0.6) sim.useHeal(run, target.id);
  if (fraction(target) < (roomIsBoss ? 0.38 : 0.26)) sim.usePotion(run, target.id);

  const vulnerable = active.filter(unit => !unit.effects.has("swampReflect"));
  const priority = tactics && vulnerable.find(unit => unit.kind === "swampGhost") ||
    vulnerable.find(unit => unit !== lich) || lich;
  if (priority) {
    sim.useTargeted(run, "hunterMark", priority.uid);
    sim.useTargeted(run, "preciseShot", priority.uid);
    if (priest.mana >= 18 || priest.mana >= 10 && !roomIsBoss) {
      if (tactics && vulnerable.length >= 2 && fraction(warrior) > 0.55) sim.useInstant(run, "fireTornado");
      if (!reflection || tactics && vulnerable.length > 1) sim.useTargeted(run, "fireball", priority.uid);
    }
  }
}

function canLeaveCombat(run) {
  return !sim.inBattle(run) && !run.enemies.some(enemy => enemy.escape && !enemy.escape.finished) &&
    !run.heroes.warrior.returnToFormation && !sim.hasHeroDamageEffect(run) &&
    !run.bombThrows.length && !run.groundWaves.length && !run.tornadoes.some(tornado => !tornado.caster.id) &&
    !run.attacks.some(attack => attack.target.id && attack.target.alive && !attack.resolved && !attack.cancelled);
}

function recoverBeforeCityRoom(run) {
  const priest = run.heroes.priest;
  for (let elapsed = 0; elapsed < 14 && priest.alive && priest.mana >= cfg.skills.heal.cost; elapsed += dt) {
    const needy = Object.values(run.heroes).filter(hero => hero.alive)
      .sort((a, b) => (b.maxHp - b.hp) - (a.maxHp - a.hp))[0];
    if (!needy || needy.maxHp - needy.hp < 25) return;
    sim.useHeal(run, needy.id);
    sim.tick(run, dt);
    state.advanceRaidTime(dt);
  }
}

function raid(location, seed, tactics, { bossAutoOnly = false } = {}) {
  return randomWith(seed, () => {
    const loc = cfg.locations[location];
    const sequence = [...loc.rooms, ...(state.treasureUnopened(location) ? [loc.treasure] : [])];
    const loot = loc.loot ?? { normal: cfg.loot.coinPerGoblin, boss: cfg.loot.coinPerBoss, chest: cfg.loot.coinPerChest };
    const run = sim.createRun(location);
    const result = { cleared: 0, firstFailure: null, wiped: false, bossSeconds: 0, bossCasts: 0,
      bossMinHp: 1, lowestAllyHp: 1, survivors: 0, potionsSpent: 0 };
    const startingPotions = run.potionsLeft;
    let coins = 0;
    state.beginRaid(location, false);
    for (const index of sequence) {
      const room = cfg.rooms[index];
      sim.spawnRoom(run, index);
      if (room.chest) {
        assert.ok(state.openTreasure(location), "Сундук при подтверждённой победе");
        coins += loot.chest;
        result.cleared++;
        continue;
      }
      if (room.boss) state.reachRaidBoss();
      let ticks = 0;
      while (!run.over && !canLeaveCombat(run) && ticks < 150 / dt) {
        if (ticks % 8 === 0 && sim.inBattle(run) && !(room.boss && bossAutoOnly)) actions(run, room.boss, tactics);
        sim.tick(run, dt);
        state.advanceRaidTime(dt);
        for (const event of run.events) {
          if (event.type === "kill" && !event.unit.noLoot) coins += event.boss ? loot.boss : loot.normal;
          if (event.type === "bossEscaped") coins += loot.boss;
          if (event.boss || event.type === "bossEscaped") state.completeLocation(location);
        }
        if (room.boss) {
          const boss = run.enemies.find(enemy => enemy.kind === bossKind);
          if (boss) result.bossMinHp = Math.min(result.bossMinHp, boss.hp / boss.maxHp);
          result.bossCasts += run.fx.filter(f => f.type === "summon" || f.type === "swampPhase").length;
          for (const hero of Object.values(run.heroes)) {
            result.lowestAllyHp = Math.min(result.lowestAllyHp, Math.max(0, hero.hp / hero.maxHp));
          }
        }
        run.events.length = run.fx.length = 0;
        ticks++;
      }
      if (room.boss) result.bossSeconds = ticks * dt;
      if (run.over || !canLeaveCombat(run)) {
        result.firstFailure = room.id;
        break;
      }
      result.cleared++;
      if (location === "dragonCity") recoverBeforeCityRoom(run);
    }
    result.survivors = Object.values(run.heroes).filter(hero => hero.alive).length;
    result.wiped = run.over === "wipe";
    result.potionsSpent = startingPotions - run.potionsLeft;
    // Модель подбирает 85% добычи и не берёт случайные зелья с пола.
    state.finishRaid(run.over ? "wipe" : result.firstFailure ? "retreat" : "win", Math.floor(coins * 0.85));
    return result;
  });
}

function checkCityTransition() {
  const build = {
    investment: 15000,
    skills: ["block", "dispel", "multishot", "fireball", "fireTornado", "righteousFury"],
    panel: ["heal", "block", "taunt", "potion", "dispel", "fireball", "fireTornado", "multishot", "righteousFury"],
    upgrades: { panelSlots: 4, manaRegen: 3, wArmor: 4, pHp: 4, rHp: 4,
      rSpeed: 9, healHaste: 4, wDmg: 10, wTempo: 4, potionStock: 4, manaOnRoom: 4, manaOnKill: 2,
      fireDmg: 3, fireTornadoHaste: 1, fireTornadoDamage: 2, wHpMastery: 1, rDmgMastery: 1, healWard: 2, righteousFuryHeal: 2 }
  };
  prepareRaid(build, undefined, "dragonCity");
  assert.equal(state.locationUnlocked("swamp"), false);
  const invested = build.investment - state.data.coins;
  const runes = state.data.runes;
  const city = raid("dragonCity", 519, true);
  assert.equal(city.cleared, cfg.locations.dragonCity.rooms.length + 1, JSON.stringify(city));
  assert.equal(state.locationUnlocked("swamp"), true);
  assert.equal(state.data.runes, runes + 1);
  let next = raid("swamp", 519, true);
  // После первой победы в городе пробы в топях идут в том же сохранении.
  for (let attempt = 1; next.wiped && attempt <= 10; attempt++) {
    assert.equal(state.data.runes, runes + 1);
    next = raid("swamp", 519 + attempt * 9421, true);
  }
  assert.equal(next.cleared, 10, JSON.stringify(next));
  assert.equal(state.data.runes, runes + 2);
  console.log(`Город → топи: ${city.cleared} + ${next.cleared} комнат и два сундука в одном сохранении; до города вложено ${invested} монет`);
  console.log(`  лич ${next.bossSeconds.toFixed(1)} с, минимум ОЗ героя ${Math.round(100 * next.lowestAllyHp)}%, зелья за рейд ${next.potionsSpent}`);
}

function balance() {
  checkCityTransition();
  const seeds = [11, 193, 519, 1584, 2777, 4321, 7238, 9012, 11031, 23881, 39877, 63671];
  for (const build of builds) {
    const fullClearGold = prepareRaid(build);
    const invested = build.investment - state.data.coins;
    const scores = [];
    for (const seed of seeds) {
      prepareRaid(build);
      const defeats = [];
      let result;
      for (let attempt = 0; attempt <= 10; attempt++) {
        result = raid("swamp", seed + attempt * 9421, true);
        if (!result.firstFailure) break;
        defeats.push(result.firstFailure);
        buyRanks({ ...basePlan, ...build.upgrades, ...nextRanks });
      }
      scores.push({ seed, defeats, ...result });
    }
    const victories = scores.filter(result => !result.firstFailure);
    const maxWipes = Math.max(...scores.map(result => result.defeats.length));
    const first = victories.filter(result => result.defeats.length === 0).length;
    const bossSeconds = victories.map(result => result.bossSeconds);
    console.log(`${build.name}: ${invested} монет из ${build.investment}; чистые проходы прежних локаций ≈${fullClearGold} монет`);
    console.log(`  топи: ${victories.length}/${seeds.length} побед, ${first} с первой попытки, максимум вайпов ${maxWipes}; босс ${Math.min(...bossSeconds).toFixed(1)}–${Math.max(...bossSeconds).toFixed(1)} с`);
    console.log(`  неудачи по комнатам: ${scores.flatMap(result => result.defeats).join(", ") || "—"}`);
    console.log(`  выжившие в победах (от ${Math.min(...victories.map(result => result.survivors))} до ${Math.max(...victories.map(result => result.survivors))})`);
    const lowestHp = victories.map(result => Math.round(100 * result.lowestAllyHp));
    console.log(`  минимум ОЗ героя на боссе ${Math.min(...lowestHp)}–${Math.max(...lowestHp)}%, зелья за рейд до ${Math.max(...victories.map(result => result.potionsSpent))}`);
    if (process.env.SWAMP_TEST_VERBOSE) console.log(JSON.stringify(scores));
    assert.equal(victories.length, seeds.length, "Прогрессия должна побеждать после не более десяти вайпов");
    assert.ok(victories.every(result => result.cleared === 10));
    const lowBudget = seeds.slice(0, 6).map(seed => {
      prepareRaid(build, 5100);
      return raid("swamp", seed, false);
    });
    const controlWipes = lowBudget.filter(result => result.firstFailure);
    console.log(`  контроль без ответов на касты при бюджете 5100: ${controlWipes.length}/${lowBudget.length} поражений; комнаты ${controlWipes.map(result => result.firstFailure).join(", ") || "—"}`);
    const bossAutoOnly = seeds.map(seed => {
      prepareRaid(build);
      state.setAuto("heal", true);
      return raid("swamp", seed, true, { bossAutoOnly: true });
    });
    const reachedAltar = bossAutoOnly.filter(result => result.bossSeconds > 0);
    const autoVictories = reachedAltar.filter(result => !result.firstFailure).length;
    const autoWipes = reachedAltar.filter(result => result.wiped).length;
    assert.ok(reachedAltar.length > autoVictories, "Лич должен наказывать за игру одними автоатаками и автолечением");
    console.log(`  контроль без ручных действий на боссе: ${reachedAltar.length}/${bossAutoOnly.length} дошли до алтаря, ${autoVictories} побед, ${autoWipes} вайпов на боссе`);
  }
}

if (!process.argv.includes("--balance")) mechanics();
if (!process.argv.includes("--mechanics")) balance();
