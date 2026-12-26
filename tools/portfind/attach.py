"""Attach each non-round socket's traced outline to its entry in panels.json.

A D-sub is not a trapezoid. Its shell has a flange that steps out at the
top and bottom, its corners are rounded, and its rake is about a third
of what a hand-written clip-path guesses. The same goes for a TOSLINK's
shutter housing and an IEC inlet's chamfer. Those shapes are in the
photograph, and .tmp/portfind already traces them: this just carries the
trace into the table so the mark is the connector's real outline.

  python3 -I tools/portfind/attach.py adi8qs .tmp/qs-120.txt .tmp/qs-dark.txt
"""
import io
import json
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

P = "web_static/img/panels.json"
f = json.load(io.open(P, encoding="utf-8"))
ports = f["devices"][KEY]["ports"]

hits = 0
for ent in ports:
    if "clip" in ent or "w" not in ent:     # round sockets need no outline
        continue
    fx, fy, pw, ph = ent["x"], ent["y"], ent["w"], ent.get("h")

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
        print("  no trace for", ent["id"])
        continue

    # The outline is expressed in percentages of the detection's own
    # bounding box, so the box has to come from the same place. Keeping
    # a hand-set box and borrowing only the shape puts the trace in the
    # wrong frame, which draws the connector's silhouette slightly the
    # wrong size and slightly off its connector - subtler, and harder
    # to spot, than having no trace at all.
    ent.update(x=round(best["cx"], 4), y=round(best["cy"], 4),
               w=round(best["w"], 4), h=round(best["h"], 4), clip=best["poly"])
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
traced = [p["clip"] for p in ports if p.get("shape") == "dsub" and "clip" in p]
for ent in ports:
    if traced and ent.get("shape") == "dsub" and "clip" not in ent:
        ent["clip"] = traced[0]
        print("  lent a sibling D-sub outline to", ent["id"])


def rows_of(items):
    body = ",\n".join("     " + json.dumps(v, separators=(",", ":"), ensure_ascii=False) for v in items)
    return "[\n" + body + "\n   ]"


# One entry a line, so a change to one socket is a change to one line.
out = []
for slug, d in f["devices"].items():
    parts = ['   "ports": ' + rows_of(d["ports"])]
    if "lamps" in d:
        l = d["lamps"]
        parts.append('   "lamps": {"size": %s, "off": %s, "at": %s}' % (
            l["size"], json.dumps(l["off"], separators=(",", ":")), rows_of(l["at"])))
    if "screens" in d:
        parts.append('   "screens": ' + rows_of(d["screens"]))
    out.append("  %s: {\n%s\n  }" % (json.dumps(slug), ",\n".join(parts)))
clips = ",\n".join("  %s: %s" % (json.dumps(k), json.dumps(v)) for k, v in f["clips"].items())
io.open(P, "w", encoding="utf-8", newline="\n").write(
    '{\n "clips": {\n%s\n },\n "devices": {\n%s\n }\n}\n' % (clips, ",\n".join(out)))
print("attached %d traced outlines to %s" % (hits, KEY))
