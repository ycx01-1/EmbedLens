#!/usr/bin/env python3
"""生成 EmbedLens 应用图标：深色底板 + 镜头环 + 示波脉冲 + 断点灯。

只在 1024 逻辑画布上描述一次，再用 4 倍超采样绘制后缩放，
保证 16px 任务栏图标仍然可辨。输出 build/icon.png 与多尺寸 build/icon.ico。
"""
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 1024
SS = 4
CANVAS = SIZE * SS

BG_TOP = (18, 26, 30)
BG_BOTTOM = (9, 14, 17)
RING_INNER = (8, 15, 18)
RING = (116, 220, 201)
WAVE = (183, 246, 234)
DOT = (242, 179, 107)
BORDER = (255, 255, 255, 12)

CENTER = (500, 488)
RING_RADIUS = 300
RING_WIDTH = 70


def s(value: float) -> int:
    """逻辑坐标 -> 超采样坐标。"""
    return int(round(value * SS))


def rounded_gradient(size: int) -> Image.Image:
    """圆角方形底板：竖直双色渐变 + 顶部极淡高光。"""
    gradient = Image.new('RGB', (1, size))
    pixels = gradient.load()
    for y in range(size):
        ratio = y / (size - 1)
        # 顶部高光衰减更快，避免整体发灰
        eased = ratio ** 0.85
        pixels[0, y] = tuple(int(BG_TOP[i] + (BG_BOTTOM[i] - BG_TOP[i]) * eased) for i in range(3))
    board = gradient.resize((size, size), Image.BILINEAR)

    mask = Image.new('L', (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=s(224), fill=255)
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    canvas.paste(board, (0, 0), mask)
    return canvas


def draw_icon() -> Image.Image:
    canvas = rounded_gradient(CANVAS)
    draw = ImageDraw.Draw(canvas, 'RGBA')

    # 内描边：让图标在浅色桌面上也有轮廓
    draw.rounded_rectangle(
        (s(6), s(6), CANVAS - s(6), CANVAS - s(6)),
        radius=s(220),
        outline=BORDER,
        width=s(3),
    )

    # 镜头环：实心深色内圈 + 青色圆环，缩到 16px 仍是一枚清楚的环形
    inner_radius = RING_RADIUS - RING_WIDTH // 2
    draw.ellipse(
        (
            s(CENTER[0] - inner_radius),
            s(CENTER[1] - inner_radius),
            s(CENTER[0] + inner_radius),
            s(CENTER[1] + inner_radius),
        ),
        fill=RING_INNER,
    )
    draw.ellipse(
        (
            s(CENTER[0] - RING_RADIUS),
            s(CENTER[1] - RING_RADIUS),
            s(CENTER[0] + RING_RADIUS),
            s(CENTER[1] + RING_RADIUS),
        ),
        outline=RING,
        width=s(RING_WIDTH),
    )

    # 环内示波脉冲：一次明显的上下尖峰，像捕捉到的事件
    points = [
        (330, 514),
        (424, 514),
        (470, 424),
        (528, 602),
        (584, 462),
        (622, 514),
        (678, 514),
    ]
    draw.line([(s(x), s(y)) for x, y in points], fill=WAVE, width=s(58), joint='curve')
    for x, y in (points[0], points[-1]):
        draw.ellipse((s(x - 29), s(y - 29), s(x + 29), s(y + 29)), fill=WAVE)

    # 断点灯：环外右下角的一点琥珀，和环留出间隙，缩到 16px 也不会被环吃掉
    dot = (758, 748)
    draw.ellipse(
        (s(dot[0] - 42), s(dot[1] - 42), s(dot[0] + 42), s(dot[1] + 42)),
        fill=(9, 14, 17, 255),
    )
    draw.ellipse(
        (s(dot[0] - 32), s(dot[1] - 32), s(dot[0] + 32), s(dot[1] + 32)),
        fill=DOT,
    )

    return canvas.resize((SIZE, SIZE), Image.LANCZOS)


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    out = root / 'build'
    out.mkdir(parents=True, exist_ok=True)

    icon = draw_icon()
    icon.save(out / 'icon.png')
    icon.save(
        out / 'icon.ico',
        format='ICO',
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    for size in (16, 32, 48, 180, 256, 512):
        icon.resize((size, size), Image.LANCZOS).save(out / f'icon-{size}.png')
    print(f'已生成 {out / "icon.png"} 与 {out / "icon.ico"}')


if __name__ == '__main__':
    main()
