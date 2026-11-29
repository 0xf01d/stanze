#!/usr/bin/env python3
"""Draw the module import graph of client/src as an SVG.

Pure stdlib: a small force-directed layout, then straight edges. Nodes in a
cycle (an SCC of size > 1) are coloured; the rest are leaves and drawn muted.
No dependency on graphviz or networkx, because this pod has neither.
"""

import json
import math
import random
import re
import sys

W, H = 2400, 1700
PAD = 90


def load(src, files):
    nodes = sorted(f[:-3] for f in files)
    pkg = set(nodes)
    edges = set()
    for f in files:
        s = open(src + "/" + f).read()
        a = f[:-3]
        for m in re.finditer(r"from\s+['\"]\./([\w.-]+?)\.js['\"]", s):
            t = m.group(1)
            if t in pkg and t != a:
                edges.add((a, t))
    return nodes, sorted(edges)


def scc(nodes, edges):
    g = {n: set() for n in nodes}
    for a, b in edges:
        g[a].add(b)
    index, low, on, st, out = {}, {}, {}, [], []
    counter = [0]
    sys.setrecursionlimit(20000)

    def sc(v):
        index[v] = low[v] = counter[0]
        counter[0] += 1
        st.append(v)
        on[v] = True
        for w in g[v]:
            if w not in index:
                sc(w)
                low[v] = min(low[v], low[w])
            elif on.get(w):
                low[v] = min(low[v], index[w])
        if low[v] == index[v]:
            comp = []
            while True:
                w = st.pop()
                on[w] = False
                comp.append(w)
                if w == v:
                    break
            if len(comp) > 1:
                out.append(sorted(comp))
    for v in nodes:
        if v not in index:
            sc(v)
    return out


def layout(nodes, edges, iters=1400):
    random.seed(7)
    pos = {}
    for i, n in enumerate(nodes):
        a = 2 * math.pi * i / len(nodes)
        r = 380 + 140 * ((i * 37) % 5) / 5
        pos[n] = [W / 2 + r * math.cos(a), H / 2 + r * math.sin(a)]
    adj = {n: [] for n in nodes}
    for a, b in edges:
        adj[a].append(b)
        adj[b].append(a)
    k = math.sqrt(W * H / len(nodes)) * 0.95
    temp = 140.0
    for _ in range(iters):
        disp = {n: [0.0, 0.0] for n in nodes}
        for i, a in enumerate(nodes):
            ax, ay = pos[a]
            for b in nodes[i + 1:]:
                bx, by = pos[b]
                dx, dy = ax - bx, ay - by
                d2 = dx * dx + dy * dy
                if d2 < 1:
                    dx, dy, d2 = random.random() - .5, random.random() - .5, 1
                d = math.sqrt(d2)
                f = k * k / d
                ux, uy = dx / d * f, dy / d * f
                disp[a][0] += ux
                disp[a][1] += uy
                disp[b][0] -= ux
                disp[b][1] -= uy
        for a, b in edges:
            ax, ay = pos[a]
            bx, by = pos[b]
            dx, dy = ax - bx, ay - by
            d = math.hypot(dx, dy) or 0.01
            f = d * d / k
            ux, uy = dx / d * f, dy / d * f
            disp[a][0] -= ux
            disp[a][1] -= uy
            disp[b][0] += ux
            disp[b][1] += uy
        for n in nodes:
            dx, dy = disp[n]
            d = math.hypot(dx, dy) or 0.01
            step = min(d, temp)
            pos[n][0] += dx / d * step
            pos[n][1] += dy / d * step
            pos[n][0] = max(PAD, min(W - PAD, pos[n][0]))
            pos[n][1] = max(PAD, min(H - PAD, pos[n][1]))
        temp = max(1.2, temp * 0.995)
    return pos


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else "src"
    out = sys.argv[2] if len(sys.argv) > 2 else "graph.svg"
    files = [f for f in __import__("os").listdir(src) if f.endswith(".ts")]
    nodes, edges = load(src, files)
    comps = scc(nodes, edges)
    inloop = {n for c in comps for n in c}
    pos = layout(nodes, edges)

    def rel(n):
        return f"{pos[n][0]:.1f},{pos[n][1]:.1f}"

    parts = []
    parts.append(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" '
        f'viewBox="0 0 {W} {H}" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">'
    )
    parts.append(f'<rect width="{W}" height="{H}" fill="#0d1117"/>')
    parts.append(
        '<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" '
        'markerHeight="5" orient="auto-start-reverse">'
        '<path d="M 0 0 L 10 5 L 0 10 z" fill="#3d5570"/></marker>'
        '<marker id="al" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" '
        'markerHeight="5" orient="auto-start-reverse">'
        '<path d="M 0 0 L 10 5 L 0 10 z" fill="#8a6a2a"/></marker></defs>'
    )
    for a, b in edges:
        loop = a in inloop and b in inloop
        stroke = "#8a6a2a" if loop else "#22303f"
        op = "0.75" if loop else "0.5"
        mk = "al" if loop else "a"
        parts.append(
            f'<line x1="{pos[a][0]:.1f}" y1="{pos[a][1]:.1f}" x2="{pos[b][0]:.1f}" '
            f'y2="{pos[b][1]:.1f}" stroke="{stroke}" stroke-opacity="{op}" '
            f'stroke-width="{1.4 if loop else 0.8}" marker-end="url(#{mk})"/>'
        )
    for n in nodes:
        x, y = pos[n]
        loop = n in inloop
        fill = "#c2703f" if loop else "#2a3644"
        stroke = "#e0a878" if loop else "#46586b"
        parts.append(
            f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{6 if loop else 4}" fill="{fill}" '
            f'stroke="{stroke}" stroke-width="1"/>'
        )
        anchor = "start" if x < W * 0.5 else "end"
        dx = 9 if x < W * 0.5 else -9
        parts.append(
            f'<text x="{x + dx:.1f}" y="{y + 4:.1f}" text-anchor="{anchor}" '
            f'font-size="{13 if loop else 11}" fill="{"#f0d6c0" if loop else "#8fa3b8"}">{n}</text>'
        )
    parts.append(
        f'<text x="40" y="52" font-size="26" fill="#e8eef5">client/src module wiring</text>'
    )
    parts.append(
        f'<text x="40" y="80" font-size="15" fill="#8fa3b8">{len(nodes)} modules, '
        f'{len(edges)} import edges, {len(comps)} cyclic group'
        f'{"s" if len(comps) != 1 else ""} '
        f'({sum(len(c) for c in comps)} modules in a loop, orange). '
        f'The other {len(nodes) - len(inloop)} are leaves.</text>'
    )
    parts.append("</svg>")
    open(out, "w").write("\n".join(parts))
    print(f"{out}: {len(nodes)} nodes, {len(edges)} edges, loops {[len(c) for c in comps]}")


main()
