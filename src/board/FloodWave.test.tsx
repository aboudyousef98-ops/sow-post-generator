// @vitest-environment jsdom
// Flood zone AE 🌊 beside the project name on the web board (display only).

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyBoard, newProject, seedLabels } from "../lib/board";
import type { BoardProject, BoardState, ProjectAhj } from "./types";
import BoardTab from "./BoardTab";
import { NameCell } from "./cells";

vi.mock("../lib/api", () => ({ runSowBot: vi.fn() }));

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const ahj = (floodZone?: string): ProjectAhj => ({
  name: "City of Houston",
  type: "CITY",
  floodZone,
});

function project(name: string, id: string, a?: ProjectAhj): BoardProject {
  const p = {
    ...newProject(
      name,
      "Aboud Yousef",
      seedLabels(),
      "2026-10-01T00:00:00.000Z",
    ),
    id,
  };
  return a ? { ...p, ahj: a } : p;
}

let latest: BoardState | undefined;
function Harness({ initial }: { initial: BoardState }) {
  const [board, setBoard] = useState(initial);
  return (
    <BoardTab
      board={board}
      setBoard={(b) => {
        latest = b;
        setBoard(b);
      }}
      me="Aboud Yousef"
      meUsername="aboudyousef"
      isAdmin
      authors={["Aboud Yousef"]}
      members={[]}
      toast={() => {}}
      records={[]}
      onOpenCompose={() => {}}
    />
  );
}

describe("flood zone AE wave — web board", () => {
  beforeEach(() => {
    localStorage.clear();
    latest = undefined;
    vi.stubGlobal("ResizeObserver", RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows 🌊 beside AE names only, and the stored names stay plain", () => {
    const projects = [
      project("Jaime Lopez", "p1", ahj("AE (in SFHA)")),
      project("Xavier Unshaded", "p2", ahj("X (unshaded)")),
      project("Shaded Sam", "p3", ahj("shaded X (0.2%, outside SFHA)")),
      project("No Ahj Nina", "p4"),
    ];
    const initial = { ...emptyBoard(), labels: seedLabels(), projects };
    render(<Harness initial={initial} />);

    const ae = document.querySelector(
      'button.board-name[title="Jaime Lopez"]',
    ) as HTMLElement;
    expect(ae.textContent).toBe("Jaime Lopez🌊");
    expect(
      within(ae)
        .getByRole("img", { name: "Flood zone AE" })
        .getAttribute("title"),
    ).toBe("Flood zone AE");
    expect(ae.getAttribute("title")).toBe("Jaime Lopez");

    for (const n of ["Xavier Unshaded", "Shaded Sam", "No Ahj Nina"]) {
      expect(screen.getByRole("button", { name: n }).textContent).toBe(n);
    }
    expect(screen.getAllByRole("img", { name: "Flood zone AE" })).toHaveLength(
      1,
    );
    expect(projects.map((p) => p.name)).toEqual([
      "Jaime Lopez",
      "Xavier Unshaded",
      "Shaded Sam",
      "No Ahj Nina",
    ]);
    expect(latest).toBeUndefined(); // rendering wrote nothing
  });

  it("the inline rename input holds the plain stored name", () => {
    const initial = {
      ...emptyBoard(),
      labels: seedLabels(),
      projects: [project("Jaime Lopez", "p1", ahj("AE"))],
    };
    render(<Harness initial={initial} />);
    fireEvent.click(
      document.querySelector(
        'button.board-name[title="Jaime Lopez"]',
      ) as HTMLElement,
    );
    const input = screen.getByLabelText("Project name") as HTMLInputElement;
    expect(input.value).toBe("Jaime Lopez");
    fireEvent.blur(input);
    // Unchanged name → no write at all.
    expect(latest).toBeUndefined();
  });

  it("NameCell: read-only cell shows the wave too; rename never carries the emoji", () => {
    const onRename = vi.fn();
    const p = project("Jaime Lopez", "p1", ahj("Zone AE"));
    const { unmount } = render(
      <NameCell project={p} onRename={onRename} canEdit={false} />,
    );
    expect(
      screen.getByText("Jaime Lopez").closest(".board-name")!.textContent,
    ).toBe("Jaime Lopez🌊");
    unmount();

    render(<NameCell project={p} onRename={onRename} />);
    fireEvent.click(
      document.querySelector(
        'button.board-name[title="Jaime Lopez"]',
      ) as HTMLElement,
    );
    const input = screen.getByLabelText("Project name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: `${input.value} Jr` } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("Jaime Lopez Jr");
    expect(p.name).toBe("Jaime Lopez");
  });
});
