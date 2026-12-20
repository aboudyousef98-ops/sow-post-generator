#!/usr/bin/env python3
"""Validate Detail Library DXFs with ezdxf and render preview PNGs.

    npx vite-node scripts/detail-dxf-emit.ts -- OUT
    /workspace/sow/autocad_styles/.venv/bin/python scripts/detail-dxf-check.py OUT/*.dxf [--png-dir DIR]

For every file: strict ezdxf.readfile + doc.audit() must report ZERO errors and
ZERO fixes; the locked styles, the ten layers and every entity's layer are
read back and asserted; a PNG is rendered with ezdxf's matplotlib backend.
Exits non-zero on the first failed file (after checking all of them).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import ezdxf
from ezdxf import bbox

LAYERS = {
    'SOW-DETAIL-GEOM-EQUIP': (7, 'Continuous', True),
    'SOW-DETAIL-GEOM-CONDUIT': (30, 'Continuous', True),
    'SOW-DETAIL-GEOM-WALL': (8, 'Continuous', True),
    'SOW-DETAIL-GEOM-HIDDEN': (9, 'HIDDEN', True),
    'SOW-DETAIL-GEOM-FILL': (253, 'Continuous', True),
    'SOW-DETAIL-LEADER': (2, 'Continuous', True),
    'SOW-DETAIL-TEXT': (7, 'Continuous', True),
    'SOW-DETAIL-DIM': (3, 'Continuous', True),
    'SOW-DETAIL-TITLE': (5, 'Continuous', True),
    'SOW-DETAIL-PHOTO': (251, 'Continuous', False),
    'SOW-DETAIL-REVIEW': (1, 'Continuous', False),
}


class Check:
    def __init__(self, name: str):
        self.name = name
        self.failures: list[str] = []
        self.notes: list[str] = []

    def eq(self, what: str, got, want) -> None:
        ok = abs(got - want) < 1e-9 if isinstance(want, float) and isinstance(got, (int, float)) else got == want
        if not ok:
            self.failures.append(f'{what}: got {got!r}, want {want!r}')

    def true(self, what: str, cond: bool) -> None:
        if not cond:
            self.failures.append(what)


def sections_value(measured: float) -> int:
    r = round(measured / 0.5) * 0.5
    return int(r + 0.5)


def raw_tags(path: Path) -> list[tuple[int, str]]:
    lines = path.read_text(encoding='utf-8').split('\n')
    if lines[-1] == '':
        lines.pop()
    if len(lines) % 2:
        raise SystemExit(f'{path}: odd number of lines, the tag structure is broken')
    return [(int(lines[i]), lines[i + 1]) for i in range(0, len(lines), 2)]


def check_raw(c: Check, path: Path) -> None:
    """Checks on the file as written (ezdxf adds Defpoints etc. in memory on load)."""
    tags = raw_tags(path)
    layers: list[str] = []
    handles: list[int] = []
    handseed = None
    for i, (code, value) in enumerate(tags):
        if code == 0 and value == 'LAYER' and tags[i + 1][0] == 5:
            j = i + 1
            while tags[j][0] != 2:
                j += 1
            layers.append(tags[j][1])
        if code in (5, 105) and (i == 0 or tags[i - 1] != (9, '$HANDSEED')):
            handles.append(int(value, 16))
        if code == 9 and value == '$HANDSEED':
            handseed = int(tags[i + 1][1], 16)
    c.eq('layer table (raw file)', sorted(layers), sorted(['0', *LAYERS]))
    c.eq('unique handles (raw file)', len(handles), len(set(handles)))
    c.true('$HANDSEED above every handle (raw file)', handseed is not None and all(x < handseed for x in handles))
    c.true('no line longer than 255 characters', all(len(v) <= 255 for _, v in tags))


def check_file(path: Path, png_dir: Path | None) -> Check:
    c = Check(path.name)
    check_raw(c, path)
    doc = ezdxf.readfile(path)  # strict reader: raises on structural errors
    auditor = doc.audit()
    c.eq('audit errors', len(auditor.errors), 0)
    c.eq('audit fixes', len(auditor.fixes), 0)
    for e in auditor.errors:
        c.notes.append(f'audit error: {e.message}')
    for f in auditor.fixes:
        c.notes.append(f'audit fix: {f.message}')

    h = doc.header
    c.eq('$ACADVER', doc.dxfversion, 'AC1032')
    c.eq('$INSUNITS', h.get('$INSUNITS'), 1)
    c.eq('$MEASUREMENT', h.get('$MEASUREMENT'), 0)
    c.eq('$LUNITS', h.get('$LUNITS'), 2)
    c.eq('$LUPREC', h.get('$LUPREC'), 4)
    c.eq('$TEXTSTYLE', h.get('$TEXTSTYLE'), 'Standard')
    c.eq('$DIMSTYLE', h.get('$DIMSTYLE'), 'SECTIONS')
    vardict = doc.rootdict.get('AcDbVariableDictionary')
    c.eq('CMLEADERSTYLE', vardict.get('CMLEADERSTYLE').dxf.value if vardict and 'CMLEADERSTYLE' in vardict else None, 'Standard')

    std = doc.styles.get('Standard')
    c.eq('Standard font', std.dxf.font.lower(), 'arial.ttf')
    c.eq('Standard height', std.dxf.height, 0.0)
    c.eq('Standard width', std.dxf.width, 1.0)

    ds = doc.dimstyles.get('SECTIONS')
    c.true('dimstyle SECTIONS exists', ds is not None)
    if ds is not None:
        c.eq('SECTIONS dimtxsty', ds.dxf.dimtxsty, 'Standard')
        c.eq('SECTIONS dimtxt', ds.dxf.dimtxt, 2.5)
        c.eq('SECTIONS dimasz', ds.dxf.dimasz, 1.0)
        c.eq('SECTIONS dimblk (closed filled)', ds.dxf.get('dimblk', ''), '')
        c.eq('SECTIONS dimblk1', ds.dxf.get('dimblk1', ''), '')
        c.eq('SECTIONS dimblk2', ds.dxf.get('dimblk2', ''), '')
        c.eq('SECTIONS dimdec', ds.dxf.dimdec, 0)
        c.eq('SECTIONS dimpost', ds.dxf.dimpost, '"')
        c.eq('SECTIONS dimrnd', ds.dxf.dimrnd, 0.5)
        c.eq('SECTIONS dimdsep', ds.dxf.get('dimdsep', 46), 46)
        c.eq('SECTIONS dimclrt', ds.dxf.dimclrt, 7)
        c.eq('SECTIONS dimexe', ds.dxf.dimexe, 0.04)
        c.eq('SECTIONS dimexo', ds.dxf.dimexo, 0.04)

    mls = doc.mleader_styles.get('Standard')
    c.true('MLEADERSTYLE Standard exists', mls is not None)
    if mls is not None:
        c.eq('MLEADERSTYLE text style', mls.dxf.text_style_handle, std.dxf.handle)
        c.eq('MLEADERSTYLE leader type (straight)', mls.dxf.leader_type, 1)
        c.eq('MLEADERSTYLE landing', mls.dxf.has_landing, 1)
        c.eq('MLEADERSTYLE dogleg', mls.dxf.has_dogleg, 1)
        c.true('MLEADERSTYLE arrow = closed filled (no block)', mls.dxf.get('arrow_head_handle', '0') in ('0', None))
        c.eq('MLEADERSTYLE char height', mls.dxf.char_height, 0.18)
        c.eq('MLEADERSTYLE arrow size', mls.dxf.arrow_head_size, 0.18)
        c.eq('MLEADERSTYLE dogleg length', mls.dxf.dogleg_length, 0.36)
        c.eq('MLEADERSTYLE landing gap', mls.dxf.landing_gap_size, 0.09)

    for name, (color, lt, plot) in LAYERS.items():
        layer = doc.layers.get(name)
        c.eq(f'{name} colour', layer.dxf.color, color)
        c.eq(f'{name} linetype', layer.dxf.linetype, lt)
        c.eq(f'{name} plot', bool(layer.dxf.plot), plot)

    msp = doc.modelspace()
    counts: dict[str, int] = {}
    for e in msp:
        counts[e.dxftype()] = counts.get(e.dxftype(), 0) + 1
        c.true(f'{e.dxftype()} {e.dxf.handle} on layer {e.dxf.layer}', e.dxf.layer.startswith('SOW-DETAIL-'))

    for ml in msp.query('MULTILEADER'):
        ctx = ml.context
        c.eq(f'MULTILEADER {ml.dxf.handle} style', ml.dxf.style_handle, mls.dxf.handle)
        c.eq(f'MULTILEADER {ml.dxf.handle} text height', ctx.char_height, 2.0)
        c.eq(f'MULTILEADER {ml.dxf.handle} arrow size (context)', ctx.arrow_head_size, 2.0)
        c.eq(f'MULTILEADER {ml.dxf.handle} arrow size', ml.dxf.arrow_head_size, 2.0)
        c.eq(f'MULTILEADER {ml.dxf.handle} leader type', ml.dxf.leader_type, 1)
        c.eq(f'MULTILEADER {ml.dxf.handle} landing', ml.dxf.has_landing, 1)
        c.eq(f'MULTILEADER {ml.dxf.handle} dogleg', ml.dxf.has_dogleg, 1)
        c.true(f'MULTILEADER {ml.dxf.handle} closed filled arrow', ml.dxf.get('arrow_head_handle', '0') in ('0', None))
        c.eq(f'MULTILEADER {ml.dxf.handle} text style', ctx.mtext.style_handle, std.dxf.handle)
        c.true(f'MULTILEADER {ml.dxf.handle} has one leader line', len(ctx.leaders) == 1 and len(ctx.leaders[0].lines) == 1)

    for ld in msp.query('LEADER'):
        ov = ld.dim_style_attributes() if hasattr(ld, 'dim_style_attributes') else None
        c.eq(f'LEADER {ld.dxf.handle} dimstyle', ld.dxf.dimstyle, 'SECTIONS')
        xd = ld.get_xdata('ACAD')
        vals = [v for _, v in xd]
        c.true(f'LEADER {ld.dxf.handle} DIMASZ 2.0 override', 41 in vals and 2.0 in vals)
        c.eq(f'LEADER {ld.dxf.handle} path type straight', ld.dxf.path_type, 0)
        c.eq(f'LEADER {ld.dxf.handle} arrowhead on', ld.dxf.has_arrowhead, 1)
        del ov

    for dim in msp.query('DIMENSION'):
        c.eq(f'DIMENSION {dim.dxf.handle} style', dim.dxf.dimstyle, 'SECTIONS')
        blk = doc.blocks.get(dim.dxf.geometry)
        c.true(f'DIMENSION {dim.dxf.handle} block {dim.dxf.geometry} exists', blk is not None)
        if blk is None:
            continue
        texts = [e for e in blk if e.dxftype() == 'MTEXT']
        c.eq(f'DIMENSION {dim.dxf.handle} one text', len(texts), 1)
        meas = dim.get_measurement()
        want = f'{sections_value(meas)}"'
        if texts:
            c.eq(f'DIMENSION {dim.dxf.handle} text', texts[0].plain_text(), want)
            c.eq(f'DIMENSION {dim.dxf.handle} text height', texts[0].dxf.char_height, 2.5)
        c.true(f'DIMENSION {dim.dxf.handle} has arrows', sum(1 for e in blk if e.dxftype() == 'SOLID') == 2)
        for e in blk:
            c.true(f'{dim.dxf.geometry} {e.dxftype()} on SOW-DETAIL-DIM', e.dxf.layer == 'SOW-DETAIL-DIM')
        c.notes.append(f'dim {dim.dxf.geometry}: measured {meas:.3f} -> {want}')

    ext = bbox.extents(msp, fast=True)
    c.notes.append(f'entities {dict(sorted(counts.items()))}; extents {ext.extmin.round(1)} .. {ext.extmax.round(1)}')

    if png_dir is not None:
        render(doc, png_dir / (path.stem + '.png'))
        c.notes.append(f'png {png_dir / (path.stem + ".png")}')
    return c


def render(doc, out: Path) -> None:
    import matplotlib

    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from ezdxf.addons.drawing import Frontend, RenderContext
    from ezdxf.addons.drawing.config import BackgroundPolicy, Configuration
    from ezdxf.addons.drawing.matplotlib import MatplotlibBackend

    msp = doc.modelspace()
    # Frame from the writer's own $EXTMIN/$EXTMAX (ezdxf's MTEXT extents are loose).
    x0, y0 = doc.header['$EXTMIN'][:2]
    x1, y1 = doc.header['$EXTMAX'][:2]
    m = 0.03 * max(x1 - x0, y1 - y0)
    x0, y0, x1, y1 = x0 - m, y0 - m, x1 + m, y1 + m
    fig_w = 16
    fig_h = fig_w * (y1 - y0) / (x1 - x0)
    fig = plt.figure(figsize=(fig_w, fig_h), dpi=110)
    ax = fig.add_axes([0, 0, 1, 1])
    ctx = RenderContext(doc)
    cfg = Configuration(background_policy=BackgroundPolicy.DEFAULT)
    Frontend(ctx, MatplotlibBackend(ax), config=cfg).draw_layout(msp, finalize=True)
    fig.set_size_inches(fig_w, fig_h)  # finalize() shrinks the figure
    ax.set_xlim(x0, x1)
    ax.set_ylim(y0, y1)
    out.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out, dpi=110, facecolor='white')
    plt.close(fig)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('files', nargs='+', type=Path)
    ap.add_argument('--png-dir', type=Path, default=None)
    args = ap.parse_args()
    bad = 0
    for f in args.files:
        c = check_file(f, args.png_dir)
        status = 'OK  ' if not c.failures else 'FAIL'
        print(f'{status} {c.name}')
        for n in c.notes:
            print(f'     {n}')
        for x in c.failures:
            print(f'   ! {x}')
        bad += bool(c.failures)
    print(f'{len(args.files) - bad}/{len(args.files)} files passed, ezdxf {ezdxf.__version__}')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
