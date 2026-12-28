"""Attach each non-round socket's traced outline to its place on the unit's map.

The map is web_static/img/<unit>-back.svg. Put a <rect> with an id roughly over the
socket first; this turns it into a <polygon> in the socket's real outline.

A D-sub is not a trapezoid. Its shell has a flange that steps out at the
top and bottom, its corners are rounded, and its rake is about a third
of what a hand-written clip-path guesses. The same goes for a TOSLINK's
shutter housing and an IEC inlet's chamfer. Those shapes are in the
photograph, and tools/portfind already traces them: this just carries the
trace into the table so the mark is the connector's real outline.

  python3 -I tools/portfind/attach.py adi8qs-back .tmp/qs-120.txt .tmp/qs-dark.txt
"""
import io
import re
import sys

KEY = sys.argv[1]
DETS = sys.argv[2:]

rows = []
for path in DETS:
    for line in io.open(path, encoding="utf-8"):
        m = re.match(r"\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+fill\s+"
                     r"([\d.]+)\s+(\w+)\s+(polygon\(.*\))\s*$", line)
        if m:
            rows.append(dict(cx=float(m.group(1)), cy=float(m.group(2)),
                             w=float(m.group(3)), h=float(m.group(4)),
                             poly=m.group(7)))

P = "web_static/img/%s.svg" % KEY
svg = io.open(P, encoding="utf-8").read()
W, H = (float(v) for v in re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', svg).groups())
start = svg.index('<g id="sockets"')
end = svg.index("</g>", start)
sockets = svg[start:end]

hits = 0
for old in re.findall(r"<rect\b[^>]*>", sockets):
    at = dict(re.findall(r'([\w-]+)="([^"]*)"', old))
    pw, ph = float(at["width"]) / W, float(at["height"]) / H
    fx, fy = float(at["x"]) / W + pw / 2, float(at["y"]) / H + ph / 2

    def ratio(a, b):
        return max(a, b) / max(min(a, b), 1e-6)

    def usable(r):
        """A trace has to be near the socket, the size of it, and span
        its own box.

        Nearest alone is not enough, and taking only the nearest and
        then rejecting it loses the good candidate sitting just behind
        it. Several passes at different thresholds are run over one
        photograph, so a socket usually has one clean trace and a
        handful of fragments around it - the shadow under an IEC
        inlet, one wall of a D-sub shell - and some fragment is often
        the closer of the two. Size rejects a bar matched to an inlet;
        span rejects an L-shaped partial outline whose box is right
        but whose shape would clip the socket away to nothing.
        """
        if ratio(r["w"], pw) > 1.3:
            return False
        if ratio(r["h"], ph) > 1.3:
            return False
        pts = re.findall(r"([\d.]+)% ([\d.]+)%", r["poly"])
        half = len(pts) // 2
        spans = [float(hi[0]) - float(lo[0])
                 for lo, hi in zip(pts[:half], reversed(pts[half:]))]
        return bool(spans) and sum(spans) / len(spans) >= 60.0

    scored = sorted(
        (((r["cx"] - fx) / max(pw, 0.01)) ** 2 + ((r["cy"] - fy) / 0.30) ** 2, i, r)
        for i, r in enumerate(rows))
    best = next((r for d, _, r in scored if d <= 1.0 and usable(r)), None)
    if best is None:
        print("  no trace for", at["id"])
        continue

    # The outline is in percentages of the detection's own box, so the box has
    # to come from the same place.
    x0, y0 = best["cx"] - best["w"] / 2, best["cy"] - best["h"] / 2
    points = " ".join("%.2f,%.2f" % ((x0 + float(px) / 100 * best["w"]) * W, (y0 + float(py) / 100 * best["h"]) * H)
                      for px, py in re.findall(r"([\d.]+)% ([\d.]+)%", best["poly"]))
    whole = re.search(re.escape(old) + r"(.*?)</rect>", sockets, re.S)
    sockets = sockets.replace(whole.group(0), '<polygon id="%s" points="%s">%s</polygon>' % (at["id"], points, whole.group(1)))
    hits += 1

io.open(P, "w", encoding="utf-8", newline="\n").write(svg[:start] + sockets + svg[end:])
print("attached %d traced outlines to %s" % (hits, KEY))
