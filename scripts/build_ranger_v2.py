# Сборка игровых WebP лучника из утверждённых PNG. Запуск: python scripts/build_ranger_v2.py
from pathlib import Path

from PIL import Image, ImageDraw


ASSETS = Path(__file__).resolve().parents[1] / "prototype" / "assets"
IDLE_CROP = (0, 36, 1104, 1476)
IDLE_SIZE = (368, 480)
ATTACK_SIZE = (368, 464)


def open_rgba(path):
    with Image.open(path) as image:
        return image.convert("RGBA")


def open_atlas(sprites, action, frame_size, count):
    atlas = open_rgba(sprites / f"ranger-v2-{action}-atlas.png")
    expected_size = (frame_size[0] * count, frame_size[1])
    if atlas.size != expected_size:
        raise ValueError(f"{action}: размер атласа {atlas.size}, ожидается {expected_size}")
    return atlas


def add_bow_effects(attack, *, multishot):
    atlas = attack.copy()
    width, height = ATTACK_SIZE
    color = "#b4e583" if multishot else "#77ddff"
    light = "#fff9db"
    for frame, x, y in ((2, 286, 162), (3, 300, 120), (4, 298, 119), (5, 283, 120)):
        effect = Image.new("RGBA", (width, height))
        draw = ImageDraw.Draw(effect)
        if frame < 5 and multishot:
            for spread in (-10, 0, 10):
                draw.line((x - 30, y, x + 24, y + spread), fill=color, width=2)
                draw.point((x + 25, y + spread), fill=light)
        elif frame < 5:
            draw.line((x - 43, y, x + 27, y), fill=color, width=3)

        if frame == 5 or not multishot:
            dx, dy = (24, 15) if multishot else (32, 9)
            if frame < 5:
                dx, dy = (9 + 3 * (frame - 2), 5 + frame - 2)
            draw.polygon(
                ((x - dx, y), (x - 3, y - 2), (x, y - dy), (x + 3, y - 2),
                 (x + dx, y), (x + 3, y + 2), (x, y + dy), (x - 3, y + 2)),
                fill=color,
            )
            draw.rectangle((x - 1, y - 1, x + 1, y + 1), fill=light)
        if frame == 5:
            for dx, dy in ((25, -10), (34, 3), (18, 12)):
                draw.rectangle((x + dx, y + dy, x + dx + 1, y + dy + 1), fill=light)
        atlas.alpha_composite(effect, (frame * width, 0))
    return atlas


def save_ranger_v2(sprites, out):
    source = open_rgba(sprites / "ranger-v2.png")
    # Убираем шум полупрозрачного фона, сохраняя мягкие края силуэта.
    alpha_levels = [max(0, min(255, round((alpha - 12) * 255 / 241))) for alpha in range(256)]
    source.putalpha(source.getchannel("A").point(alpha_levels))
    idle = source.crop(IDLE_CROP).resize(IDLE_SIZE, Image.Resampling.LANCZOS)
    portrait = Image.new("RGBA", (152, 116))
    # Голова и плечи входят в прямоугольник (57, 38, 38, 43), используемый интерфейсом.
    portrait_sprite = source.crop((124, 97, 952, 1450)).resize((46, 75), Image.Resampling.LANCZOS)
    portrait.alpha_composite(portrait_sprite, (54, 39))
    attack = open_atlas(sprites, "attack", ATTACK_SIZE, 8)
    images = {
        "idle": idle,
        "portrait": portrait,
        "walk": open_atlas(sprites, "walk", IDLE_SIZE, 6),
        "attack": attack,
        "multishot": add_bow_effects(attack, multishot=True),
        "precise": add_bow_effects(attack, multishot=False),
        "death": open_atlas(sprites, "death", (576, 488), 6),
    }

    out.mkdir(parents=True, exist_ok=True)
    for action, image in images.items():
        image.save(out / f"ranger-v2-{action}.webp", lossless=True, quality=90, method=6)


if __name__ == "__main__":
    save_ranger_v2(ASSETS / "sprites", ASSETS / "out")
