# Сборка игровых WebP воина. Запуск: python scripts/build_warrior_v2.py
from pathlib import Path

from PIL import Image


def save_warrior_v2(sprites, out):
    out.mkdir(parents=True, exist_ok=True)
    with Image.open(sprites / "warrior-v2.png") as original:
        source = original.convert("RGBA")
    source.putalpha(source.getchannel("A").point(lambda a: 0 if a < 40 else a))
    # Та же камера, что при подготовке восьми кадров ходьбы.
    idle = source.transform((320, 472), Image.Transform.AFFINE,
                            (1 / 0.324, 0, 65, 0, 1 / 0.324, 20), Image.Resampling.BICUBIC)
    portrait = Image.new("RGBA", (152, 116))
    portrait.alpha_composite(source.crop((244, 110, 924, 1425)).resize((40, 77), Image.Resampling.LANCZOS), (66, 37))
    for action, image in (("idle", idle), ("portrait", portrait)):
        image.save(out / f"warrior-v2-{action}.webp", lossless=True, method=6)

    for action, width, height, count in (("walk", 320, 472, 8), ("attack", 352, 592, 6), ("death", 576, 472, 4)):
        with Image.open(sprites / f"warrior-v2-{action}-atlas.png") as atlas:
            if atlas.size != (width * count, height):
                raise ValueError(f"{action}: неверный размер атласа {atlas.size}")
            atlas.save(out / f"warrior-v2-{action}.webp", lossless=True, method=6)


if __name__ == "__main__":
    assets = Path(__file__).resolve().parents[1] / "prototype" / "assets"
    save_warrior_v2(assets / "sprites", assets / "out")
