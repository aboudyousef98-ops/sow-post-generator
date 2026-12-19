// The list inside every web assignee / person popover, with a small search
// box on top (Aboud 2026-12-19: "the list is now getting bigger and bigger …
// add a small search bar there … for any assignee column that we add").
//
// Used by the SOW coordinator, Reviewer and SVT partner cells (cells.tsx
// PersonCell), by every team-added Person column (FieldCell), and by the bulk
// bar's "Set coordinator". The phone twin is mobile/MobilePersonList; both
// filter with lib/personSearch.
//
// Behaviour:
//   - the popover opens with the cursor IN the search box (it is the first
//     focusable thing, which is where Popover's focus manager lands), so
//     typing filters straight away. Not on a touch device (a tablet held
//     sideways gets this web layout): the callers pass `personPickerFocus()`
//     to Popover, so the on-screen keyboard only comes up when the box is
//     tapped — the phone sheets' rule;
//   - ↓ / ↑ move a highlight through the people shown, Enter picks the
//     highlighted one. While a search is typed the first match is highlighted,
//     so "om", Enter assigns Omar. With an EMPTY box nothing is highlighted
//     and Enter does nothing — opening a picker and hitting Enter must never
//     assign whoever happens to be first. A highlight chosen with the arrows
//     that then leaves the list (a roster refresh) is dropped, not moved to
//     someone else; and an Enter that only commits an IME composition
//     (Arabic / Japanese / Chinese keyboards) picks nobody;
//   - Escape and an outside click close the popover as before (Popover);
//   - the extra rows the caller passes (`before`: "Assign to me"; `after`:
//     "Unassigned" / "Clear") are NOT filtered — they stay reachable whatever
//     is typed;
//   - the search text lives in this component, which is mounted only while
//     the popover is open: it resets on every open, and — since the popup fix
//     of the same day keeps the cell alive — survives a background refresh.

import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { filterPeople } from '../lib/personSearch';
import { initialsOf } from './initials';

interface Props {
  /** Names the listbox and the search box — one per column, so they never collide. */
  label: string;
  people: string[];
  /** The assigned person ('' = nobody) — marked in the list. */
  current: string;
  /** `how`: a click on the row, or Enter in the search box. */
  onPick: (name: string, how: 'click' | 'enter') => void;
  /** Rows above the people, never filtered ("Assign to me"). */
  before?: ReactNode;
  /** Rows below the people, never filtered ("Unassigned", "Clear"). */
  after?: ReactNode;
}

/**
 * Popover's `initialFocus` for a person picker: the search box (0), except on
 * a touch-first device (-1, nothing) — see the header.
 */
export function personPickerFocus(): number {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
    ? -1
    : 0;
}

export default function PersonPicker({ label, people, current, onPick, before, after }: Props) {
  const [query, setQuery] = useState('');
  // The highlighted NAME, not an index: the list under it changes as the
  // roster refreshes, and a name keeps pointing at the same person.
  const [cursor, setCursor] = useState<string | null>(null);
  const listId = useId();

  const shown = filterPeople(people, query);
  const searching = query.trim() !== '';
  // No arrow-chosen highlight: the first match while searching, nobody with an
  // empty box. An arrow-chosen highlight that is no longer in the list (that
  // person left the roster in a refresh) is NOT moved to somebody else — Enter
  // must never assign a person the user did not see highlighted.
  const active = cursor !== null ? (shown.includes(cursor) ? cursor : null) : searching ? (shown[0] ?? null) : null;
  const optionId = (name: string) => `${listId}-${shown.indexOf(name)}`;

  const move = (step: 1 | -1) => {
    if (shown.length === 0) return;
    const at = active === null ? -1 : shown.indexOf(active);
    const next = at === -1 ? (step === 1 ? 0 : shown.length - 1) : (at + step + shown.length) % shown.length;
    setCursor(shown[next]);
    // Keep the highlight in view in a long, scrolled list.
    document.getElementById(`${listId}-${next}`)?.scrollIntoView?.({ block: 'nearest' });
  };

  return (
    <div className="board-menu board-people">
      <input
        type="text"
        className="board-people-search"
        // Starts with "Search": lib/layoutLatch treats it as a filter box, so
        // text typed here never holds a phone/web layout switch.
        aria-label={`Search ${label}`}
        placeholder="Search people…"
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active !== null ? optionId(active) : undefined}
        autoComplete="off"
        spellCheck={false}
        maxLength={80}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setCursor(null);
        }}
        onKeyDown={(e) => {
          // An Enter (or arrow) that belongs to an IME composition is the
          // keyboard's, not ours.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            move(1);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            move(-1);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (active !== null) onPick(active, 'enter');
          }
        }}
      />
      {/* "Assign to me" / "Unassigned" sit INSIDE the listbox, where they
          always were — only the people between them are filtered. */}
      <div id={listId} className="board-people-list" role="listbox" aria-label={label}>
        {before}
        {shown.map((a) => (
          <button
            key={a}
            id={optionId(a)}
            type="button"
            role="option"
            aria-selected={a === current}
            className={`board-menu-item ${a === current ? 'active' : ''} ${a === active ? 'cursor' : ''}`}
            onClick={() => onPick(a, 'click')}
          >
            <span className="board-avatar">{initialsOf(a)}</span> {a}
          </button>
        ))}
        {shown.length === 0 && (
          <span className="board-menu-item muted board-people-none" role="status">
            {searching ? `No one matches “${query.trim()}”` : 'No people to pick'}
          </span>
        )}
        {after}
      </div>
    </div>
  );
}
