// Phone Requirements screen (Phase 2.1) — the old "AHJ" tab. A kind switch at
// the top (AHJ · Utility · Funding · SOW Notes) over the four boards the web
// keeps in the one `ahjs` store. Each kind is handed ONLY its slice; writes
// stitch back with `replaceKind` onto the LATEST whole store, so a change to
// one kind (or a toast's Undo seconds later) can never write a stale copy of
// the others. The chosen kind is remembered per person per device.

import { useRef, useState } from 'react';
import type { Ahj, RequirementKind } from '../types';
import { REQUIREMENT_KIND_LABELS, boardsOfKind, replaceKind } from '../lib/ahj';
import { REQ_KINDS, loadReqKind, saveReqKind } from '../lib/mobileReqPrefs';
import MobileAhj from './MobileAhj';
import MobileNotes from './MobileNotes';

interface Props {
  ahjs: Ahj[];
  setAhjs: (a: Ahj[]) => void;
  /** The whole store right now (MobileApp's ref). Defaults to this render's. */
  getLatest?: () => Ahj[];
  me: string;
  /** Signed-in username — keys the remembered kind. */
  username?: string;
  toast: (text: string, action?: { label: string; fn: () => void }) => void;
  loading?: boolean;
}

export default function MobileRequirements({ ahjs, setAhjs, getLatest, me, username, toast, loading = false }: Props) {
  const [kind, setKind] = useState<RequirementKind>(() => loadReqKind(username));
  const own = useRef(ahjs);
  own.current = ahjs;
  const latest = () => (getLatest ? getLatest() : own.current);

  const pick = (k: RequirementKind) => {
    setKind(k);
    saveReqKind(username, k);
  };

  const switcher = (
    <div className="m-segment bordered m-req-kinds" role="group" aria-label="Requirement type">
      {REQ_KINDS.map((k) => (
        <button key={k} className={kind === k ? 'on' : ''} aria-pressed={kind === k} onClick={() => pick(k)}>
          {REQUIREMENT_KIND_LABELS[k].switchLabel}
        </button>
      ))}
    </div>
  );

  const slice = boardsOfKind(ahjs, kind);
  const getSlice = () => boardsOfKind(latest(), kind);
  const setSlice = (next: Ahj[]) => setAhjs(replaceKind(latest(), kind, next));

  // Keyed by kind: search, the open board and the composer start fresh.
  return kind === 'general' ? (
    <MobileNotes
      key={kind}
      ahjs={slice}
      getSlice={getSlice}
      setSlice={setSlice}
      me={me}
      toast={toast}
      switcher={switcher}
      loading={loading}
    />
  ) : (
    <MobileAhj
      key={kind}
      kind={kind}
      ahjs={slice}
      getSlice={getSlice}
      setSlice={setSlice}
      me={me}
      toast={toast}
      switcher={switcher}
      loading={loading}
    />
  );
}
