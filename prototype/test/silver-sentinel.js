// Запуск: node prototype/test/silver-sentinel.js
"use strict";
const assert = require("node:assert/strict");

global.window = global;
require("../js/config.js");
require("../js/state.js");
require("../js/sim.js");

const { CONFIG: cfg, Sim: sim, State: state } = DWR;
const dt = 0.025;
const kind = "silverSentinel";
const move = name => kind + name;
const bossRoom = cfg.locations.ancientMagic.rooms.find(index => cfg.rooms[index].enemies.includes(kind));

function fixture() {
  assert.ok(cfg.rooms[bossRoom]?.boss, "Дозорный должен появляться в комнате босса Древней магии");
  state.reset();
  const run = sim.createRun();
  sim.spawnRoom(run, bossRoom);
  const boss = run.enemies.find(unit => unit.kind === kind);
  run.autoSkills.clear();
  run.equipped.add("taunt");
  run.equipped.add("sacrifice");
  run.equipped.add("bomb");
  run.stats.bombRadius = cfg.canvas.w;
  run.heroes.warrior.rage = cfg.resources.rage.max;
  for (const hero of Object.values(run.heroes)) {
    hero.atkT = 1e6;
    hero.maxHp = hero.hp = 10000;
    hero.critChance = 0;
  }
  return { run, boss };
}

function stepUntil(run, seconds, description, predicate) {
  for (let i = 0; i < Math.ceil(seconds / dt); i++) {
    run.fx.length = 0;
    run.events.length = 0;
    sim.tick(run, dt);
    if (predicate()) return;
  }
  assert.fail(description);
}

function throwBomb(run, boss, damage) {
  run.bombsLeft = 1;
  run.stats.bombDamage = damage - cfg.skills.bomb.dmg;
  assert.equal(sim.useGround(run, "bomb", boss.x), true);
  stepUntil(run, 2, "Бомба должна взорваться", () => run.bombThrows.length === 0);
}

function waitForMove(run, boss, name, predicate = () => true) {
  stepUntil(run, 90, "Дозорный не начал действие " + name, () =>
    boss.attack?.ancientMove === move(name) && !boss.attack.hit && predicate(boss.attack));
  return boss.attack;
}

function waitForImpact(run, name) {
  stepUntil(run, 8, "Дозорный не попал действием " + name, () =>
    run.fx.some(effect => effect.type === move(name)));
}

function checkMovementAndSword() {
  const { run, boss } = fixture();
  const swordTargets = new Set();
  let previousX = boss.x;
  let previousAttack = boss.attack;
  let lastDash = null;
  let sword = null;
  let hitPoints;
  let dashCount = 0;
  let ignoredTaunt = false;
  let moved = false;
  stepUntil(run, 90, "Дозорный должен достать мечом все три роли", () => {
    const attack = boss.attack;
    if (boss.x !== previousX) {
      assert.ok([attack, previousAttack].some(active => active?.ancientMove === move("Dash")),
        "Дозорный изменил позицию вне рывка");
      moved = true;
    }
    previousX = boss.x;
    previousAttack = attack;
    if (attack?.ancientMove === move("Dash") && attack !== lastDash) {
      lastDash = attack;
      dashCount++;
    }
    if (attack?.ancientMove === move("Sword") && attack !== sword) {
      sword = attack;
      hitPoints = run.heroOrder.map(id => run.heroes[id].hp);
      if (lastDash?.lockedTarget) assert.equal(attack.lockedTarget, lastDash.lockedTarget);
      if (attack.lockedTarget !== run.heroes.warrior) {
        assert.equal(sim.useInstant(run, "taunt"), false, "Дозорный невосприимчив к Провокации");
        ignoredTaunt = true;
      }
    }
    if (run.fx.some(effect => effect.type === move("Sword"))) {
      const hurt = run.heroOrder.filter((id, i) => run.heroes[id].hp < hitPoints[i]);
      assert.deepEqual(hurt, [sword.lockedTarget.id], "Меч должен попадать только по выбранной цели");
      swordTargets.add(hurt[0]);
    }
    return swordTargets.size === run.heroOrder.length;
  });
  assert.ok(moved && dashCount >= 2, "Смена целей должна проходить через рывок");
  assert.ok(ignoredTaunt, "Нужно проверить Провокацию при атаке Дозорного на жрицу или лучника");
}

function checkBeamAndProtection() {
  {
    const { run, boss } = fixture();
    const { warrior } = run.heroes;
    const sword = waitForMove(run, boss, "Sword", attack => attack.lockedTarget !== warrior);
    const target = sword.lockedTarget;
    const before = warrior.hp;
    assert.equal(sim.useInstant(run, "sacrifice"), true);
    waitForImpact(run, "Sword");
    assert.ok(warrior.hp < before);
    assert.ok(!run.fx.some(effect => effect.type === "hurt" && effect.unit === target));
    assert.ok(run.fx.some(effect => effect.type === "sacrificeRedirect" && effect.from === target && effect.to === warrior));
  }

  for (const protectedTeam of [false, true]) {
    const { run, boss } = fixture();
    waitForMove(run, boss, "Beam");
    const before = run.heroOrder.map(id => run.heroes[id].hp);
    const { warrior } = run.heroes;
    if (protectedTeam) assert.equal(sim.useInstant(run, "sacrifice"), true);
    waitForImpact(run, "Beam");
    const hurt = run.fx.filter(effect => effect.type === "hurt" && effect.unit.id);
    assert.deepEqual(hurt.map(effect => effect.unit.id), protectedTeam
      ? run.heroOrder.map(() => warrior.id)
      : run.heroOrder, "Луч должен задеть всех живых героев с учётом перенаправления");
    const lost = run.heroOrder.map((id, i) => before[i] - run.heroes[id].hp);
    assert.equal(lost.filter(amount => amount > 0).length, protectedTeam ? 1 : run.heroOrder.length);
    if (protectedTeam) {
      const redirects = run.fx.filter(effect => effect.type === "sacrificeRedirect");
      assert.deepEqual(redirects.map(effect => effect.from.id), run.heroOrder.filter(id => id !== warrior.id));
    }
  }
}

function checkBeamTimingAndInterrupt() {
  const { run, boss } = fixture();
  let elapsed = 0;
  stepUntil(run, 4, "Первый луч должен начать готовиться на 3,2 с", () => {
    elapsed += dt;
    return boss.attack?.ancientMove === move("Beam");
  });
  assert.ok(Math.abs(elapsed - 3.2) < 1e-8);
  assert.equal(boss.attack.windup, 1.1);
  assert.equal(boss.silverSentinel.beamT, 8);
  const firstBeam = boss.attack;
  const before = run.heroOrder.map(id => run.heroes[id].hp);
  stepUntil(run, 0.6, "Дозорный продолжает подготовку луча", () => firstBeam.t >= 0.45);
  run.noiseBombsLeft = 1;
  assert.equal(sim.useGround(run, "noiseBomb", boss.x), true);
  stepUntil(run, 0.65, "Шумовая бомба должна прервать луч до выпуска", () =>
    run.fx.some(f => f.type === "castInterrupted" && f.unit === boss));
  assert.ok(!firstBeam.hit && boss.attack !== firstBeam);
  const untilImpact = firstBeam.windup - firstBeam.t + dt;
  const remaining = boss.silverSentinel.beamT;
  let sinceBomb = 0;
  stepUntil(run, remaining + 2, "Луч должен вернуться после восстановления", () => {
    sinceBomb += dt;
    assert.ok(!run.fx.some(f => f.type === move("Beam")));
    if (sinceBomb <= untilImpact) assert.deepEqual(run.heroOrder.map(id => run.heroes[id].hp), before);
    return boss.attack?.ancientMove === move("Beam");
  });
  assert.ok(sinceBomb + 1e-8 >= remaining);
  assert.equal(boss.silverSentinel.beamT, 8);
}

function checkDischarge() {
  const { run, boss } = fixture();
  throwBomb(run, boss, boss.maxArmor);
  const { warrior, priest, ranger } = run.heroes;
  warrior.x = boss.x - cfg.battle.warriorStopRange;
  priest.x = boss.x;
  ranger.x = boss.x > cfg.canvas.w / 2 ? 0 : cfg.canvas.w;
  waitForImpact(run, "Discharge");
  const hurt = run.fx.filter(effect => effect.type === "hurt" && effect.unit.id);
  const expected = run.heroOrder.filter(id => Math.abs(run.heroes[id].x - boss.x) <= boss.def.discharge.radius);
  assert.deepEqual(expected, [warrior.id, priest.id]);
  assert.deepEqual(hurt.map(effect => effect.unit.id), expected, "Разряд должен попасть только в пределах радиуса");
}

function checkArmorAndRepair() {
  const { run, boss } = fixture();
  const { maxHp, maxArmor } = boss;
  const limit = maxHp / 4;
  const burst = maxArmor + maxHp * 2;
  const initialDamage = Math.min(30, maxArmor - 1);
  assert.ok(initialDamage > 0);
  assert.equal(boss.armor, maxArmor);
  throwBomb(run, boss, initialDamage);
  assert.equal(boss.armor, maxArmor - initialDamage);
  assert.equal(boss.hp, maxHp);

  for (let window = 1; window <= 4; window++) {
    const before = boss.hp;
    throwBomb(run, boss, burst);
    assert.equal(boss.armor, 0);
    assert.equal(boss.hp, before, "Урон пробития брони не должен переходить на здоровье");
    assert.equal(boss.silverSentinel.phase, "discharge");

    throwBomb(run, boss, burst);
    assert.equal(boss.hp, before, "До начала ремонта здоровье защищено");
    stepUntil(run, 8, "Дозорный не начал ремонт", () => boss.silverSentinel.phase === "repair");
    assert.equal(boss.armor, 0);
    if (window === 1) {
      throwBomb(run, boss, initialDamage);
      assert.equal(boss.hp, before - initialDamage);
    }
    throwBomb(run, boss, burst);
    assert.equal(boss.hp, before - limit);
    assert.equal(boss.alive, window < 4, "Поражение Дозорного возможно только после четырёх окон полного урона");
    if (!boss.alive) break;
    throwBomb(run, boss, burst);
    assert.equal(boss.hp, before - limit, "Последующий удар не должен превышать лимит окна ремонта");
    stepUntil(run, 15, "Дозорный не восстановил броню", () => boss.armor === maxArmor);
    assert.equal(boss.hp, before - limit, "Ремонт восстанавливает броню, но сохраняет потерянное здоровье");
  }
  assert.ok(run.events.some(event => event.type === "kill" && event.unit === boss && event.boss));
  assert.equal(sim.inBattle(run), false);
}

checkMovementAndSword();
checkBeamAndProtection();
checkBeamTimingAndInterrupt();
checkDischarge();
checkArmorAndRepair();
console.log("Серебряный дозорный прошёл проверку рывков, меча, луча, перенаправления, разряда и цикла ремонта");
