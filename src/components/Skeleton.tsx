// Skeleton bones for in-app waiting states (styles in theme.css §Skeleton).
// A skeleton repeats the geometry of what is coming so the screen develops in
// place instead of swapping a sentence for a table. Keep each use the same
// shape as the loaded content: same columns, same row height, same card.

// The Detail Library's geometry (rows, capture card, filters) is `.dlib-*`; the
// fallback below renders before that screen's own chunk has arrived, so its
// stylesheet is imported here too (one shared CSS file, loaded once).
import './DetailLibrary.css';

/** One grey bone. Size it with the style prop; the pulse is in the class. */
export function Bone({ style }: { style?: React.CSSProperties }) {
  return <span className="skel-bone" style={style} aria-hidden="true" />;
}

/**
 * The announced wrapper: screen readers hear the message once, see none of
 * the bones. Visible children are purely decorative.
 */
export function SkeletonStatus({
  message,
  children,
}: {
  message: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <p role="status" className="visually-hidden">
        {message}
      </p>
      <div aria-hidden="true">{children}</div>
    </>
  );
}

/** Library rows, the same geometry as the loaded list. `announce={false}` when a parent already announces. */
export function ListSkeleton({ rows = 4, announce = true }: { rows?: number; announce?: boolean }) {
  const list = (
    <ul className="dlib-list">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i}>
          <div className="dlib-row dlib-row-skel">
            <span className="dlib-thumb">
              <Bone style={{ blockSize: '100%', borderRadius: 0 }} />
            </span>
            <span className="dlib-row-body">
              <Bone style={{ inlineSize: '55%', blockSize: 16 }} />
              <Bone style={{ inlineSize: '90%' }} />
              <Bone style={{ inlineSize: '35%', blockSize: 11 }} />
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
  return announce ? <SkeletonStatus message="Loading the detail library…">{list}</SkeletonStatus> : list;
}

/**
 * Suspense fallback while the lazy Detail Library chunk downloads. Same
 * geometry as the loaded screen: heading + usage line (web), the capture card,
 * the search/filter row and the library rows. The card and the rows hold
 * still; only the bones inside them pulse.
 */
export function DetailLibraryFallback({ rows = 4, phone = false }: { rows?: number; phone?: boolean }) {
  return (
    <SkeletonStatus message="Loading the detail library…">
      <div className="dlib">
        {!phone && <Bone style={{ inlineSize: 180, blockSize: 24, marginBlockEnd: 10 }} />}
        <Bone style={{ inlineSize: 220, blockSize: 12, marginBlockEnd: 10 }} />
        <section className={phone ? 'm-card m-pad dlib-capture' : 'card dlib-capture'}>
          <div className={phone ? 'dlib-capture-btns' : 'dlib-drop'}>
            <Bone style={{ inlineSize: phone ? '100%' : 150, blockSize: phone ? 44 : 36, borderRadius: 100 }} />
            {phone && <Bone style={{ inlineSize: '100%', blockSize: 44, borderRadius: 100 }} />}
          </div>
          <div className="dlib-skel-fields">
            <Bone style={{ inlineSize: '40%', blockSize: 12 }} />
            <Bone style={{ blockSize: phone ? 44 : 40 }} />
            <Bone style={{ inlineSize: '70%', blockSize: 12 }} />
          </div>
        </section>
        <div className="dlib-filters">
          <Bone style={{ flex: '1 1 220px', blockSize: phone ? 44 : 40, borderRadius: 10 }} />
          <Bone style={{ flex: phone ? '1 1 100%' : '0 1 200px', blockSize: phone ? 44 : 40, borderRadius: 10 }} />
        </div>
        <ListSkeleton rows={rows} announce={false} />
      </div>
    </SkeletonStatus>
  );
}
