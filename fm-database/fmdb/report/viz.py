"""Three hand-drawn visuals for the deeper body age report, approved by Shivani on 19 Nov 2026.

body_svg       : an outline of a person filled with tree rings, each organ tinted by how its section is doing.
reserves_svg   : vitamins and iron as jars filled to their level (low line, full line, overfull).
connections_svg: a map of which results connect, with this person's flagged results coloured.

Drawn like the ring figure: uneven ink lines, handwriting for notes, no gradients, no icons.
The drawing functions take plain values; `figures_for` at the bottom works those values out from a report,
so nothing in a drawing is set by hand.
Redrawn bigger on 17 Dec 2026 (her pick: the cards layout, the figure bigger on page 3); the data rules did not change.
"""
import math

INK, HOT, HOTTEXT, WARM, GOOD, MUTE, PAPER = "#2A292D", "#C94A77", "#A93860", "#8A5632", "#557A43", "#6F6A72", "#FFFDFA"
ZOK, ZOUT, SOK = "#CFE0C3", "#F3D0DB", "#7FA66B"
SERIF = '"Fraunces",Georgia,serif'
SANS = '"Instrument Sans",system-ui,sans-serif'
HAND = '"Caveat","Bradley Hand",cursive'
TONE_INK = {"deep": HOTTEXT, "att": HOTTEXT, "watch": WARM, "steady": GOOD}
TONE_FILL = {"deep": ZOUT, "att": ZOUT, "watch": "#EBD8C2", "steady": ZOK}
ASH = "#ECE5DD"     # the body's fill, a shade under the paper


def _j(k, amp=1.6):
    """small repeatable wobble"""
    return amp * math.sin(k * 12.9898) * math.cos(k * 4.1414)


def _jar_path(ox, k):
    w = lambda n, a=1.6: _j(k * 7 + n, a)
    p = (f"M{ox+55+w(1)} {16+w(2)} L{ox+55+w(3)} {36+w(4)} "
         f"C{ox+50+w(5)} {50} {ox+24+w(6)} {46+w(7)} {ox+22+w(8)} {66+w(9)} "
         f"L{ox+21+w(10)} {203+w(11)} "
         f"C{ox+22} {214+w(12)} {ox+28+w(13)} {221} {ox+40+w(14)} {221+w(15)} "
         f"L{ox+132+w(16)} {220+w(17)} "
         f"C{ox+143+w(18)} {220} {ox+149} {214+w(19)} {ox+149+w(20)} {203+w(21)} "
         f"L{ox+148+w(22)} {66+w(23)} "
         f"C{ox+146+w(24)} {46+w(25)} {ox+120+w(26)} {50} {ox+115+w(27)} {36+w(28)} "
         f"L{ox+115+w(29)} {16+w(30)}")
    return p


def reserves_svg(items):
    """items: (name, value_text, unit, value, lo, hi, note, tone) ; tone in ok|over|low"""
    out, W = [], 250
    low_y, full_y = 184, 84
    for n, (name, vtxt, unit, v, lo, hi, note, tone) in enumerate(items):
        ox = 30 + n * W
        frac = (v - lo) / (hi - lo)
        y = max(22, min(212, low_y - frac * (low_y - full_y)))
        cid = f"jb{n}"
        jar = _jar_path(ox, n + 1)
        out.append(f'<clipPath id="{cid}"><path d="{jar} Z"/></clipPath>')
        out.append(f'<path d="{jar} Z" fill="{PAPER}"/>')
        wave = " ".join(f"L{ox+20+i*13:.0f} {y+1.8*math.sin(i*1.9+n):.1f}" for i in range(11))
        out.append(f'<g clip-path="url(#{cid})"><path d="M{ox+10} 230 L{ox+10} {y:.1f} {wave} L{ox+160} 230 Z" fill="{ZOK}"/>')
        if y < full_y:
            out.append(f'<path d="M{ox+10} {full_y} L{ox+10} {y:.1f} {wave} L{ox+160} {full_y} Z" fill="{ZOUT}"/>')
        if y > low_y:
            out.append(f'<path d="M{ox+10} 230 L{ox+10} {y:.1f} {wave} L{ox+160} 230 Z" fill="#EBD8C2"/>')
        # bubbles + dashed range band inside the jar
        for b in range(5):
            bx, by = ox + 40 + (b * 23) % 90, max(y + 14, 205 - b * 17)
            if by < 214:
                out.append(f'<circle cx="{bx}" cy="{by:.0f}" r="{2 + b % 3}" fill="none" stroke="{SOK}" stroke-width="1.1" opacity=".8"/>')
        out.append(f'<path d="M{ox+22} {full_y} L{ox+148} {full_y} M{ox+22} {low_y} L{ox+148} {low_y}" stroke="{INK}" stroke-width="1" stroke-dasharray="3 5" opacity=".45"/>')
        out.append("</g>")
        surf = HOT if y < full_y else SOK
        out.append(f'<path d="M{ox+26} {y:.1f} ' + " ".join(f"L{ox+26+i*12:.0f} {y+1.8*math.sin(i*1.9+n):.1f}" for i in range(1, 11))
                   + f'" fill="none" stroke="{surf}" stroke-width="2.4" stroke-linecap="round" clip-path="url(#{cid})"/>')
        out.append(f'<path d="{jar}" fill="none" stroke="{INK}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>')
        # cork + shine
        out.append(f'<path d="M{ox+57} 16 C{ox+58} 2 {ox+112} 2 {ox+113} 16 Z" fill="#C8A27A" stroke="{INK}" stroke-width="2"/>')
        out.append(f'<path d="M{ox+34} 80 C{ox+30} 120 {ox+31} 160 {ox+33} 196" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".8"/>')
        for yy, lab, word in ((full_y, hi, "full"), (low_y, lo, "low")):
            out.append(f'<path d="M{ox+152} {yy} L{ox+170} {yy}" stroke="{INK}" stroke-width="1.4" stroke-linecap="round"/>')
            out.append(f'<text x="{ox+175}" y="{yy+5}" font-family={SANS!r} font-size="13" fill="{MUTE}">{lab:g}</text>')
            out.append(f'<text x="{ox+175}" y="{yy+22}" font-family={HAND!r} font-size="17" fill="{MUTE}">{word}</text>')
        tone_ink = {"ok": GOOD, "over": HOTTEXT, "low": WARM}[tone]
        out.append(f'<text x="{ox+85}" y="254" text-anchor="middle" font-family={SERIF!r} font-size="22" font-weight="560" fill="{INK}">{name}</text>')
        out.append(f'<text x="{ox+85}" y="277" text-anchor="middle" font-family={SANS!r} font-size="17" font-weight="650" fill="{INK}">{vtxt} '
                   f'<tspan font-weight="400" fill="{MUTE}" font-size="13">{unit}</tspan></text>')
        out.append(f'<text x="{ox+85}" y="302" text-anchor="middle" font-family={HAND!r} font-size="24" font-weight="600" fill="{tone_ink}">{note}</text>')
    return (f'<svg viewBox="0 0 {30 + len(items) * W} 312" role="img" aria-label="Jars showing how full each reserve is: '
            + "; ".join(f"{i[0]} {i[6]}" for i in items) + '">' + "".join(out) + "</svg>")



def _blob(cx, cy, rx, ry, k):
    pts = []
    for i in range(36):
        t = 2 * math.pi * i / 36
        r = 1 + 0.035 * math.sin(3 * t + k) + 0.025 * math.sin(5 * t + 2 * k)
        pts.append(f"{cx + rx * r * math.cos(t):.1f} {cy + ry * r * math.sin(t):.1f}")
    return "M" + "L".join(pts) + "Z"


def connections_svg(nodes, links, aside=None):
    """nodes: {key: (label, status, tone, cx, cy)} ; links: (a, b, note_lines, (tx, ty), anchor). Fixed places, filled nodes."""
    out = []
    for n, (a, b, lines, (tx, ty), anchor) in enumerate(links):
        ax, ay = nodes[a][3], nodes[a][4]; bx, by = nodes[b][3], nodes[b][4]
        mx, my = (ax + bx) / 2 + _j(n + 3, 9), (ay + by) / 2 + _j(n + 9, 9)
        out.append(f'<path d="M{ax} {ay} Q{mx:.0f} {my:.0f} {bx} {by}" fill="none" stroke="{HOT}" stroke-width="2.4" stroke-linecap="round" opacity=".55"/>')
        for i, ln in enumerate(lines):
            out.append(f'<text x="{tx}" y="{ty + i * 19}" text-anchor="{anchor}" font-family={HAND!r} font-size="19.5" fill="{INK}">{ln}</text>')
    for k, (key, (label, status, tone, cx, cy)) in enumerate(nodes.items()):
        ink = TONE_INK[tone]
        f = TONE_FILL[tone]
        out.append(f'<path d="{_blob(cx, cy, 84, 37, k * 1.7)}" fill="{f}" stroke="{ink}" stroke-width="2.4" stroke-linejoin="round"/>')
        out.append(f'<text x="{cx}" y="{cy - 2}" text-anchor="middle" font-family={SERIF!r} font-size="20" font-weight="560" fill="{INK}">{label}</text>')
        out.append(f'<text x="{cx}" y="{cy + 19}" text-anchor="middle" font-family={HAND!r} font-size="19" font-weight="600" fill="{ink}">{status}</text>')
    if aside:
        out.append(f'<text x="{aside[1]}" y="{aside[2]}" font-family={HAND!r} font-size="18.5" fill="{GOOD}">{aside[0]}</text>')
    return ('<svg viewBox="0 0 760 392" role="img" aria-label="A map of which of your results connect to each other.">' + "".join(out) + "</svg>")


# ── body figure ──────────────────────────────────────────────────────────────
def _smooth(pts, closed=True):
    """Catmull-Rom through the points, written as cubic curves."""
    n = len(pts)
    get = (lambda i: pts[i % n]) if closed else (lambda i: pts[max(0, min(n - 1, i))])
    d = f"M{pts[0][0]:.1f} {pts[0][1]:.1f}"
    for i in range(n if closed else n - 1):
        p0, p1, p2, p3 = get(i - 1), get(i), get(i + 1), get(i + 2)
        c1 = (p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6)
        d += f"C{c1[0]:.1f} {c1[1]:.1f} {c2[0]:.1f} {c2[1]:.1f} {p2[0]:.1f} {p2[1]:.1f}"
    return d + ("Z" if closed else "")


_HALF = [(9, 64), (10, 80), (30, 90), (53, 99), (61, 120), (63, 172), (66, 226), (70, 247), (64, 259), (56, 250),
         (54, 228), (49, 176), (45, 128), (41, 162), (37, 198), (43, 234), (47, 292), (41, 350), (41, 398),
         (31, 452), (39, 469), (21, 473), (12, 453), (14, 398), (11, 350), (5, 266), (0, 250)]


def _wrap(t, n):
    """label lines of at most n characters"""
    out, cur = [], ""
    for w in t.split():
        if cur and len(cur) + 1 + len(w) > n:
            out.append(cur); cur = w
        else:
            cur = (cur + " " + w).strip()
    return out + [cur]


def _label(x, y, anchor, name, status, tone, lab, n):
    lines = _wrap(name, n)
    o = "".join(f'<text x="{x}" y="{y + i * (lab + 1)}" text-anchor="{anchor}" font-family={SERIF!r} font-size="{lab}" font-weight="560" fill="{INK}">{ln}</text>'
                for i, ln in enumerate(lines))
    y2 = y + (len(lines) - 1) * (lab + 1) + lab + 2
    return o + f'<text x="{x}" y="{y2}" text-anchor="{anchor}" font-family={HAND!r} font-size="{lab + 2}" font-weight="600" fill="{TONE_INK[tone]}">{status}</text>', y2


def _rings_in(cx, cy, n, step, k=0, color=INK, op=0.16):
    out = []
    for i in range(1, n + 1):
        r = i * step
        pts = []
        for j in range(60):
            t = 2 * math.pi * j / 60
            rr = r * (1 + 0.05 * math.sin(t * 2 + i * .7 + k) + 0.03 * math.sin(3 * t + i))
            pts.append((cx + rr * math.cos(t) * 0.82, cy + rr * math.sin(t) * 1.12))
        out.append(f'<path d="{_smooth(pts)}" fill="none" stroke="{color}" stroke-width=".9" opacity="{op}"/>')
    return "".join(out)


def _organs(X, Y, s, parts):
    """organ shapes around body centre; s = scale. Returns svg list."""
    out = []

    def organ(key, d, extra=""):
        if key not in parts:
            return
        tone = parts[key][2]
        out.append(f'<path d="{d}" fill="{TONE_FILL[tone]}" stroke="{TONE_INK[tone]}" stroke-width="2.2" stroke-linejoin="round" {extra}/>')

    # thyroid: a butterfly at the neck
    tx, ty = X(0), Y(82 * s)
    organ("thyroid", f"M{tx} {ty+2} C{tx-4} {ty-10} {tx-20} {ty-12} {tx-22} {ty} C{tx-23} {ty+12} {tx-8} {ty+14} {tx} {ty+5} "
                     f"C{tx+8} {ty+14} {tx+23} {ty+12} {tx+22} {ty} C{tx+20} {ty-12} {tx+4} {ty-10} {tx} {ty+2}Z")
    # heart: the person's left (viewer's right)
    hx, hy = X(14 * s), Y(128 * s)
    organ("heart", f"M{hx} {hy-8} C{hx-10} {hy-26} {hx-34} {hy-14} {hx-26} {hy+6} C{hx-20} {hy+20} {hx-6} {hy+30} {hx+4} {hy+40} "
                   f"C{hx+12} {hy+28} {hx+28} {hy+18} {hx+30} {hy+2} C{hx+32} {hy-18} {hx+10} {hy-26} {hx} {hy-8}Z")
    # liver: large, the person's right (viewer's left)
    lx, ly = X(-50 * s), Y(170 * s)
    organ("liver", f"M{lx-8} {ly-14} C{lx+10} {ly-30} {lx+58} {ly-26} {lx+80} {ly-10} C{lx+70} {ly+4} {lx+40} {ly+22} {lx+10} {ly+28} "
                   f"C{lx-4} {ly+30} {lx-14} {ly+18} {lx-14} {ly+6} C{lx-14} {ly-2} {lx-12} {ly-10} {lx-8} {ly-14}Z")
    # pancreas (sugar): a leaf lying across
    px, py = X(16 * s), Y(188 * s)
    organ("sugar", f"M{px-30} {py+6} C{px-18} {py-10} {px+20} {py-14} {px+44} {py-8} C{px+50} {py-6} {px+50} {py+2} {px+44} {py+4} "
                   f"C{px+20} {py+8} {px-10} {py+18} {px-26} {py+14} C{px-32} {py+12} {px-33} {py+9} {px-30} {py+6}Z")
    # kidneys: two beans
    if "kidneys" in parts:
        d = ""
        for side in (-1, 1):
            kx, ky = X(side * 26 * s), Y(214 * s)
            d += (f"M{kx} {ky-20} C{kx+side*16} {ky-22} {kx+side*18} {ky+18} {kx+side*2} {ky+20} C{kx-side*10} {ky+21} {kx-side*12} {ky+10} "
                  f"{kx-side*6} {ky+2} C{kx-side*10} {ky-6} {kx-side*12} {ky-18} {kx} {ky-20}Z")
        organ("kidneys", d)
    # blood: a drop in the open hand (the person's right) and a vessel down each arm
    if "blood" in parts:
        tone = parts["blood"][2]
        for side in (-1, 1):
            out.append(f'<path d="M{X(side*30*s)} {Y(108*s)} C{X(side*50*s)} {Y(140*s)} {X(side*52*s)} {Y(190*s)} {X(side*58*s)} {Y(240*s)}" '
                       f'fill="none" stroke="{TONE_INK[tone]}" stroke-width="1.6" stroke-dasharray="1 5" stroke-linecap="round" opacity=".9"/>')
        bx, by = X(-60 * s), Y(262 * s)
        organ("blood", f"M{bx} {by-22} C{bx-12} {by-4} {bx-15} {by+6} {bx-13} {by+12} C{bx-10} {by+22} {bx+10} {by+22} {bx+13} {by+12} "
                       f"C{bx+15} {by+6} {bx+12} {by-4} {bx} {by-22}Z")
    return out


_ANCH = {"thyroid": (0, 82), "heart": (20, 132), "liver": (-40, 168), "sugar": (40, 186), "kidneys": (30, 214), "blood": (-60, 262)}


def body_svg(parts, extras=()):
    """parts: {key: (label, status, tone)} for thyroid, heart, liver, sugar, kidneys, blood ; extras: (label, status, tone).

    The body is filled with tree rings (the ring on page 1, drawn through the figure); each organ is tinted by its
    section's status. Her pick of 17 Dec 2026: the cards layout, with this figure filling page 3 on its own ("use the whole page")."""
    w, h, s, cx, top, side_x, lab, n = 760, 1010, 2.08, 380, 4, (222, 538), 25, 16
    P = lambda x, y, k=0: (cx + x * s + _j(k, 1.1), top + y * s + _j(k + 5, 1.1))
    right = [P(x, y, i) for i, (x, y) in enumerate(_HALF)]
    left = [P(-x, y, i + 60) for i, (x, y) in enumerate(_HALF[:-1])][::-1]
    body = _smooth(right + left)
    head = _blob(cx, top + 37 * s, 24 * s, 29 * s, 2.3)
    cid = "bodyclip"
    out = [f'<defs><clipPath id="{cid}"><path d="{body}{head}"/></clipPath></defs>']
    out.append(f'<path d="{body}" fill="{ASH}" stroke="none"/><path d="{head}" fill="{ASH}"/>')
    out.append(f'<g clip-path="url(#{cid})">{_rings_in(cx + 10, top + 175 * s, 40, 16, color=INK, op=.13)}</g>')
    out.append(f'<path d="{body}" fill="none" stroke="{INK}" stroke-width="2.4" stroke-linejoin="round"/>'
               f'<path d="{head}" fill="none" stroke="{INK}" stroke-width="2.4"/>')
    X, Y = (lambda x: cx + x), (lambda y: top + y)
    out += _organs(X, Y, s, parts)
    lx_l, lx_r = side_x
    spots = [(k, side, round(y * s)) for k, side, y in (("thyroid", "r", 58), ("heart", "r", 131), ("sugar", "r", 204),
                                                           ("kidneys", "r", 277), ("liver", "l", 148), ("blood", "l", 261))]
    for q, (key, side, ly) in enumerate(spots):
        if key not in parts:
            continue
        label, status, tone = parts[key]
        ax, ay = _ANCH[key]
        ax, ay = X(ax * s), Y(ay * s)
        lx = lx_r if side == "r" else lx_l
        ex = lx - 10 if side == "r" else lx + 10
        mx, my = (ax + ex) / 2, (ay + ly - 7) / 2 + _j(q + 20, 8)
        out.append(f'<path d="M{ax:.0f} {ay:.0f} Q{mx:.0f} {my:.0f} {ex} {ly - 7}" fill="none" stroke="{INK}" stroke-width="1.3" stroke-linecap="round" opacity=".75"/>'
                   f'<circle cx="{ax:.0f}" cy="{ay:.0f}" r="2.6" fill="{INK}"/>')
        anchor = "start" if side == "r" else "end"
        out.append(_label(lx, ly, anchor, label, status, tone, lab, n)[0])
    if extras:
        y = h - 40 - 3 * lab * len(extras)
        out.append(f'<text x="{lx_r}" y="{y}" font-family={HAND!r} font-size="{lab - 2}" fill="{MUTE}">also read in your blood</text>')
        y += lab + 10
        for (label, status, tone) in extras:
            t, y2 = _label(lx_r, y, "start", label, status, tone, lab, n)
            out.append(t); y = y2 + lab + 12
    return (f'<svg viewBox="0 0 {w} {h}" role="img" aria-label="An outline of a body with each organ marked by how it is doing: '
            + "; ".join(f"{v[0]} {v[1]}" for v in parts.values()) + '">' + "".join(out) + "</svg>")



# ── from a report's data to the three drawings ───────────────────────────────
TONE = {"needs a deeper look": "deep", "needs attention": "att", "watch": "watch", "steady": "steady"}
BODY_PARTS = ["thyroid", "heart", "sugar", "kidneys", "liver", "blood"]      # sections with a place on the figure
BODY_EXTRAS = ["nutrients", "metals"]                                        # read in the blood, no organ to mark
STEADY_SHORT = {"heart": "heart", "sugar": "sugar", "liver": "liver", "thyroid": "thyroid", "kidneys": "kidneys",
                "blood": "blood count", "nutrients": "vitamins and iron", "metals": "metals"}
# every result that can appear on the map has one fixed place, so the same finding is always drawn in the same spot
MAP_NODES = [("thyroid", "Thyroid signal", "tsh", 130, 80), ("b12", "Vitamin B12", "b12", 630, 80),
             ("hcy", "Homocysteine", "hcy", 420, 186), ("art", "Arteries", "lipids", 205, 318),
             ("sugar", "Sugar average", "hba1c", 610, 330)]
MAP_ORDER = ["thyroid_arteries", "hcy_b12", "hcy_arteries", "sugar_fats"]    # the order links are drawn in


def jar_note(v, lo, hi):
    """(handwritten note, tone) for one reserve, from where the value sits between its low and full lines."""
    if v < lo:
        return "below the low line", "low"
    if v > hi:
        return "overfull", "over"
    return ("in range, lower third", "ok") if (v - lo) / (hi - lo) < 1 / 3 else ("comfortable", "ok")


def jars_for(rows, num):
    items = []
    for key, name in (("vitd", "Vitamin D"), ("b12", "Vitamin B12"), ("tsat", "Iron carriers")):
        r = rows.get(key)
        if r is None or r.lo is None or r.hi is None:
            continue                                     # not measured, or no range to draw against: no jar
        note, tone = jar_note(r.value, r.lo, r.hi)
        vtxt, unit = (num(r.value) + "%", "full") if key == "tsat" else (f"{r.value:,.0f}" if r.value >= 1000 else num(r.value), r.unit)
        items.append((name, vtxt, unit, r.value, r.lo, r.hi, note, tone))
    return items


def _node_status(key, row_or_level, nature):
    """(words, tone) for one map node from its result level."""
    level = row_or_level
    if key == "b12":
        return "overfull", "watch"
    if level in ("B", "C", "D"):
        return ("needs attention", "att") if nature == "work" else ("needs a deeper look", "deep")
    return "watch", "watch"


def map_for(sections, connections, rows, groups):
    """(nodes, links, aside) for connections_svg, or None when nothing in this report connects."""
    by_id = {c.id: c for c in connections}
    links_in = [by_id[i] for i in MAP_ORDER if i in by_id]       # connections told in words only are not drawn
    if not links_in:
        return None
    used = {k for c in links_in for k in (c.a, c.b)}
    glevel = {g.key: g for g in groups}
    nodes = {}
    for key, label, src, cx, cy in MAP_NODES:
        if key not in used:
            continue
        g = glevel.get(src) or glevel.get(rows[src].group if src in rows else "")
        status, tone = _node_status(key, g.level if g else "A", g.nature if g else "deep")
        nodes[key] = (label, status, tone, cx, cy)
    links = [(c.a, c.b, list(c.note), c.notepos, "start") for c in links_in if c.a in nodes and c.b in nodes]
    steady = [STEADY_SHORT[s.id] for s in sections if s.status == "steady" and s.id in STEADY_SHORT]
    aside = ("steady, and not on this map: " + ", ".join(steady), 20, 20) if steady else None
    return nodes, links, aside


def figures_for(sections, connections, rows, groups, num):
    """{section id: (small heading, svg)} for the deeper report."""
    by = {s.id: s for s in sections}
    figs = {}
    parts = {k: (by[k].name, by[k].status, TONE[by[k].status]) for k in BODY_PARTS if k in by}
    extras = [(by[k].name, by[k].status, TONE[by[k].status]) for k in BODY_EXTRAS if k in by]
    figs["glance"] = ("", body_svg(parts, extras=extras))
    jars = jars_for(rows, num)
    if jars and "nutrients" in by:
        figs["nutrients"] = ("Your reserves at a glance", reserves_svg(jars))
    m = map_for(sections, connections, rows, groups)
    if m:
        figs["onebody"] = ("", connections_svg(m[0], m[1], aside=m[2]))
    return figs


def overlaps(nodes, links):
    """Pairs of map labels whose boxes collide: the build fails rather than print a muddled map."""
    boxes = [(k, cx - 82, cy - 36, cx + 82, cy + 36) for k, (_l, _s, _t, cx, cy) in nodes.items()]
    for a, b, lines, (tx, ty), _anchor in links:
        w = max(len(x) for x in lines) * 5.8          # the handwriting face is narrow
        boxes.append((f"{a}-{b}", tx, ty - 13, tx + w, ty + 19 * (len(lines) - 1) + 5))
    bad = []
    for i, (n1, x0, y0, x1, y1) in enumerate(boxes):
        for n2, a0, b0, a1, b1 in boxes[i + 1:]:
            if x0 < a1 and a0 < x1 and y0 < b1 and b0 < y1:
                bad.append((n1, n2))
    return bad
