import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";

vi.mock("axios", () => import("../mocks/axios.js"));

import axios from "axios";
import RotationsShow from "../../../app/frontend/src/components/rotations/show.jsx";
import { expectConsole } from "../helpers/console_output.js";

describe("RotationsShow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders a loading skeleton first, then the title with the place value", async () => {
    axios.get.mockResolvedValue({
      status: 200,
      data: {
        id: 10,
        place_value: 3,
        description: "Kitchen cleaning",
        residents: [],
      },
    });
    render(<RotationsShow id="10" />);

    expect(screen.getByText("Rotation")).toBeInTheDocument();
    expect(screen.getByText("Loading...")).toBeInTheDocument();

    expect(await screen.findByText("Kitchen cleaning")).toBeInTheDocument();
    // The number is the place value from the response, never the
    // database id from the URL.
    expect(screen.getByText("Rotation 3")).toBeInTheDocument();
    expect(screen.queryByText("Rotation 10")).not.toBeInTheDocument();
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
    expect(axios.get).toHaveBeenCalledWith("/api/v1/rotations/10");
  });

  // The server sends display_name as "unit - name"
  // (RotationLogSerializer), and the list sorts by that whole string: by
  // unit first, then by name within a unit.
  it("sorts residents by unit, then name, and strikes through the ones signed up", async () => {
    axios.get.mockResolvedValue({
      status: 200,
      data: {
        id: 10,
        place_value: 3,
        description: "Kitchen cleaning",
        residents: [
          { id: 1, display_name: "B - Alice Jones", signed_up: false },
          { id: 2, display_name: "A - Zed Park", signed_up: true },
          { id: 3, display_name: "C - Bob Lee", signed_up: false },
          { id: 4, display_name: "A - Amy Chu", signed_up: false },
        ],
      },
    });
    const { container } = render(<RotationsShow id="10" />);

    await screen.findByText("Kitchen cleaning");
    const items = [...container.querySelectorAll("li")].map(
      (li) => li.textContent,
    );
    expect(items).toEqual([
      "A - Amy Chu, not signed up",
      "A - Zed Park, signed up",
      "B - Alice Jones, not signed up",
      "C - Bob Lee, not signed up",
    ]);

    // Zed signed up: struck through and muted, not bold. The s element
    // sits inside the li — a ul may only directly contain li elements.
    expect(container.querySelectorAll("li.text-muted s")).toHaveLength(1);
    expect(container.querySelector("li.text-muted s")).toHaveTextContent(
      "A - Zed Park",
    );
    expect(
      container.querySelector("li.text-muted .visually-hidden"),
    ).toHaveTextContent(", signed up");
    expect(screen.getByText(/^B - Alice Jones/)).toHaveClass("text-bold");
    expect(
      screen.getByText(/^B - Alice Jones/).querySelector(".visually-hidden"),
    ).toHaveTextContent(", not signed up");
  });

  it("says so when the rotation fails to load", async () => {
    expectConsole("error", /^Error: could not submit form\.$/);
    axios.get.mockRejectedValue({ message: "boom" });
    render(<RotationsShow id="10" />);

    expect(
      await screen.findByText("Failed to load rotation."),
    ).toBeInTheDocument();
  });

  // The calendar renders this modal without a key, so a new id in the
  // URL gives the same component a new id. Nothing of the old id may
  // show for the new one: not its answer if it arrives late, and not
  // what it already showed (its number, description, list, or failure).
  describe("when the id changes", () => {
    function deferredGets() {
      const pending = {};
      axios.get.mockImplementation(
        (url) =>
          new Promise((resolve, reject) => {
            pending[url] = { resolve, reject };
          }),
      );
      return pending;
    }

    const ROTATION_10 = {
      status: 200,
      data: {
        id: 10,
        place_value: 3,
        description: "Kitchen cleaning",
        residents: [{ id: 1, display_name: "A - Amy Chu", signed_up: false }],
      },
    };
    const ROTATION_11 = {
      status: 200,
      data: {
        id: 11,
        place_value: 4,
        description: "Window cleaning",
        residents: [{ id: 2, display_name: "B - Bob Lee", signed_up: true }],
      },
    };

    function listed(container) {
      return [...container.querySelectorAll("li")].map((li) => li.textContent);
    }

    function expectLoadingOnly(container) {
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
        /^Rotation$/,
      );
      // The only h2 is the status line: no description.
      expect(
        screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
      ).toEqual(["Loading..."]);
      expect(screen.getByText("Loading...")).toBeInTheDocument();
      expect(
        screen.queryByText("Failed to load rotation."),
      ).not.toBeInTheDocument();
      expect(listed(container)).toEqual([]);
      expect(container.firstChild).not.toHaveAttribute("data-populated");
    }

    function expectRotation11(container) {
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
        /^Rotation 4$/,
      );
      expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
        /^Window cleaning$/,
      );
      expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
      expect(
        screen.queryByText("Failed to load rotation."),
      ).not.toBeInTheDocument();
      expect(listed(container)).toEqual(["B - Bob Lee, signed up"]);
      expect(container.firstChild).toHaveAttribute("data-populated", "true");
    }

    it("shows the new id loading, not the old rotation, after the old id answered", async () => {
      const pending = deferredGets();
      const { container, rerender } = render(
        <RotationsShow id="10" monthTitle="January 2026" />,
      );
      await act(async () => {
        pending["/api/v1/rotations/10"].resolve(ROTATION_10);
      });
      expect(listed(container)).toEqual(["A - Amy Chu, not signed up"]);
      expect(document.title).toBe(
        "Rotation 3 - January 2026 - Calendar - Comeals",
      );

      rerender(<RotationsShow id="11" monthTitle="February 2026" />);
      expectLoadingOnly(container);

      await act(async () => {
        pending["/api/v1/rotations/11"].resolve(ROTATION_11);
      });
      expectRotation11(container);
      expect(document.title).toBe(
        "Rotation 4 - February 2026 - Calendar - Comeals",
      );

      rerender(<RotationsShow id="11" />);
      expect(document.title).toBe("Rotation 4 - Calendar - Comeals");
    });

    it("shows the new id's rotation without the old id's failure", async () => {
      expectConsole("error", /^Error: could not submit form\.$/);
      const pending = deferredGets();
      const { container, rerender } = render(<RotationsShow id="10" />);
      await act(async () => {
        pending["/api/v1/rotations/10"].reject({ message: "boom" });
      });
      expect(screen.getByText("Failed to load rotation.")).toBeInTheDocument();

      rerender(<RotationsShow id="11" />);
      expectLoadingOnly(container);

      await act(async () => {
        pending["/api/v1/rotations/11"].resolve(ROTATION_11);
      });
      expectRotation11(container);
    });

    it("shows the new id's failure without the old id's rotation", async () => {
      expectConsole("error", /^Error: could not submit form\.$/);
      const pending = deferredGets();
      const { container, rerender } = render(<RotationsShow id="10" />);
      await act(async () => {
        pending["/api/v1/rotations/10"].resolve(ROTATION_10);
      });

      rerender(<RotationsShow id="11" />);
      await act(async () => {
        pending["/api/v1/rotations/11"].reject({ message: "boom" });
      });

      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
        /^Rotation$/,
      );
      // The only h2 is the status line: no description.
      expect(
        screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
      ).toEqual(["Failed to load rotation."]);
      expect(screen.getByText("Failed to load rotation.")).toBeInTheDocument();
      expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
      expect(listed(container)).toEqual([]);
    });

    it("drops the old id's answer when it arrives first", async () => {
      const pending = deferredGets();
      const { container, rerender } = render(<RotationsShow id="10" />);
      rerender(<RotationsShow id="11" />);

      await act(async () => {
        pending["/api/v1/rotations/10"].resolve(ROTATION_10);
      });
      expectLoadingOnly(container);

      await act(async () => {
        pending["/api/v1/rotations/11"].resolve(ROTATION_11);
      });
      expectRotation11(container);
    });

    it("drops the old id's answer when it arrives last", async () => {
      const pending = deferredGets();
      const { container, rerender } = render(<RotationsShow id="10" />);
      rerender(<RotationsShow id="11" />);

      await act(async () => {
        pending["/api/v1/rotations/11"].resolve(ROTATION_11);
      });
      await act(async () => {
        pending["/api/v1/rotations/10"].resolve(ROTATION_10);
      });

      expectRotation11(container);
    });

    it("drops the old id's failure when it arrives last", async () => {
      expectConsole("error", /^Error: could not submit form\.$/);
      const pending = deferredGets();
      const { container, rerender } = render(<RotationsShow id="10" />);
      rerender(<RotationsShow id="11" />);

      await act(async () => {
        pending["/api/v1/rotations/11"].resolve(ROTATION_11);
      });
      await act(async () => {
        pending["/api/v1/rotations/10"].reject({ message: "boom" });
      });

      expectRotation11(container);
    });
  });
});
