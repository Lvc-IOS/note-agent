"""Genera icone e splash iOS di Note Agent (asset di design, nessuna logica app).
Uso: python3 design/make-assets.py   (richiede Pillow)"""
from PIL import Image, ImageDraw, ImageFilter
import math, os
OUT = os.path.join(os.path.dirname(__file__), '..', 'public')

def gradient(size, c1, c2):
    img = Image.new('RGB', (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x * 0.35 + y * 0.65) / size
            px[x, y] = tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))
    return img

def icon(size=1024):
    S = size * 2
    bg = gradient(S, (140, 108, 255), (48, 36, 196)).convert('RGBA')
    # alone morbido in alto
    glow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse((S*0.1, -S*0.35, S*0.9, S*0.5), fill=(255, 255, 255, 70))
    bg = Image.alpha_composite(bg, glow.filter(ImageFilter.GaussianBlur(S*0.06)))
    d = ImageDraw.Draw(bg)
    # foglio "nota" ruotato
    sheet = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sheet)
    w, h = S*0.46, S*0.56
    cx, cy = S*0.46, S*0.56
    sd.rounded_rectangle((cx-w/2, cy-h/2, cx+w/2, cy+h/2), radius=S*0.07, fill=(250, 250, 255, 255))
    for i, frac in enumerate((0.55, 0.78, 0.40)):
        y = cy - h/2 + h*(0.30 + 0.17*i)
        sd.rounded_rectangle((cx-w/2+w*0.14, y, cx-w/2+w*0.14+w*0.72*frac, y+S*0.028), radius=S*0.014, fill=(120, 96, 235, 255))
    sheet = sheet.rotate(-9, resample=Image.BICUBIC, center=(cx, cy))
    shadow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    shadow.paste((20, 10, 90, 150), mask=sheet.split()[3].filter(ImageFilter.GaussianBlur(S*0.03)))
    bg = Image.alpha_composite(bg, shadow.transform(shadow.size, Image.AFFINE, (1, 0, 0, 0, 1, -S*0.02)))
    bg = Image.alpha_composite(bg, sheet)
    # freccia di "lancio" in alto a destra
    d = ImageDraw.Draw(bg)
    ax, ay, r = S*0.72, S*0.30, S*0.13
    d.ellipse((ax-r, ay-r, ax+r, ay+r), fill=(255, 214, 10, 255))
    pts = [(ax, ay-r*0.55), (ax+r*0.5, ay+r*0.05), (ax+r*0.18, ay+r*0.05), (ax+r*0.18, ay+r*0.55),
           (ax-r*0.18, ay+r*0.55), (ax-r*0.18, ay+r*0.05), (ax-r*0.5, ay+r*0.05)]
    d.polygon(pts, fill=(40, 28, 150, 255))
    return bg.convert('RGB').resize((size, size), Image.LANCZOS)

master = icon(1024)
for name, s in (('icon-512.png', 512), ('icon-192.png', 192), ('apple-touch-icon.png', 180)):
    master.resize((s, s), Image.LANCZOS).save(os.path.join(OUT, name), optimize=True)
master.resize((64, 64), Image.LANCZOS).save(os.path.join(OUT, 'favicon.png'), optimize=True)

BG = (11, 11, 15)
SPLASH = [(1290,2796,430,932,3),(1179,2556,393,852,3),(1284,2778,428,926,3),(1170,2532,390,844,3),
          (1125,2436,375,812,3),(1242,2208,414,736,3),(750,1334,375,667,2),(1206,2622,402,874,3),(1320,2868,440,956,3)]
base = master.resize((260, 260), Image.LANCZOS)
mask = Image.new('L', (260, 260), 0)
ImageDraw.Draw(mask).rounded_rectangle((0, 0, 259, 259), radius=58, fill=255)
links = []
for w, h, dw, dh, dpr in SPLASH:
    im = Image.new('RGB', (w, h), BG)
    k = w / 1170
    ic = base.resize((int(260*k), int(260*k)), Image.LANCZOS)
    m = mask.resize(ic.size, Image.LANCZOS)
    im.paste(ic, ((w-ic.width)//2, int(h*0.44)-ic.height//2), m)
    fn = f'splash/splash-{w}x{h}.png'
    im.save(os.path.join(OUT, fn), optimize=True)
    links.append(f'<link rel="apple-touch-startup-image" href="/{fn}" media="(device-width: {dw}px) and (device-height: {dh}px) and (-webkit-device-pixel-ratio: {dpr}) and (orientation: portrait)" />')
open(os.path.join(os.path.dirname(__file__), 'splash-links.html'), 'w').write('\n'.join(links) + '\n')
print('ok')
