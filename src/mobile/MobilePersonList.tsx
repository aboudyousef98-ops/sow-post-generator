// The list inside every phone assignee / person sheet, with a small search
// box on top (Aboud 2026-12-19: "add a small search bar there … for any
// assignee column that we add"). The web twin is board/PersonPicker; both
// filter with lib/personSearch, so a query finds the same people on both
// layouts (CLAUDE.md "Phone app parity").
//
// Used by the SOW coordinator sheet (MobileBoard) and by the Reviewer, SVT
// partner and team-added Person column sheets (MobileProjectDetail).
//
//   - NOT focused on open: on a phone that would throw the keyboard over half
//     the sheet before anyone asked for it. Tap the box to search;
//   - "Assign to me" and the clear row ("Unassigned" / "Clear") are never
//     filtered — they stay reachable whatever is typed;
//   - the keyboard's Go / Enter picks the first match while a search is typed
//     (never with an empty box);
//   - the text lives in this component, mounted only while its sheet is open:
//     it resets on every open and survives a background refresh, as the sheet
//     itself does.

import { useState } from 'react';
import { filterPeople } from '../lib/personSearch';
import { initialsOf } from '../board/initials';

interface Props {
  /** Names the list and the search box (the sheet's title). */
  label: string;
  people: string[];
  /** The assigned person ('' = nobody) — marked in the list. */
  current: string;
  onPick: (name: string) => void;
  /** Show "Assign to me" above the people. */
  onAssignMe?: () => void;
  /** The row that clears the assignment. */
  clearLabel: string;
  onClear: () => void;
}

export default function MobilePersonList({ label, people, current, onPick, onAssignMe, clearLabel, onClear }: Props) {
  const [query, setQuery] = useState('');
  const shown = filterPeople(people, query);
  const searching = query.trim() !== '';

  return (
    <div className="m-sheet-list m-people">
      <div className="m-people-search">
        <input
          // type="search", like every other .m-search box: the app-wide
          // `input[type='text']` rule would otherwise restyle it and drop the
          // font below 16px, which makes iOS zoom the page on focus.
          type="search"
          className="m-search"
          // Starts with "Search": lib/layoutLatch treats it as a filter box, so
          // text typed here never holds a phone/web layout switch.
          aria-label={`Search ${label}`}
          placeholder="Search people…"
          enterKeyHint="go"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={80}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // An Enter that only commits an IME composition is the keyboard's.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (searching && shown[0]) onPick(shown[0]);
          }}
        />
      </div>
      {onAssignMe && (
        <button type="button" className="m-sheet-item strong" onClick={onAssignMe}>
          Assign to me
        </button>
      )}
      {/* Plain buttons, as these sheets always were (the phone lists carry no
          listbox roles); the current person is marked for assistive tech. */}
      <div className="m-sheet-list">
        {shown.map((a) => (
          <button
            type="button"
            key={a}
            aria-current={current === a ? 'true' : undefined}
            className={`m-sheet-item ${current === a ? 'current' : ''}`}
            onClick={() => onPick(a)}
          >
            <span className="m-avatar tiny">{initialsOf(a)}</span>
            {a}
          </button>
        ))}
      </div>
      {shown.length === 0 && (
        <p className="m-people-none" role="status">
          {searching ? `No one matches “${query.trim()}”` : 'No people to pick'}
        </p>
      )}
      <button type="button" className="m-sheet-item muted" onClick={onClear}>
        {clearLabel}
      </button>
    </div>
  );
}
