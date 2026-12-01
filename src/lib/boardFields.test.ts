import { describe, expect, it } from 'vitest';
import {
  canManageFields,
  createField,
  FIELD_CATALOG,
  formatValue,
  isEmptyValue,
  liveFields,
  newFieldId,
  readValue,
  sortValue,
  validateField,
  type BoardField,
  type FieldDraft,
} from './boardFields';

const NOW = '2026-12-01T18:00:00.000Z';
const f = (over: Partial<BoardField> = {}): BoardField => ({
  id: 'f_abc12345',
  label: 'Roof material',
  type: 'text',
  createdBy: 'Aboud Yousef',
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const draft = (over: Partial<FieldDraft> = {}): FieldDraft => ({ label: 'Roof material', type: 'text', ...over });

describe('field ids', () => {
  it('are prefixed so a team column can never shadow a built-in one', () => {
    // `name`, `statusId`, `reviewer`… are real keys on a project row. An
    // unprefixed id could overwrite one and there would be no way to tell.
    expect(newFieldId()).toMatch(/^f_[a-z0-9]{8}$/);
  });
  it('do not collide across calls', () => {
    expect(new Set(Array.from({ length: 50 }, newFieldId)).size).toBe(50);
  });
});

describe('validateField', () => {
  it('refuses a blank name — a blank header is unclickable', () => {
    expect(validateField(draft({ label: '   ' }), [])).toMatch(/Give the column a name/);
  });

  it('refuses a duplicate name, case- and space-insensitively', () => {
    expect(validateField(draft({ label: ' roof MATERIAL ' }), [f()])).toMatch(/already a column/);
  });

  it('allows a name that duplicates a DELETED column', () => {
    expect(validateField(draft(), [f({ deletedAt: NOW })])).toBeNull();
  });

  it('refuses a select with no labels — the cell would have nothing to offer', () => {
    expect(validateField(draft({ type: 'select' }), [])).toMatch(/at least one label/);
    expect(validateField(draft({ type: 'multiSelect' }), [])).toMatch(/at least one label/);
  });

  it('accepts a select once it has one label', () => {
    expect(validateField(draft({ type: 'select', options: [{ id: 'o1', label: 'Tile', tone: 'grey' }] }), [])).toBeNull();
  });

  it('does not demand labels from the types that have none', () => {
    (['text', 'longText', 'number', 'date', 'checkbox', 'people'] as const).forEach((type) => {
      expect(validateField(draft({ type }), [])).toBeNull();
    });
  });

  it('caps the name length and the field count', () => {
    expect(validateField(draft({ label: 'x'.repeat(41) }), [])).toMatch(/under 40/);
    const many = Array.from({ length: 30 }, (_, i) => f({ id: `f_${i}`, label: `c${i}` }));
    expect(validateField(draft({ label: 'one more' }), many)).toMatch(/30 extra columns/);
  });
});

describe('createField', () => {
  it('only carries `options` for the types that have them', () => {
    // An empty options array on a text column shows up in the export and the
    // bot API as a field that looks configurable and is not.
    expect(createField(draft(), 'Aboud Yousef', NOW).options).toBeUndefined();
    expect(createField(draft({ type: 'select', options: [] }), 'Aboud Yousef', NOW).options).toEqual([]);
  });

  it('only carries `unit` for a number, and drops a blank one', () => {
    expect(createField(draft({ type: 'number', unit: ' kW ' }), 'A', NOW).unit).toBe('kW');
    expect(createField(draft({ type: 'number', unit: '   ' }), 'A', NOW).unit).toBeUndefined();
    expect(createField(draft({ type: 'text', unit: 'kW' }), 'A', NOW).unit).toBeUndefined();
  });

  it('trims the label and stamps who and when', () => {
    const made = createField(draft({ label: '  Roof material  ' }), 'Aboud Yousef', NOW);
    expect(made.label).toBe('Roof material');
    expect(made.createdBy).toBe('Aboud Yousef');
    expect(made.createdAt).toBe(NOW);
    expect(made.updatedAt).toBe(NOW);
  });
});

describe('liveFields — removal is a tombstone, not a delete', () => {
  it('hides a removed field but the record survives, so it can be undone', () => {
    const all = [f({ id: 'f_1' }), f({ id: 'f_2', label: 'Gone', deletedAt: NOW })];
    expect(liveFields(all).map((x) => x.id)).toEqual(['f_1']);
    expect(all).toHaveLength(2);
  });
  it('treats an absent list as empty rather than throwing', () => {
    expect(liveFields(undefined)).toEqual([]);
  });
});

describe('formatValue', () => {
  it('returns EMPTY string, not a dash — a dash in a .csv is a value', () => {
    expect(formatValue(f(), undefined)).toBe('');
    expect(formatValue(f(), '')).toBe('');
    expect(formatValue(f({ type: 'multiSelect' }), [])).toBe('');
  });

  it('renders a checkbox as Yes / No', () => {
    expect(formatValue(f({ type: 'checkbox' }), true)).toBe('Yes');
    expect(formatValue(f({ type: 'checkbox' }), false)).toBe('No');
  });

  it('appends the unit to a number, when there is one', () => {
    expect(formatValue(f({ type: 'number', unit: 'kW' }), 8.2)).toBe('8.2 kW');
    expect(formatValue(f({ type: 'number' }), 8.2)).toBe('8.2');
  });

  it('resolves option ids to their labels, and falls back to the raw id', () => {
    const sel = f({ type: 'select', options: [{ id: 'o1', label: 'Tile', tone: 'grey' }] });
    expect(formatValue(sel, 'o1')).toBe('Tile');
    // An id whose option was deleted still shows something rather than blank.
    expect(formatValue(sel, 'o9')).toBe('o9');
  });

  it('joins tags with a comma', () => {
    const tags = f({
      type: 'multiSelect',
      options: [
        { id: 'o1', label: 'Tile', tone: 'grey' },
        { id: 'o2', label: 'Shingle', tone: 'green' },
      ],
    });
    expect(formatValue(tags, ['o1', 'o2'])).toBe('Tile, Shingle');
  });
});

describe('readValue — coerces whatever is on the row', () => {
  it('reads a number written as a string, commas included', () => {
    expect(readValue(f({ type: 'number' }), '1,250')).toBe(1250);
    expect(readValue(f({ type: 'number' }), 'abc')).toBeUndefined();
  });
  it('reads a checkbox from the string "true" as well as a boolean', () => {
    expect(readValue(f({ type: 'checkbox' }), 'true')).toBe(true);
    expect(readValue(f({ type: 'checkbox' }), 'no')).toBe(false);
  });
  it('wraps a bare string into an array for a tags column', () => {
    expect(readValue(f({ type: 'multiSelect' }), 'o1')).toEqual(['o1']);
    expect(readValue(f({ type: 'multiSelect' }), ['o1', 'o2'])).toEqual(['o1', 'o2']);
  });
  it('reads absent as undefined, not as the string "undefined"', () => {
    expect(readValue(f(), undefined)).toBeUndefined();
    expect(readValue(f(), null)).toBeUndefined();
  });
});

describe('sortValue — the reason a date column must be a date column', () => {
  it('sorts numbers numerically, not as text', () => {
    const n = f({ type: 'number' });
    // As text "10" sorts before "9". This is the bug monday avoids by refusing
    // to let a text column stand in for a number one.
    expect(sortValue(n, 10) > sortValue(n, 9)).toBe(true);
  });
  it('sends empty numbers to the bottom rather than treating them as zero', () => {
    const n = f({ type: 'number' });
    expect(sortValue(n, undefined) < sortValue(n, -5)).toBe(true);
  });
  it('sorts ISO dates lexically, which is chronological', () => {
    const d = f({ type: 'date' });
    expect(sortValue(d, '2026-01-02') > sortValue(d, '2026-01-01')).toBe(true);
  });
  it('sorts a select by its LABEL, not by its option id', () => {
    const sel = f({
      type: 'select',
      options: [
        { id: 'z1', label: 'Apple', tone: 'grey' },
        { id: 'a9', label: 'Banana', tone: 'grey' },
      ],
    });
    expect(sortValue(sel, 'z1') < sortValue(sel, 'a9')).toBe(true);
  });
});

describe('isEmptyValue', () => {
  it('counts 0 and false as REAL values, not as empty', () => {
    // A number column reading 0 kW, or an unticked checkbox, is an answer.
    expect(isEmptyValue(0)).toBe(false);
    expect(isEmptyValue(false)).toBe(false);
    expect(isEmptyValue(undefined)).toBe(true);
    expect(isEmptyValue('')).toBe(true);
    expect(isEmptyValue([])).toBe(true);
  });
});

describe('who may manage columns', () => {
  it('admins and coordinators may, per the ask; nobody else', () => {
    expect(canManageFields(true, false)).toBe(true);
    expect(canManageFields(false, true)).toBe(true);
    expect(canManageFields(false, false)).toBe(false);
  });
});

describe('the catalogue', () => {
  it('offers exactly the eight built types, with no duplicates', () => {
    const types = FIELD_CATALOG.flatMap((g) => g.types.map((t) => t.type));
    expect(types).toHaveLength(8);
    expect(new Set(types).size).toBe(8);
  });
  it('gives every type an icon and a one-line hint', () => {
    FIELD_CATALOG.flatMap((g) => g.types).forEach((t) => {
      expect(t.icon.length).toBeGreaterThan(0);
      expect(t.hint.length).toBeGreaterThan(10);
    });
  });
});
