#!/usr/bin/env python3
"""Generate the DXF seed for the Detail Library writer (src/lib/detail/dxfSeed.ts).

The seed is a complete, empty AutoCAD 2018 (AC1032) DXF made by ezdxf: header,
tables (layers, linetypes, the `Standard` text style, the `SECTIONS` dimension
style), blocks and objects (including the `Standard` MLEADERSTYLE). The
TypeScript writer (src/lib/detail/dxf.ts) only fills the placeholders below:

    @@HANDSEED@@             next free handle (hex)
    @@EXTMIN_X@@ ... @@EXTMAX_Y@@   drawing extents
    @@VIEW_CX@@ @@VIEW_CY@@ @@VIEW_H@@   *Active viewport centre and height
    @@BLOCK_RECORD_COUNT@@   number of BLOCK_RECORD entries
    @@BLOCK_RECORDS@@        BLOCK_RECORD entries of the *D dimension blocks
    @@BLOCKS@@               BLOCK ... ENDBLK of the *D dimension blocks
    @@ENTITIES@@             model-space entities

Regenerate (needs ezdxf 1.4.x; the style-research venv has it):

    /workspace/sow/autocad_styles/.venv/bin/python scripts/detail-dxf-seed.py

Values come from the team template (Elevation Drawing template, read with
ezdxf; see /workspace/sow/autocad_tool/brainstorm.md section 3).
"""

from __future__ import annotations

import io
import json
import re
import sys
from pathlib import Path

import ezdxf

# ---- switches -----------------------------------------------------------------

# The template's own SECTIONS record is NOT annotative (no AcadAnnotative XDATA,
# DIMSCALE 0.0) and its dimensions override DIMSCALE to 1.0 per entity. We copy
# that. True adds the AcadAnnotative marker to the style record only; the writer
# does not emit annotation-scale context data, so that variant is unvalidated.
SECTIONS_ANNOTATIVE = False

OUT = Path(__file__).resolve().parent.parent / 'src' / 'lib' / 'detail' / 'dxfSeed.ts'

# (name, ACI colour, linetype, plots, lineweight in 1/100 mm, what it holds) — brainstorm.md section 3.
LAYERS = [
    ('SOW-DETAIL-GEOM-EQUIP', 7, 'Continuous', True, 35, 'Equipment outlines'),
    ('SOW-DETAIL-GEOM-CONDUIT', 30, 'Continuous', True, 50, 'Conduit runs and fittings'),
    ('SOW-DETAIL-GEOM-WALL', 8, 'Continuous', True, 25, 'Wall, ground line, pad and other context'),
    ('SOW-DETAIL-GEOM-HIDDEN', 9, 'HIDDEN', True, 18, 'Inferred or hidden edges'),
    ('SOW-DETAIL-GEOM-FILL', 253, 'Continuous', True, 9, 'Solid and hatch fills of closed shapes'),
    ('SOW-DETAIL-LEADER', 2, 'Continuous', True, 18, 'Multileaders'),
    ('SOW-DETAIL-TEXT', 7, 'Continuous', True, 18, 'Notes'),
    ('SOW-DETAIL-DIM', 3, 'Continuous', True, 18, 'Dimensions'),
    ('SOW-DETAIL-TITLE', 5, 'Continuous', True, 18, 'Title, summary, category, source and date'),
    ('SOW-DETAIL-PHOTO', 251, 'Continuous', False, 13, 'Photo frame at the drawing scale'),
    ('SOW-DETAIL-REVIEW', 1, 'Continuous', False, 18, 'Numbered review tags and the review legend'),
]

# Sentinels replaced by placeholders after ezdxf has written the file.
# ($EXTMIN / $EXTMAX are recomputed by ezdxf on save, so they are patched by regex.)
SENTINELS = {
    '@@VIEW_CX@@': 111115.125, '@@VIEW_CY@@': 111116.125, '@@VIEW_H@@': 111117.125,
}


def build() -> ezdxf.document.Drawing:
    ezdxf.options.write_fixed_meta_data_for_testing = True  # fixed GUIDs and dates
    doc = ezdxf.new('R2018', setup=False, units=1)

    h = doc.header
    h['$INSUNITS'] = 1
    h['$MEASUREMENT'] = 0
    h['$LUNITS'] = 2
    h['$LUPREC'] = 4
    h['$AUNITS'] = 0
    h['$LTSCALE'] = 1.0
    h['$CELTSCALE'] = 1.0
    h['$TEXTSTYLE'] = 'Standard'
    h['$DIMSTYLE'] = 'SECTIONS'

    # Linetypes: Continuous / ByBlock / ByLayer exist already; HIDDEN as in acad.lin.
    if 'HIDDEN' not in doc.linetypes:
        doc.linetypes.add('HIDDEN', pattern=[0.375, 0.25, -0.125], description='Hidden __ __ __ __ __ __ __ __')

    # Text style Standard = Arial (arial.ttf), height 0, width factor 1.
    std = doc.styles.get('Standard')
    std.dxf.font = 'arial.ttf'
    std.dxf.height = 0.0
    std.dxf.width = 1.0
    std.dxf.oblique = 0.0
    std.set_extended_font_data('Arial', italic=False, bold=False)

    # ezdxf.new() adds 'Defpoints'; the tool's files carry only '0' and the
    # SOW-DETAIL-* layers (AutoCAD adds Defpoints itself if it ever needs it).
    doc.layers.remove('Defpoints')

    for name, color, linetype, plot, lineweight, holds in LAYERS:
        layer = doc.layers.add(name, color=color, linetype=linetype)
        layer.dxf.plot = 1 if plot else 0
        layer.dxf.lineweight = lineweight
        layer.description = holds

    # Dimension style SECTIONS — values copied from the template's record.
    ds = doc.dimstyles.new('SECTIONS')
    attrs = dict(
        dimpost='"',
        dimscale=0.0 if SECTIONS_ANNOTATIVE else 0.0,  # template value; entities override to 1.0
        dimasz=1.0,
        dimexo=0.04,
        dimexe=0.04,
        dimrnd=0.5,
        dimdle=0.03,
        dimfxl=1.2,
        dimtfill=1,
        dimtih=0,
        dimtoh=0,
        dimtad=0,
        dimzin=1,
        dimazin=3,
        dimtxt=2.5,
        dimcen=0.04,
        dimgap=0.03,
        dimclrd=7,
        dimclre=7,
        dimclrt=7,
        dimdec=0,
        dimfrac=1,
        dimlwd=-1,
        dimlwe=-1,
        dimlfac=1.0,
        dimlunit=2,
        dimdsep=46,  # '.' (ezdxf's default is ',')
        dimtofl=0,
        dimdli=0.38,
    )
    for k, v in attrs.items():
        ds.dxf.set(k, v)
    ds.dxf.dimtxsty = 'Standard'
    # DIMBLK stays unset = closed filled. (ds.set_arrows(blk='') would add an
    # unused _CLOSEDFILLED block, so it is not called.)
    # Header $DIM* variables mirror the current style, so AutoCAD does not
    # report "<style overrides>" on open.
    for k, v in attrs.items():
        try:
            h['$' + k.upper()] = v
        except ezdxf.DXFKeyError:
            pass
    h['$DIMTXSTY'] = 'Standard'
    h['$DIMBLK'] = ''
    if SECTIONS_ANNOTATIVE:
        doc.appids.add('AcadAnnotative')
        ds.set_xdata('AcadAnnotative', [(1000, 'AnnotativeData'), (1002, '{'), (1070, 1), (1070, 1), (1002, '}')])

    # Multileader style Standard — template values.
    mls = doc.mleader_styles.get('Standard')
    m = mls.dxf
    m.content_type = 2  # MTEXT
    m.leader_type = 1  # straight
    m.has_landing = 1
    m.has_dogleg = 1
    m.dogleg_length = 0.36
    m.landing_gap_size = 0.09
    m.arrow_head_size = 0.18
    m.char_height = 0.18
    m.text_style_handle = std.dxf.handle
    m.text_left_attachment_type = 1
    m.text_right_attachment_type = 1
    m.text_angle_type = 1
    m.text_alignment_type = 0
    m.text_bottom_attachment_type = 9
    m.text_top_attachment_type = 9
    m.scale = 1.0
    m.is_annotative = 0
    m.break_gap_size = 0.125
    m.align_space = 0.18
    m.max_leader_segments_points = 2
    m.leader_lineweight = -2
    m.leader_linetype_handle = doc.linetypes.get('ByBlock').dxf.handle
    m.leader_line_color = -1056964608  # ByBlock (raw colour 0xC1000000)
    m.text_color = -1056964608
    m.block_color = -1056964608
    if m.hasattr('arrow_head_handle'):
        m.discard('arrow_head_handle')  # default closed filled arrow

    if '_CLOSEDFILLED' in doc.blocks:
        doc.blocks.delete_block('_CLOSEDFILLED', safe=False)

    # Current multileader style: AutoCAD keeps CMLEADERSTYLE as a DICTIONARYVAR,
    # not as a header variable.
    vardict = doc.rootdict.get_required_dict('AcDbVariableDictionary')
    vardict.set_or_add_dict_var('CMLEADERSTYLE', 'Standard')

    # CLASS entry for MULTILEADER, as in the team's AutoCAD files (ezdxf only
    # writes classes it knows; it has no definition for MULTILEADER).
    from ezdxf.entities.dxfclass import DXFClass

    cls = DXFClass.new(doc=doc)
    cls.update_dxf_attribs(
        {
            'name': 'MULTILEADER',
            'cpp_class_name': 'AcDbMLeader',
            'app_name': 'ACDB_MLEADER_CLASS',
            'flags': 1025,
            'was_a_proxy': 0,
            'is_an_entity': 1,
        }
    )
    doc.classes.register(cls)

    doc.set_modelspace_vport(height=SENTINELS['@@VIEW_H@@'], center=(SENTINELS['@@VIEW_CX@@'], SENTINELS['@@VIEW_CY@@']))
    return doc


def text_of(doc) -> str:
    s = io.StringIO()
    doc.write(s, fmt='asc')
    return s.getvalue()


def placeholders(doc, txt: str) -> str:
    """Replace sentinels and insert the @@...@@ placeholders into ezdxf's output."""
    lines = txt.split('\n')
    if lines and lines[-1] == '':
        lines.pop()
    pairs = [(lines[i], lines[i + 1]) for i in range(0, len(lines), 2)]
    out: list[str] = []
    section = table = None
    br_count_done = False
    for idx, (code, value) in enumerate(pairs):
        c = code.strip()
        if c == '0' and value == 'SECTION':
            section = pairs[idx + 1][1]
        elif c == '0' and value == 'TABLE':
            table = pairs[idx + 1][1]
        elif section == 'TABLES' and table == 'BLOCK_RECORD' and not br_count_done and c == '70':
            out += [code, '@@BLOCK_RECORD_COUNT@@']
            br_count_done = True
            continue
        elif c == '0' and value == 'ENDTAB' and table == 'BLOCK_RECORD':
            out.append('@@BLOCK_RECORDS@@')
            table = None
        elif c == '0' and value == 'ENDSEC' and section == 'BLOCKS':
            out.append('@@BLOCKS@@')
        elif c == '0' and value == 'ENDSEC' and section == 'ENTITIES':
            out.append('@@ENTITIES@@')
        out += [code, value]
    body = '\n'.join(out) + '\n'
    # ezdxf does not export DIMPOST (group 3) for R2007+ files; insert it where
    # AutoCAD writes it (after the flags), with the template's value.
    body, n = re.subn(r'(\n  2\nSECTIONS\n 70\n0\n)', '\\g<1>  3\n"\n', body)
    if n != 1:
        raise SystemExit('SECTIONS dimstyle record not found')
    for name in ('EXTMIN', 'EXTMAX'):
        body, n = re.subn(
            r'(\$%s\n 10\n)[^\n]+(\n 20\n)[^\n]+(\n 30\n)[^\n]+\n' % name,
            r'\g<1>@@%s_X@@\g<2>@@%s_Y@@\g<3>0.0\n' % (name, name),
            body,
        )
        if n != 1:
            raise SystemExit(f'${name} not found')
    body, n = re.subn(
        r'(  1\nMULTILEADER\n  2\nAcDbMLeader\n  3\nACDB_MLEADER_CLASS\n 90\n1025\n 91\n)0\n',
        r'\g<1>@@MLEADER_COUNT@@\n',
        body,
    )
    if n != 1:
        raise SystemExit('MULTILEADER class not found')
    body, n = re.subn(r'(\$HANDSEED\n  5\n)[0-9A-F]+\n', r'\1@@HANDSEED@@\n', body)
    if n != 1:
        raise SystemExit('$HANDSEED not found')
    for ph, num in SENTINELS.items():
        rep = repr(float(num))
        if rep not in body:
            raise SystemExit(f'sentinel {num} for {ph} not found in the ezdxf output')
        body = body.replace(rep, ph)
    for ph in ['@@MLEADER_COUNT@@', '@@EXTMIN_X@@', '@@EXTMIN_Y@@', '@@EXTMAX_X@@', '@@EXTMAX_Y@@', '@@HANDSEED@@', '@@BLOCK_RECORD_COUNT@@', '@@BLOCK_RECORDS@@', '@@BLOCKS@@', '@@ENTITIES@@']:
        if body.count(ph) != 1:
            raise SystemExit(f'placeholder {ph} appears {body.count(ph)} times')
    return body


def main() -> None:
    doc = build()
    # The seed must itself be clean.
    auditor = doc.audit()
    if auditor.has_errors or auditor.has_fixes:
        auditor.print_error_report()
        raise SystemExit('seed failed ezdxf audit')
    txt = text_of(doc)
    body = placeholders(doc, txt)
    meta = {'handseed': int(doc.header['$HANDSEED'], 16)}

    br_count = len(list(doc.block_records))
    handles = {
        'modelSpace': doc.block_records.get('*Model_Space').dxf.handle,
        'blockRecordTable': doc.block_records.head.dxf.handle,
        'textStyleStandard': doc.styles.get('Standard').dxf.handle,
        'mleaderStyleStandard': doc.mleader_styles.get('Standard').dxf.handle,
        'linetypeByBlock': doc.linetypes.get('ByBlock').dxf.handle,
        'linetypeByLayer': doc.linetypes.get('ByLayer').dxf.handle,
        'dimstyleSections': doc.dimstyles.get('SECTIONS').dxf.handle,
    }
    ts = f"""// GENERATED FILE — do not edit by hand.
// Source: scripts/detail-dxf-seed.py (ezdxf {ezdxf.__version__}).
// Regenerate: /workspace/sow/autocad_styles/.venv/bin/python scripts/detail-dxf-seed.py
//
// An empty AutoCAD 2018 (AC1032) DXF in inches with the locked styles
// (Standard = Arial, SECTIONS, MLEADERSTYLE Standard) and the SOW-DETAIL-*
// layers. src/lib/detail/dxf.ts fills the @@...@@ placeholders. Lazy-load only:
// this module is ~{len(body) // 1024} KB of text.

/** True when the SECTIONS record carries the AcadAnnotative marker. */
export const SEED_SECTIONS_ANNOTATIVE = {'true' if SECTIONS_ANNOTATIVE else 'false'};

/** First free handle in the seed (decimal). */
export const SEED_HANDSEED = {meta['handseed']};

/** BLOCK_RECORD entries already in the seed (*Model_Space, *Paper_Space, ...). */
export const SEED_BLOCK_RECORD_COUNT = {br_count};

/** Handles of seed objects that entities refer to. */
export const SEED_HANDLES = {json.dumps(handles, indent=2)} as const;

export const DXF_SEED: string = {json.dumps(body)};
"""
    OUT.write_text(ts, encoding='utf-8')
    print(f'wrote {OUT} ({len(body)} chars, handseed {meta["handseed"]:X}, {br_count} block records)', file=sys.stderr)


if __name__ == '__main__':
    main()
