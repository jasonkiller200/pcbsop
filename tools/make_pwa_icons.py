"""產生 PWA 圖示（PCB 藍底 + 鑽孔 + 勾選，與 app/static/icon.svg 同設計）：python tools/make_pwa_icons.py

輸出至 app/static/icons/：
  icon-192.png / icon-512.png         一般圖示（圓角藍底）
  icon-maskable-512.png               Android 自適應圖示（滿版底色，圖形置於 80% 安全區內）
  apple-touch-icon.png (180)          iOS 主畫面圖示（滿版底色，iOS 自行加圓角）

圖示為 Chrome PWA 安裝的必要條件（192px + 512px PNG；SVG 不算）。
"""
import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "app", "static", "icons")

SLATE = (51, 65, 85, 255)      # #334155（Industrial Slate，與 MASTER.md / icon.svg 一致）
WHITE = (255, 255, 255, 255)
PANEL = (255, 255, 255, 26)    # 白色 0.10
TRACE = (203, 213, 225, 255)   # #cbd5e1
CHECK = (52, 211, 153, 255)    # #34d399（Stock Emerald 高對比勾選）

SS = 4  # 超取樣倍率（抗鋸齒）


def _artwork(size: int) -> Image.Image:
    """依 192 座標系繪製圖形（不含藍底，藍底畫在主管道上），縮放至 size。"""
    k = size / 192
    art = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(art)

    # 內框（白色 14% 底 + 6px 白框）
    d.rounded_rectangle([k * 34, k * 34, k * 158, k * 158], radius=k * 18,
                        fill=PANEL, outline=WHITE, width=max(1, int(k * 6)))

    # 四個鑽孔
    for (cx, cy) in ((62, 64), (130, 64), (62, 128), (130, 128)):
        d.ellipse([k * cx - k * 10, k * cy - k * 10, k * cx + k * 10, k * cy + k * 10], fill=WHITE)

    # 電路走線（#cbd5e1、6px、圓頭）
    w = max(1, int(k * 6))
    for (x1, y1, x2, y2) in ((72, 64, 120, 64), (62, 74, 62, 118), (72, 128, 120, 128)):
        d.line([k * x1, k * y1, k * x2, k * y2], fill=TRACE, width=w)
        for (px, py) in ((x1, y1), (x2, y2)):
            d.ellipse([k * px - w / 2, k * py - w / 2, k * px + w / 2, k * py + w / 2], fill=TRACE)

    # 勾選（Stock Emerald 10px、圓頭圓角）
    w = max(1, int(k * 10))
    pts = [(k * 80, k * 98), (k * 92, k * 110), (k * 116, k * 84)]
    d.line(pts, fill=CHECK, width=w, joint="curve")
    for (px, py) in (pts[0], pts[-1]):
        d.ellipse([px - w / 2, py - w / 2, px + w / 2, py + w / 2], fill=CHECK)

    return art


def draw_icon(size: int, maskable: bool = False, fullbleed: bool = False,
              art_scale: float = 1.0) -> Image.Image:
    S = size * SS
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    if maskable:
        # 滿版底色 + 圖形縮至中央 80% 安全區
        d.rectangle([0, 0, S, S], fill=SLATE)
        art = _artwork(int(S * 0.80))
        off = (S - art.width) // 2
        img.alpha_composite(art, (off, off))
    elif fullbleed:
        # 滿版底色（iOS apple-touch-icon 用，iOS 會自行加圓角）
        d.rectangle([0, 0, S, S], fill=SLATE)
        art = _artwork(int(S * art_scale))
        off = (S - art.width) // 2
        img.alpha_composite(art, (off, off))
    else:
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.1875), fill=SLATE)
        img.alpha_composite(_artwork(S))

    return img.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    outputs = {
        "icon-192.png": draw_icon(192),
        "icon-512.png": draw_icon(512),
        "icon-maskable-512.png": draw_icon(512, maskable=True),
        "apple-touch-icon.png": draw_icon(180, fullbleed=True, art_scale=0.92),
    }
    for name, im in outputs.items():
        path = os.path.join(OUT_DIR, name)
        im.save(path, "PNG", optimize=True)
        print(f"wrote {path} ({os.path.getsize(path)} bytes)")


if __name__ == "__main__":
    main()