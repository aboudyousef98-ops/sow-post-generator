// @vitest-environment jsdom
// Flood zone AE 🌊 beside the project name on the phone board (display only).

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { BoardProject, BoardState, ProjectAhj } from "../board/types";
import { emptyBoard, newProject } from "../lib/board";
import MobileBoard from "./MobileBoard";

const T0 = "2026-12-01T10:00:00.000Z";
let writes = 0;

function Harness({ board: initial }: { board: BoardState }) {
  const [board, setBoard] = useState(initial);
  return (
    <MobileBoard
      board={board}
      setBoard={(b) => {
        writes++;
        setBoard(b);
      }}
      records={[]}
      me="Omar Rajab"
      meUsername="omar"
      isAdmin
      authors={["Omar Rajab"]}
      toast={() => {}}
      onOpenDraft={() => {}}
      openRequest={null}
    />
  );
}

const ahj = (floodZone?: string): ProjectAhj => ({
  name: "Harris County",
  type: "COUNTY",
  floodZone,
});

describe("flood zone AE wave — phone board", () => {
  afterEach(() => {
    cleanup();
    writes = 0;
  });

  it("shows 🌊 beside AE names in the board rows and the Completed list only", () => {
    const base = emptyBoard();
    const done = base.labels.find((l) => l.columnKey === "status" && l.isDone)!;
    const mk = (
      name: string,
      id: string,
      a?: ProjectAhj,
      statusId?: string,
    ): BoardProject => {
      const p = {
        ...newProject(name, "Omar Rajab", base.labels, T0),
        id,
        ...(statusId ? { statusId } : {}),
      };
      return a ? { ...p, ahj: a } : p;
    };
    const projects = [
      mk("Jaime Lopez", "p1", ahj("AE (SFHA, floodway)")),
      mk("Xavier Unshaded", "p2", ahj("X")),
      mk("Shaded Sam", "p3", ahj("shaded X")),
      mk("No Ahj Nina", "p4"),
      mk("Done Dana", "p5", ahj("AE (inside SFHA)"), done.id),
      mk("Done Xena", "p6", ahj("X (unshaded)"), done.id),
    ];
    render(<Harness board={{ ...base, projects }} />);

    const row = screen.getByText("Jaime Lopez").closest("td")!;
    expect(row.querySelector(".flood-wave")?.getAttribute("aria-label")).toBe(
      "Flood zone AE",
    );
    expect(screen.getByText("Jaime Lopez").textContent).toBe("Jaime Lopez");
    for (const n of ["Xavier Unshaded", "Shaded Sam", "No Ahj Nina"]) {
      expect(
        screen.getByText(n).closest("td")!.querySelector(".flood-wave"),
      ).toBeNull();
    }

    fireEvent.click(screen.getByRole("button", { name: /Completed projects/ }));
    const dana = screen.getByRole("button", { name: /Done Dana/ });
    expect(dana.textContent).toBe("Done Dana🌊");
    expect(screen.getByRole("button", { name: "Done Xena" }).textContent).toBe(
      "Done Xena",
    );

    expect(screen.getAllByRole("img", { name: "Flood zone AE" })).toHaveLength(
      2,
    );
    expect(projects.map((p) => p.name)).toEqual([
      "Jaime Lopez",
      "Xavier Unshaded",
      "Shaded Sam",
      "No Ahj Nina",
      "Done Dana",
      "Done Xena",
    ]);
    expect(writes).toBe(0);
  });
});
