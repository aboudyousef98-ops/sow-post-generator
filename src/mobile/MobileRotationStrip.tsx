// Who is on the SVT_SOW_Collab channel, on a phone (_PLAN_rotation.md §6).
//
// A one-line strip above the board rather than a seventh tabbar button. The
// tabbar is `display: flex` with `flex: 1` buttons, 4px gaps and 12px of
// padding: at 390px a seventh slot (five tabs + the bell + this) leaves about
// 49px per label, and bold 14px "Drafts" already needs ~48px. An admin would
// get a row of clipped words. The daily glance is one line of text, so it gets
// one line; the fortnight opens in the existing sheet.
//
// Read-only by design — the editor is desktop-only.

import { useState } from 'react';
import { isoToUs, weekdayName } from '../lib/dates';
import {
  dutyFor,
  hourWindow,
  rotationWeeks,
  type RotationConfig,
  type RotationOverride,
} from '../lib/rotation';
import BottomSheet from './BottomSheet';

/** Two weeks is what fits a sheet without scrolling on a small phone. */
const WEEKS_IN_SHEET = 2;

interface Props {
  rotation: RotationConfig | undefined;
  overrides: RotationOverride[];
  /** Injected by tests; callers pass today. */
  today: string;
}

export default function MobileRotationStrip({ rotation, overrides, today }: Props) {
  const [open, setOpen] = useState(false);

  // Nothing set up yet: show nothing at all rather than a row explaining its
  // own absence. The board is the scarcest screen in the app.
  if (!rotation) return null;

  const duty = dutyFor(rotation, overrides, today);
  const weeks = rotationWeeks(rotation, overrides, today, WEEKS_IN_SHEET);

  return (
    <>
      <button className="m-rot-strip" data-testid="m-rot-strip" onClick={() => setOpen(true)}>
        <span className="m-rot-strip-label">Channel</span>
        {duty.person ? (
          <>
            <span className="m-rot-strip-name">{duty.person}</span>
            <span className="m-rot-strip-when">{hourWindow(rotation.hour)}</span>
          </>
        ) : (
          <span className="m-rot-strip-name m-rot-strip-none">Nobody on duty today</span>
        )}
        {duty.overridden && <span className="m-rot-strip-flag">cover</span>}
      </button>

      {open && (
        <BottomSheet
          title="Channel rotation"
          sub={`${hourWindow(rotation.hour)} each weekday`}
          onClose={() => setOpen(false)}
        >
          <ul className="m-rot-list">
            {weeks.flatMap((week) =>
              week.days.map((day) => (
                <li
                  key={day.iso}
                  data-testid="m-rot-day"
                  className={[
                    'm-rot-day',
                    day.iso === today ? 'on' : '',
                    day.overridden ? 'ovr' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <span className="m-rot-day-when">
                    {weekdayName(day.iso).slice(0, 3)} {isoToUs(day.iso).slice(0, 5)}
                  </span>
                  <span className="m-rot-day-who">{day.person ?? (day.overridden ? 'no duty' : '—')}</span>
                  {day.note && <span className="m-rot-day-note">{day.note}</span>}
                </li>
              )),
            )}
          </ul>
          <button className="btn secondary m-rot-close" onClick={() => setOpen(false)}>
            Close
          </button>
        </BottomSheet>
      )}
    </>
  );
}
