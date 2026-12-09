import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { usePageTitle } from "../../../app/frontend/src/helpers/use_page_title";

function Claim({ title, level, children = null }) {
  usePageTitle(title, level);
  return children;
}

describe("usePageTitle", () => {
  it("sets document.title with the Comeals suffix", () => {
    document.title = "Comeals";
    render(<Claim title="Calendar" />);
    expect(document.title).toBe("Calendar - Comeals");
  });

  it("lets a higher level override a lower level, and restores on unmount", () => {
    document.title = "Comeals";
    const { rerender } = render(
      <Claim title="Calendar" level={0}>
        <Claim title="New Event - Calendar" level={1} />
      </Claim>,
    );
    expect(document.title).toBe("New Event - Calendar - Comeals");

    rerender(<Claim title="Calendar" level={0} />);
    expect(document.title).toBe("Calendar - Comeals");
  });

  it("ignores a null title and keeps the lower level", () => {
    document.title = "Comeals";
    const { rerender } = render(
      <Claim title="Rotation - Calendar" level={1}>
        <Claim title={null} level={2} />
      </Claim>,
    );
    expect(document.title).toBe("Rotation - Calendar - Comeals");

    rerender(
      <Claim title="Rotation - Calendar" level={1}>
        <Claim title="Rotation 3 - Calendar" level={2} />
      </Claim>,
    );
    expect(document.title).toBe("Rotation 3 - Calendar - Comeals");
  });
});
