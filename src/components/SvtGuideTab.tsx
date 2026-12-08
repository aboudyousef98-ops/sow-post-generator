// SVT Guide — onboarding/reference page for the SVT pre-design team, and the
// SOW team reads it too (Aboud 2026-12-08, Stage D of the SVT/Pre-Design
// collab). Pure static copy: nothing here reads from props, settings, or any
// store, and nothing is fetched — so there is no loading state to skeleton
// (same call SowNotesTab makes: a panel with no async load of its own skips
// the skeleton entirely). See src/lib/teamPerms.ts and board/BoardTab.tsx for
// the rules this page describes in plain language.

export default function SvtGuideTab() {
  return (
    <div className="ahj-page guide-page">
      <div className="list-head">
        <h1>SVT Guide</h1>
        <span className="muted">Pre-Design work in this tool</span>
      </div>

      <section className="guide-section">
        <h2>What this is</h2>
        <p>
          SVT verifies flagged projects before design. Projects needing pre-design attention sit in
          the board&rsquo;s <strong>Pre-Design</strong> section, each with flag reasons showing why
          it&rsquo;s there (&ge;15 kW, &ge;20 kW (big), Multi-story, Detached structure, Complex
          electrical, SVT request). The designer who owns the project is the{' '}
          <strong>SOW coordinator</strong>; you work alongside them as the <strong>SVT partner</strong>.
        </p>
      </section>

      <section className="guide-section">
        <h2>How to pick up a project</h2>
        <p>
          Open the Board &rarr; Pre-Design section. Unclaimed rows show a <strong>Pick up</strong>{' '}
          button in the SVT partner column &mdash; click it and the project is yours (your name
          appears next to the coordinator&rsquo;s). You can only claim free projects and drop your
          own claim. Use the <strong>Person</strong> filter or <strong>My projects</strong> to see
          your list.
        </p>
      </section>

      <section className="guide-section">
        <h2>While you work</h2>
        <p>
          On your projects you can set the <strong>Pre-Design status</strong> (Working on it /
          Pending Additional Information / Pending Updates / Done), edit the{' '}
          <strong>Flag reasons</strong>, and post updates on the project thread (you can edit only
          your own notes). Write the pre-design analysis in the Compose form&rsquo;s SVT &mdash;
          Pre-Design mode on the linked draft &mdash; same fields the SOW post uses, one source.
        </p>
      </section>

      <section className="guide-section">
        <h2>Handoff to the designer</h2>
        <p>
          When your analysis is done, set Pre-Design status to <strong>Done</strong> and say so in
          an update. The designer (coordinator) verifies and moves the project&rsquo;s status out of
          Pre-Design &mdash; from that moment the row is read-only for you automatically. That status
          move IS the handoff; there is nothing else to do.
        </p>
      </section>

      <section className="guide-section">
        <h2>What you can&rsquo;t do here</h2>
        <p>
          Delete/archive projects, edit other people&rsquo;s notes, or edit projects you&rsquo;re not
          paired on. The rest of the board is visible read-only so you have full context.
        </p>
      </section>
    </div>
  );
}
