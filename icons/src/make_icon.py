"""按 macOS 图标规范生成 SVG：超椭圆外形、四周留白、顶光渐变、投影。"""
import math
SERIF = "ui-serif, 'New York', Georgia, serif"

def squircle(cx, cy, r, n=5.0, steps=180):
    pts = []
    for i in range(steps):
        t = 2 * math.pi * i / steps
        c, s = math.cos(t), math.sin(t)
        x = cx + r * math.copysign(abs(c) ** (2 / n), c)
        y = cy + r * math.copysign(abs(s) ** (2 / n), s)
        pts.append(f"{x:.2f},{y:.2f}")
    return "M" + " L".join(pts) + " Z"

def icon(variant, small=False):
    # 大图按 macOS 网格：主体约占画布 80%，下方留投影空间；小图（16/32px）几乎铺满，去掉投影
    r = 61 if small else 50
    cy = 64 if small else 62
    shape = squircle(64, cy, r)
    shadow = '' if small else f'''
  <path d="{shape}" fill="#000" opacity=".28" filter="url(#drop)" transform="translate(0 2.5)"/>'''
    if variant == "paper":
        bg = '''<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#EDE7DC"/></linearGradient>'''
        glyph_fill, glyph_shadow = "url(#ink)", ".18"
        extra_defs = '''<linearGradient id="ink" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2B2724"/><stop offset="1" stop-color="#11100F"/></linearGradient>'''
        edge = '<path d="{s}" fill="none" stroke="#000" stroke-opacity=".10" stroke-width=".8"/>'.format(s=shape)
        mark_op = ".92"
    else:  # ink
        bg = '''<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2F8577"/><stop offset=".55" stop-color="#1A5A51"/><stop offset="1" stop-color="#0E3A34"/></linearGradient>'''
        glyph_fill, glyph_shadow = "url(#cream)", ".45"
        extra_defs = '''<linearGradient id="cream" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#EFE6D3"/></linearGradient>'''
        edge = '<path d="{s}" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width=".9" clip-path="url(#top)"/>'.format(s=shape)
        mark_op = "1"
    k = r / 50  # 内容随外形缩放
    def S(v, base): return base + (v - base) * k
    # 荧光笔：斜切笔头形状，略微倾斜，琥珀渐变
    mx0, mx1, my, mh = S(35, 64), S(95, 64), S(cy + 6, cy), 18 * k
    mark = f'''<g transform="rotate(-6 64 {my + mh/2:.1f})" opacity="{mark_op}">
    <path d="M{mx0:.1f},{my + 2*k:.1f} L{mx1 - 3*k:.1f},{my:.1f} Q{mx1:.1f},{my + mh/2:.1f} {mx1 - 1*k:.1f},{my + mh:.1f} L{mx0 + 2*k:.1f},{my + mh + 1*k:.1f} Q{mx0 - 2*k:.1f},{my + mh/2 + 1*k:.1f} {mx0:.1f},{my + 2*k:.1f} Z" fill="url(#amber)"/>
  </g>'''
    font = 78 * k
    glyph = f'''<text x="64" y="{cy + 25*k:.1f}" text-anchor="middle" font-family="{SERIF}" font-size="{font:.1f}" font-weight="600" fill="#000" opacity="{glyph_shadow}" filter="url(#soft)" transform="translate(0 {1.6*k:.1f})">G</text>
  <text x="64" y="{cy + 25*k:.1f}" text-anchor="middle" font-family="{SERIF}" font-size="{font:.1f}" font-weight="600" fill="{glyph_fill}">G</text>'''
    gloss = f'<path d="{shape}" fill="url(#sheen)"/>'
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <defs>
    {bg}
    {extra_defs}
    <linearGradient id="amber" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFD978"/><stop offset="1" stop-color="#F5A524"/></linearGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity=".16"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <filter id="drop" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.4"/></filter>
    <filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.2"/></filter>
    <clipPath id="top"><rect x="0" y="0" width="128" height="{cy:.0f}"/></clipPath>
  </defs>{shadow}
  <path d="{shape}" fill="url(#bg)"/>
  {gloss}
  {mark}
  {glyph}
  {edge}
</svg>
'''

for v in ("paper", "ink"):
    open(f"apple-{v}.svg", "w").write(icon(v))
    open(f"apple-{v}-small.svg", "w").write(icon(v, small=True))
print("ok")
