"""Подготовить статические файлы игры в _site для VPS или GitHub Pages."""

import filecmp
import shutil
from html.parser import HTMLParser
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "prototype"
SITE = ROOT / "_site"

# Каталоги с рабочей графикой также содержат исходники и стенды анимации.
ASSET_PATTERNS = (
    "backgrounds/*.webp",
    "sprites/dragon-city/*-atlas.png", "sprites/dragon-city/*-atlas.webp",
    "sprites/dragon-city/black-dragon-full-idle.webp",
    "sprites/ancient-magic/*-atlas.png", "sprites/ancient-magic/dryad-idle.png",
    "sprites/ancient-magic/bronze-sentinel-idle.png", "sprites/ancient-magic/seal-keeper-idle.png",
    "sprites/frost-pass/*.webp",
    "sprites/lich-castle/*.webp",
    "out/*.webp", "out/bestiary/*.webp", "out/skills/*.webp",
    "out/music/*.mp3", "out/music/CREDITS.txt", "out/favicon-lich.ico",
    "video/trailer-ru-720p.mp4",
    "social/raid-preview.jpg",
    "out/arrow.png", "out/arrow-multishot.png", "out/arrow-precise.png", "out/chest-v2.png",
    "out/coin.png", "out/rune.png", "out/cursor-target.png", "out/icon-heal.png",
    "out/status-*.png", "out/menu-*.png", "out/map-*.png",
    "out/fireball-flight-f*.png", "out/fireball-impact-f*.png", "out/room1[6-9].jpg",
)
LOCAL_ART = {
    "backgrounds/dragon-menu-v4.webp",
    "backgrounds/dragon-menu-v4-optimized.webp",  # Референс в материалах пролога.
    "backgrounds/lich-battle-moonlit-chapel.webp",
    "backgrounds/skill-tree-cemetery-v2.webp",
}


class GamePage(HTMLParser):
    def __init__(self):
        super().__init__()
        self.files = {Path("index.html")}

    def handle_starttag(self, tag, attrs):
        if tag not in ("script", "link"):
            return
        attrs = dict(attrs)
        url = attrs.get("src" if tag == "script" else "href")
        if url:
            parts = urlsplit(url)
            if not parts.scheme and not parts.netloc:
                self.files.add(Path(parts.path))


def build():
    page = GamePage()
    page.feed((SOURCE / "index.html").read_text(encoding="utf-8"))
    assets = SOURCE / "assets"
    files = page.files
    for pattern in ASSET_PATTERNS:
        matches = list(assets.glob(pattern))
        if not matches:
            raise FileNotFoundError(f"В сборке отсутствует ресурс: {pattern}")
        for src in matches:
            if src.relative_to(assets).as_posix() not in LOCAL_ART:
                files.add(src.relative_to(SOURCE))

    if SITE.resolve() != SITE:
        raise ValueError(f"Ожидался каталог внутри проекта: {SITE}")
    previous_files = set()
    if SITE.exists():
        for path in SITE.rglob("*"):
            if path.resolve() != path:
                raise ValueError(f"Ссылка в каталоге сборки: {path}")
            if path.is_file():
                previous_files.add(path.relative_to(SITE))
    extra = previous_files - files
    if extra:
        raise ValueError("Посторонние файлы в _site: " + ", ".join(map(str, sorted(extra))))
    with TemporaryDirectory(dir=SITE.parent, prefix=".build-site-") as work:
        staging = Path(work)
        changed = []
        for name in sorted(files):
            src = SOURCE / name
            if not src.resolve().is_relative_to(SOURCE) or ".." in name.parts or name.is_absolute():
                raise ValueError(f"Путь за пределами каталога игры: {name}")
            if name in previous_files and filecmp.cmp(src, SITE / name, shallow=False):
                continue
            dest = staging / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dest)
            changed.append(name)
        for name in changed:
            dest = SITE / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            (staging / name).replace(dest)
    size = sum((SITE / name).stat().st_size for name in files)
    print(f"_site: {len(files)} файлов, {size / 2**20:.2f} МиБ")


if __name__ == "__main__":
    build()
