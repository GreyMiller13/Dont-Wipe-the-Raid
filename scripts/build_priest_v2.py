# Сборка игровых WebP жрицы из утверждённых PNG. Запуск: python scripts/build_priest_v2.py
import math
from pathlib import Path

import numpy as np
from PIL import Image


ASSETS = Path(__file__).resolve().parents[1] / "prototype" / "assets"
IDLE_CROP = (94, 36, 814, 1452)
IDLE_SIZE = (240, 472)
CAST_SIZE = (384, 512)


def open_rgba(path):
    with Image.open(path) as image:
        return image.convert("RGBA")


def open_atlas(sprites, action, frame_size, count):
    atlas = open_rgba(sprites / f"priest-v2-{action}-atlas.png")
    expected_size = (frame_size[0] * count, frame_size[1])
    if atlas.size != expected_size:
        raise ValueError(f"{action}: размер атласа {atlas.size}, ожидается {expected_size}")
    return atlas


def cast_staff_head(source, dx, dy, angle, charge):
    # В кадрах выпуска шар перекрывает камень. Восстанавливаем его из стойки
    # с теми же поворотом вокруг хвата, окраской и свечением, что в атласе.
    crown = np.array(source.crop((606, 90, 752, 290)))
    brightness = crown[:, :, :3].max(axis=2).astype(float) / 255
    red = np.stack((brightness * 255, brightness**4 * 43, brightness**6 * 18), axis=-1)
    y, x = np.indices(brightness.shape)
    gem = np.clip((1 - ((x - 73) / 32)**2 - ((y - 79) / 32)**2) * 7, 0, 1)[:, :, None]
    tint = gem * charge
    crown[:, :, :3] = np.rint(crown[:, :, :3] * (1 - tint) + red * tint).astype(np.uint8)

    radians = math.radians(angle)
    cos, sin = math.cos(radians), math.sin(radians)
    grip_x, grip_y = 679 + dx, 565 + dy
    matrix = (
        cos, sin, 73 - cos * grip_x - sin * grip_y,
        -sin, cos, 475 + sin * grip_x - cos * grip_y,
    )
    head = Image.fromarray(crown).transform(
        (1250, 228), Image.Transform.AFFINE, matrix, Image.Resampling.BILINEAR
    )
    head = head.crop((94, -84, 1246, 228)).resize((384, 104), Image.Resampling.LANCZOS)

    center_x = round((grip_x + 396 * sin - 94) / 3)
    center_y = round((grip_y - 396 * cos + 84) / 3)
    radius = 16 + 5 * charge
    extent = math.ceil(radius)
    y, x = np.mgrid[-extent:extent + 1, -extent:extent + 1]
    falloff = np.maximum(0, 1 - np.hypot(x, y) / radius)**2
    alpha = np.rint(255 * charge * 0.38 * falloff).astype(np.uint8)
    glow = Image.new("RGBA", alpha.shape, (240, 43, 9))
    glow.putalpha(Image.fromarray(alpha))
    head.alpha_composite(glow, (center_x - extent, center_y - extent))
    return head


def remove_cast_projectile(atlas, source):
    # Прямоугольники покрытия шара в утверждённом атласе, по координатам кадра.
    # В двух последних кадрах он уже отделился, под ним прозрачный фон.
    launch = (
        ((201, 75, 215, 89), (15, -9, 4, 1)),
        ((194, 69, 259, 93), (22, -5, 6, 0.75)),
        ((245, 64, 312, 93), None),
        ((310, 65, 366, 87), None),
    )
    for frame, (box, pose) in enumerate(launch, start=4):
        left, top, right, bottom = box
        offset = frame * CAST_SIZE[0]
        destination = (offset + left, top, offset + right, bottom)
        patch = cast_staff_head(source, *pose).crop(box) if pose else (0, 0, 0, 0)
        atlas.paste(patch, destination)


def save_priest_v2(sprites, out):
    source = open_rgba(sprites / "priest-v2-clean.png")
    idle = source.crop(IDLE_CROP).resize(IDLE_SIZE, Image.Resampling.LANCZOS)
    # Старые карточки героя ожидают холст 152×116 и берут лицо из области (57, 38, 38, 43).
    portrait = Image.new("RGBA", (152, 116))
    portrait.alpha_composite(idle.resize((43, 84), Image.Resampling.LANCZOS), (49, 31))
    images = {
        "idle": idle,
        "portrait": portrait,
        "walk": open_atlas(sprites, "walk", IDLE_SIZE, 8),
        "heal": open_atlas(sprites, "heal", CAST_SIZE, 8),
        "fire-cast": open_atlas(sprites, "fire-cast", CAST_SIZE, 8),
        "death": open_atlas(sprites, "death", (576, 472), 4),
    }
    remove_cast_projectile(images["fire-cast"], source)

    out.mkdir(parents=True, exist_ok=True)
    for action, image in images.items():
        image.save(out / f"priest-v2-{action}.webp", lossless=True, quality=90, method=6)


if __name__ == "__main__":
    save_priest_v2(ASSETS / "sprites", ASSETS / "out")
