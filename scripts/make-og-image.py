#!/usr/bin/env python3
"""Draws the social preview images (needs Pillow and the DejaVu fonts). Output is committed, so CI never runs this."""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'site', 'assets')
INK, PAPER, TEAL, RED, AMBER = '#11202c', '#f2f5f7', '#0a6b86', '#b3261e', '#8a5300'
BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
REG = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'


def card(w, h, lines=6, ribbon=False, stamp=None):
    """An index card: ruled lines, a red margin rule, optional bookmark ribbon and rubber stamp."""
    c = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(c)
    d.rounded_rectangle((0, 0, w - 1, h - 1), 18, fill='#ffffff', outline='#c9d3da', width=2)
    for i in range(lines):
        y = 70 + i * ((h - 100) // lines)
        d.line((26, y, w - 26, y), fill='#d6e4ec', width=2)
    d.line((70, 14, 70, h - 14), fill='#e3a39e', width=2)
    for i, ww in enumerate([0.62, 0.5, 0.7]):
        y = 70 + i * ((h - 100) // lines) - 16
        d.rounded_rectangle((90, y, 90 + int((w - 130) * ww), y + 9), 4, fill='#9fb3c0')
    if ribbon:
        d.polygon([(w - 70, 0), (w - 30, 0), (w - 30, 64), (w - 50, 46), (w - 70, 64)], fill=TEAL)
    if stamp:
        text, color = stamp
        f = ImageFont.truetype(BOLD, 40)
        tw = d.textlength(text, font=f)
        layer = Image.new('RGBA', (int(tw) + 40, 70), (0, 0, 0, 0))
        ld = ImageDraw.Draw(layer)
        ld.rounded_rectangle((0, 0, layer.width - 1, 69), 10, outline=color, width=5)
        ld.text((20, 8), text, font=f, fill=color)
        layer = layer.rotate(9, expand=True, resample=Image.BICUBIC)
        c.alpha_composite(layer, (w - layer.width - 24, 24 if not ribbon else 80))
    return c


def make(size, path):
    W, H = size
    im = Image.new('RGBA', size, PAPER)
    d = ImageDraw.Draw(im)
    # three overlapping, slightly rotated cards on the right; stamps sit at the top so overlaps never hide them
    sx = W / 1200
    stack = [(-6, 350, 215, True, None), (3, 360, 225, False, ('MOVED', AMBER)), (-2, 370, 235, False, ('MISSING', RED))]
    x0 = int(W * 0.605)
    for i, (rot, w, h, ribbon, stamp) in enumerate(stack):
        c = card(w, h, ribbon=ribbon, stamp=stamp).rotate(rot, expand=True, resample=Image.BICUBIC)
        pad = 40  # room for the blur, so the shadow has no hard edge
        shadow = Image.new('RGBA', (c.width + 2 * pad, c.height + 2 * pad), (0, 0, 0, 0))
        shadow.paste((17, 32, 44, 70), (pad, pad), mask=c.split()[3])
        shadow = shadow.filter(ImageFilter.GaussianBlur(11))
        pos = (x0 + int(i * 30 * sx), int(H * 0.11) + i * 150)
        im.alpha_composite(shadow, (pos[0] - pad + 5, pos[1] - pad + 12))
        im.alpha_composite(c, pos)
    # logo mark
    d.rounded_rectangle((70, 70, 70 + 84, 70 + 84), 19, fill=TEAL)
    d.polygon([(70 + 29, 70 + 17), (70 + 55, 70 + 17), (70 + 55, 70 + 64), (70 + 42, 70 + 49), (70 + 29, 70 + 64)], fill='#ffffff')
    d.text((176, 88), 'Bookmark Manager', font=ImageFont.truetype(BOLD, 40), fill=INK)
    headline = ['One local library', 'for the bookmarks', 'in every browser.']
    f = ImageFont.truetype(BOLD, 62)
    y = int(H * 0.32)
    for line in headline:
        d.text((70, y), line, font=f, fill=INK)
        y += 78
    for i, line in enumerate(['Free and open source, for Windows.', 'No account. Nothing leaves your PC.']):
        d.text((70, H - 120 + i * 38), line, font=ImageFont.truetype(REG, 28), fill='#3c5565')
    im.convert('RGB').save(path, optimize=True)


make((1200, 630), os.path.join(OUT, 'og-image.png'))
make((1280, 640), os.path.join(OUT, 'social-preview.png'))
print('Wrote og-image.png and social-preview.png')
