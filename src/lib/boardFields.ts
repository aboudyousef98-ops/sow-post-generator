// Team-defined board columns (Aboud, 2026-12-01) — "let the admin and
// coordinator open a new column, like monday.com does".
//
// ─── WHY THIS SHAPE ──────────────────────────────────────────────────────────
//
// The storage question decided the design. The board blob's top-level
// `PutSchema` is `.strict()` — a key the client sends and the server does not
// declare 400s EVERY board save, which is what cost 37 hours of silent write
// failure on 2026-10-17. But `Stamped` (a project ROW) is `.loose()`, so a row
// already round-trips unknown keys untouched.
//
// So:
//   • field VALUES live on the project row under the field's id. Zero server
//     schema change, and `mergeStamped`'s LWW-by-updatedAt already covers them
//     because it merges whole rows.
//   • field DEFINITIONS need one new top-level key, `fields`, added to
//     PutSchema as `.optional().default([])` — the exact pattern (and for the
//     exact reason) documented on `updates`, `prefs`, `automations`,
//     `requests` and `columnPerms`.
//
// ─── WHY NOT ALL 40 MONDAY TYPES ────────────────────────────────────────────
//
// monday.com ships ~40 column types across Essentials / Super useful /
// AI-powered / Team Power-Ups. Most are meaningless here: Connect Boards,
// Mirror, Dependency and Subtasks need a multi-board data model this app does
// not have; Formula needs an expression engine; the AI ones are a product in
// themselves. Worse, every type added is a type the EXPORT, the BOT API, the
// mobile board and the permissions screen all have to understand — so each one
// is a permanent tax, not a one-off.
//
// The eight below are the ones that (a) a solar SOW board actually needs,
// (b) this app can already render and edit with components it has, and
// (c) export to a cell in a spreadsheet without inventing a convention.
// `people` deliberately reuses the existing author roster rather than adding a
// new identity notion.

export type FieldType = 'text' | 'longText' | 'number' | 'date' | 'select' | 'multiSelect' | 'checkbox' | 'people';

export interface FieldOption {
  id: string;
  label: string;
  /** One of the app's existing level colours, not a freehand hex. */
  tone: 'grey' | 'green' | 'amber' | 'red' | 'teal' | 'navy';
}

export interface BoardField {
  /** `f_` + random, so a field id can never collide with a built-in column id. */
  id: string;
  label: string;
  type: FieldType;
  /** select / multiSelect only. */
  options?: FieldOption[];
  /** number only — appended in the cell, e.g. "kW". */
  unit?: string;
  /** Shown under the label in the Add column form and as the header tooltip. */
  description?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** Tombstone — a removed field keeps its values so the removal is undoable. */
  deletedAt?: string;
}

/** The categories the picker groups by — monday's Column Center idea, trimmed. */
export const FIELD_CATALOG: {
  group: string;
  blurb: string;
  types: { type: FieldType; label: string; icon: string; hint: string }[];
}[] = [
  {
    group: 'Essentials',
    blurb: 'The four that cover almost everything.',
    types: [
      { type: 'text', label: 'Text', icon: 'Aa', hint: 'One line. Names, references, short notes.' },
      { type: 'select', label: 'Status', icon: '◉', hint: 'One of a fixed set of labels, each with a colour.' },
      { type: 'number', label: 'Number', icon: '#', hint: 'A figure, with an optional unit like kW or $.' },
      { type: 'date', label: 'Date', icon: '▦', hint: 'A real date — sorts and filters as one.' },
    ],
  },
  {
    group: 'More',
    blurb: 'Reach for these when one of the four does not fit.',
    types: [
      { type: 'longText', label: 'Long text', icon: '¶', hint: 'A paragraph. Shown truncated, full text on hover.' },
      { type: 'multiSelect', label: 'Tags', icon: '⬡', hint: 'Any number of labels at once.' },
      { type: 'checkbox', label: 'Checkbox', icon: '☑', hint: 'Done or not. Nothing in between.' },
      { type: 'people', label: 'Person', icon: '☺', hint: 'Someone from the team roster.' },
    ],
  },
];

export const FIELD_TYPE_LABEL: Record<FieldType, string> = {
  text: 'Text',
  longText: 'Long text',
  number: 'Number',
  date: 'Date',
  select: 'Status',
  multiSelect: 'Tags',
  checkbox: 'Checkbox',
  people: 'Person',
};

/** A field id can never shadow a built-in column, hence the prefix. */
export function newFieldId(): string {
  return `f_${Math.random().toString(36).slice(2, 10)}`;
}

export const MAX_FIELDS = 30;
export const MAX_OPTIONS = 40; // monday's own status cap, and a sane one
export const MAX_LABEL = 40;

export function liveFields(fields: BoardField[] | undefined): BoardField[] {
  return (fields ?? []).filter((f) => !f.deletedAt);
}

export interface FieldDraft {
  label: string;
  type: FieldType;
  unit?: string;
  description?: string;
  options?: FieldOption[];
}

/**
 * Why a label can be a duplicate but not blank: two columns called "Notes" are
 * confusing but recoverable, whereas a blank header is unclickable and
 * unreadable. The cap exists because the header is one line.
 */
export function validateField(draft: FieldDraft, existing: BoardField[]): string | null {
  const label = draft.label.trim();
  if (!label) return 'Give the column a name.';
  if (label.length > MAX_LABEL) return `Keep the name under ${MAX_LABEL} characters.`;
  if (liveFields(existing).length >= MAX_FIELDS) return `A board can hold ${MAX_FIELDS} extra columns.`;
  if (liveFields(existing).some((f) => f.label.trim().toLowerCase() === label.toLowerCase())) {
    return `There is already a column called “${label}”.`;
  }
  if ((draft.type === 'select' || draft.type === 'multiSelect') && !(draft.options ?? []).length) {
    return 'Add at least one label for this column to choose from.';
  }
  if ((draft.options ?? []).length > MAX_OPTIONS) return `Up to ${MAX_OPTIONS} labels.`;
  return null;
}

export function createField(draft: FieldDraft, by: string, now: string): BoardField {
  const type = draft.type;
  return {
    id: newFieldId(),
    label: draft.label.trim(),
    type,
    // Options only exist for the two types that have them — carrying an empty
    // array on a text column would show up in the bot API and the export as a
    // field that looks configurable and is not.
    ...(type === 'select' || type === 'multiSelect' ? { options: draft.options ?? [] } : {}),
    ...(type === 'number' && draft.unit?.trim() ? { unit: draft.unit.trim() } : {}),
    ...(draft.description?.trim() ? { description: draft.description.trim() } : {}),
    createdBy: by,
    createdAt: now,
    updatedAt: now,
  };
}

/** Who may add, rename or remove a column. Coordinators included, per the ask. */
export function canManageFields(isAdmin: boolean, isCoordinator: boolean): boolean {
  return isAdmin || isCoordinator;
}

/**
 * The value as stored on a project row. Deliberately narrow: anything a cell
 * can hold must survive JSON, the LWW row merge, a .csv cell and the bot API
 * without a second encoding convention.
 */
export type FieldValue = string | number | boolean | string[] | undefined;

export function isEmptyValue(v: FieldValue): boolean {
  if (v === undefined || v === null || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

/**
 * One line for a cell, an export column, or the bot API. Returns '' for empty
 * rather than a dash, because a dash in a .csv is a value and a blank is not.
 */
export function formatValue(field: BoardField, v: FieldValue): string {
  if (isEmptyValue(v)) return '';
  switch (field.type) {
    case 'checkbox':
      return v ? 'Yes' : 'No';
    case 'number':
      return field.unit ? `${String(v)} ${field.unit}` : String(v);
    case 'multiSelect': {
      const ids = Array.isArray(v) ? v : [String(v)];
      return ids.map((id) => field.options?.find((o) => o.id === id)?.label ?? id).join(', ');
    }
    case 'select':
      return field.options?.find((o) => o.id === String(v))?.label ?? String(v);
    default:
      return String(v);
  }
}

/** Coerce whatever is on the row into the shape this field's editor expects. */
export function readValue(field: BoardField, raw: unknown): FieldValue {
  if (raw === undefined || raw === null) return undefined;
  switch (field.type) {
    case 'checkbox':
      return raw === true || raw === 'true';
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, ''));
      return Number.isFinite(n) ? n : undefined;
    }
    case 'multiSelect':
      return Array.isArray(raw) ? raw.map(String) : String(raw) ? [String(raw)] : [];
    default:
      return String(raw);
  }
}

/**
 * Sort key. Numbers and dates must not sort as text ("10" before "9"), which
 * is the whole reason monday insists a date column be a real date column and
 * not text that looks like one.
 */
export function sortValue(field: BoardField, v: FieldValue): string | number {
  if (isEmptyValue(v)) return field.type === 'number' ? Number.NEGATIVE_INFINITY : '';
  if (field.type === 'number') return typeof v === 'number' ? v : Number(v);
  if (field.type === 'checkbox') return v ? 1 : 0;
  if (field.type === 'date') return String(v); // ISO yyyy-mm-dd sorts lexically
  return formatValue(field, v).toLowerCase();
}
