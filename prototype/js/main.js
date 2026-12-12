// DWR :: main.js — точка входа: переключение экранов, игровой цикл, масштаб сцены.
"use strict";
window.DWR = window.DWR || {};

(function () {
  let current = null;      // активный экран
  let pendingRun = null;
  let lastTs = 0;
  const isRaidScreen = id => id === "game" || id === "lich-book";
  DWR.cancelPendingRun = () => { pendingRun = null; };

  // Показ экрана: скрывает все .screen, включает нужный; 'game' — все скрыты, виден canvas.
  DWR.showScreen = function (id) {
    const enteringCamp = id === "camp" && current !== "camp";
    current = id;
    pendingRun = null;
    if (enteringCamp) DWR.Audio.enterCamp();
    else if (id !== "camp") DWR.Audio.setTheme(isRaidScreen(id) ? DWR.Run?.state?.location : "menu");
    document.querySelectorAll(".screen").forEach(el => el.classList.remove("active"));
    if (id !== "game") {
      const el = document.getElementById("screen-" + id);
      if (el) el.classList.add("active");
      // Экраны сами перерисовывают содержимое при показе (хук redraw, если есть)
      const mod = { menu: "Screens", welcome: "Screens", prologue: "Screens", "lich-book": "Screens", news: "Screens", location: "Screens", camp: "Screens", bestiary: "Bestiary",
                    upgrade: "Upgrade", panel: "PanelEditor", results: "Screens" }[id];
      if (mod && DWR[mod] && typeof DWR[mod].redraw === "function") DWR[mod].redraw();
    } else if (DWR.Run && DWR.Run.onEnter) DWR.Run.onEnter();
  };
  DWR.currentScreen = () => current;

  window.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || event.repeat || document.querySelector("dialog[open]")) return;
    if (current !== "upgrade" && current !== "panel") return;
    const from = current;
    DWR.showScreen("location");
    document.getElementById("scr-btn-" + from)?.focus();
  });

  DWR.startRun = async function (location = "dungeon", treasureOnly = false, throneOnly = false) {
    const config = DWR.CONFIG.locations[location];
    if (pendingRun || !config?.rooms.length || !DWR.State.locationUnlocked(location)) return;
    if (treasureOnly && !DWR.State.treasureAvailable(location)) return;
    if (throneOnly && (treasureOnly || !DWR.Run.canReplayThrone(location))) return;
    const request = {};
    pendingRun = request;
    try {
      const firstRoom = throneOnly ? config.rooms.at(-1) : treasureOnly ? config.treasure : config.rooms[0];
      await DWR.Assets.preloadRoom(firstRoom);
      if (pendingRun !== request) return;
      if (DWR.Run.start(location, treasureOnly, throneOnly)) DWR.showScreen("game");
    } finally {
      if (pendingRun === request) pendingRun = null;
    }
  };

  // Завершение забега — экран итогов (вызывает run.js)
  DWR.showResults = function (result) {
    if (DWR.Screens && DWR.Screens.showResults) DWR.Screens.showResults(result);
    DWR.showScreen("results");
    if (result.reason === "win" || result.reason === "wipe") DWR.Audio.play(result.reason === "win" ? "victory" : "defeat");
  };

  // Масштаб сцены под окно
  function fit() {
    const k = Math.min(innerWidth / 1280, innerHeight / 720);
    document.getElementById("stage").style.setProperty("--stage-scale", k);
  }
  addEventListener("resize", fit);
  function saveBeforeLeaving() {
    if (isRaidScreen(current)) DWR.State.save();
    void DWR.CloudProfile.flush();
  }
  addEventListener("pagehide", saveBeforeLeaving);
  document.addEventListener("visibilitychange", () => {
    lastTs = 0;
    if (document.hidden) {
      if (current === "game" && !DWR.Run.state?.menu) DWR.Run.togglePause(-1, -1);
      saveBeforeLeaving();
    }
  });

  // Игровой цикл
  function loop(ts) {
    const elapsed = lastTs ? (ts - lastTs) / 1000 : 0;
    lastTs = ts;
    if (!document.hidden && current === "game" && DWR.Run && DWR.Run.frame) DWR.Run.frame(Math.min(0.05, elapsed), elapsed);
    requestAnimationFrame(loop);
  }

  async function initialize() {
    DWR.State.load();
    await DWR.CloudProfile.init();
    DWR.Audio.init(DWR.State.data.settings);
    document.addEventListener("cloudprofilechange", event => {
      if (event.detail.progressChanged) DWR.Audio.setVolumes(DWR.State.data.settings);
    });
    fit();
    DWR.showScreen("menu");
    document.getElementById("menu-startup")?.remove();
    requestAnimationFrame(loop);

    const cover = new Image();
    cover.fetchPriority = "high";
    cover.src = document.getElementById("menu-cover-preload").href;
    cover.decode().catch(() => {}).then(() => DWR.Screens.preloadNextScreen());
  }
  initialize();
})();
