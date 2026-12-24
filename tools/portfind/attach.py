"""Attach each non-round socket's traced outline to its entry in RIG_PORTS.

A D-sub is not a trapezoid. Its shell has a flange that steps out at the
top and bottom, its corners are rounded, and its rake is about a third
of what a hand-written clip-path guesses. The same goes for a TOSLINK's
shutter housing and an IEC inlet's chamfer. Those shapes are in the
photograph, and .tmp/portfind already traces them: this just carries the
trace into the table so the mark is the connector's real outline.

  python3 -I tools/portfind/attach.py adi8qs .tmp/qs-120.txt .tmp/qs-dark.txt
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

p = "web_static/app.js"
s = io.open(p, encoding="utf-8").read()
at = s.index("  %s: [" % KEY, s.index("const RIG_PORTS"))
depth, end = 0, at
i = s.index("[", at)
while i < len(s):
    if s[i] == "[":
        depth += 1
    elif s[i] == "]":
        depth -= 1
        if depth == 0:
            end = i
            break
    i += 1
body = s[at:end]

out = body
hits = 0
for m in re.finditer(r"\{[^{}]*\}", body):
    ent = m.group(0)
    if '"clip"' in ent or "clip:" in ent:
        continue
    fw = re.search(r"\bw:\s*([-\d.]+)", ent)
    if not fw:                      # round sockets keep border-radius
        continue
    fx = float(re.search(r"\bx:\s*([-\d.]+)", ent).group(1))
    fy = float(re.search(r"\by:\s*([-\d.]+)", ent).group(1))
    fh = re.search(r"\bh:\s*([-\d.]+)", ent)
    pw = float(fw.group(1))
    ph = float(fh.group(1)) if fh else None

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
        if ph is not None and ratio(r["h"], ph) > 1.3:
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
        print("  no trace for", ent[:46])
        continue

    # The outline is expressed in percentages of the detection's own
    # bounding box, so the box has to come from the same place. Keeping
    # a hand-set box and borrowing only the shape puts the trace in the
    # wrong frame, which draws the connector's silhouette slightly the
    # wrong size and slightly off its connector - subtler, and harder
    # to spot, than having no trace at all.
    fixed = ent
    for k, v in (("x", best["cx"]), ("y", best["cy"]),
                 ("w", best["w"]), ("h", best["h"])):
        if re.search(r"\b%s:\s*[-\d.]+" % k, fixed):
            fixed = re.sub(r"\b%s:\s*[-\d.]+" % k, "%s: %.4f" % (k, v), fixed, 1)
    out = out.replace(ent, fixed[:-2] + ', clip: "%s" }' % best["poly"], 1)
    hits += 1

# A shell that never separates from the panel still has a known shape.
#
# The 6432's COM socket is the same grey as the panel around it and
# comes out of no threshold as its own component, so it has no trace of
# its own - and a plain rectangle beside eight exactly traced D-subs
# looks like a mistake, because it is one. A 9-pin D-sub and a 25-pin
# D-sub are the same connector family: same rake, same rounded flange,
# different width. So an untraced D-sub borrows the outline of a traced
# one on the same panel. That is still a measured shape, just measured
# from its sibling, and it is marked as such below.
traced = re.findall(r'shape: "dsub"[^{}]*clip: "(polygon\([^"]*\))"', out)
if traced:
    def lend(m):
        e = m.group(0)
        if 'shape: "dsub"' not in e or "clip:" in e:
            return e
        return e[:-2] + ', clip: "%s" }' % traced[0]
    before = out
    out = re.sub(r"\{[^{}]*\}", lend, out)
    n = len(re.findall(r'clip:', out)) - len(re.findall(r'clip:', before))
    if n:
        print("  lent a sibling D-sub outline to %d socket(s)" % n)

s = s[:at] + out + s[end:]
io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("attached %d traced outlines to RIG_PORTS.%s" % (hits, KEY))
