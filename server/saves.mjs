const forbiddenKeys = new Set(["__proto__", "constructor", "prototype"]);
const progressFlags = [
  "welcomePending", "prologuePending", "location1Done", "cryptDone", "wildsDone", "forgeDone",
  "riftDone", "dragonCityDone", "swampDone", "ancientMagicDone", "frostPassDone", "lichCastleDone", "lichDiaryFound", "lichDiaryDeciphered", "lichBattlePlanSeen"
];

export const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isBoolean = value => typeof value === "boolean";
const isNonnegative = value => Number.isFinite(value) && value >= 0;
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const isText = value => typeof value === "string" && value.length > 0 && value.length <= 120;
const isVolume = value => isNonnegative(value) && value <= 1;

function safeJson(value, depth = 0) {
  if (depth > 24) return false;
  if (Array.isArray(value)) return value.every(item => safeJson(item, depth + 1));
  if (isRecord(value)) {
    return Object.entries(value).every(([key, item]) => !forbiddenKeys.has(key) && safeJson(item, depth + 1));
  }
  return typeof value !== "number" || Number.isFinite(value);
}

function optional(record, keys, check) {
  return keys.every(key => !Object.hasOwn(record, key) || check(record[key]));
}

function entriesMatch(record, check) {
  return isRecord(record) && Object.values(record).every(check);
}

function uniqueChoices(values, choices) {
  return Array.isArray(values) && values.length <= choices.length && new Set(values).size === values.length &&
    values.every(value => choices.includes(value));
}

function validSettings(settings) {
  return isRecord(settings) && optional(settings, ["music", "sound"], isVolume) &&
    optional(settings, ["skillHotkeys"], keys => Array.isArray(keys) && keys.length <= 64 &&
      keys.every(key => isRecord(key) && isText(key.code) && isText(key.label)));
}

function validRaidStats(raid) {
  return isRecord(raid) && optional(raid, ["seconds"], isNonnegative) &&
    optional(raid, ["coins", "runes", "starts", "win", "retreat", "wipe"], isCount) &&
    optional(raid, ["partial"], isBoolean) &&
    optional(raid, ["recentOutcomes"], value => uniqueChoices(value, ["win", "retreat", "wipe"])) &&
    optional(raid, ["locations"], locations => entriesMatch(locations, stats =>
      isRecord(stats) && optional(stats, ["attempts", "bossReached", "bossVictories", "retreat", "wipe"], isCount) &&
      optional(stats, ["firstVictory"], value => value === null || isCount(value)) &&
      optional(stats, ["bestBossSeconds"], value => value === null || isNonnegative(value)))) &&
    optional(raid, ["active"], active => active === null || (isRecord(active) &&
      isText(active.location) && isNonnegative(active.seconds) &&
      optional(active, ["treasureOnly", "bossDefeated", "wiped"], isBoolean) &&
      optional(active, ["bossStartedAt"], value => value === null || isNonnegative(value))));
}

export function validSave(save) {
  // State.load заполняет недостающие поля старых сохранений. Новые поля сохраняются без преобразований.
  return isRecord(save) && isBoolean(save.started) && isCount(save.coins) && safeJson(save) &&
    optional(save, progressFlags, isBoolean) && optional(save, ["runes", "skillResets"], isCount) &&
    optional(save, ["upgrades"], value => entriesMatch(value, isCount)) &&
    optional(save, ["upgradeSpent"], value => value === null ||
      (isRecord(value) && isCount(value.coins) && isCount(value.runes))) &&
    optional(save, ["autoSkills", "treasuresOpened"], value => entriesMatch(value, isBoolean)) &&
    optional(save, ["panel"], panel => Array.isArray(panel) && panel.length <= 64 &&
      panel.every(slot => slot === null || isText(slot))) &&
    optional(save, ["bestiary"], value => entriesMatch(value, kinds => Array.isArray(kinds) && kinds.every(isText))) &&
    optional(save, ["lichFinalRoute"], value => value === null || isText(value)) &&
    optional(save, ["lichEndings"], value => uniqueChoices(value, ["victory", "fear", "priestess"])) &&
    optional(save, ["settings"], validSettings) && optional(save, ["raidStats"], validRaidStats);
}
