import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { observable, runInAction } from "mobx";
import { StoreContext } from "../../../app/frontend/src/helpers/store_context.jsx";
import SessionExpiredBanner from "../../../app/frontend/src/components/app/session_expired_banner.jsx";
import ToastContainer from "../../../app/frontend/src/components/app/toast_container.jsx";
import toastStore from "../../../app/frontend/src/stores/toast_store";

// The `logout: false` annotation stops MobX from wrapping the spy in an
// action, which would hide it from toHaveBeenCalled.
function makeStore(overrides = {}) {
  return observable(
    {
      authExpired: false,
      logout: vi.fn(),
      ...overrides,
    },
    { logout: false },
  );
}

function renderBanner(store) {
  return render(
    <StoreContext.Provider value={store}>
      <SessionExpiredBanner />
    </StoreContext.Provider>,
  );
}

describe("SessionExpiredBanner", () => {
  beforeEach(() => {
    toastStore.clearAll();
  });

  afterEach(() => {
    toastStore.clearAll();
  });

  it("renders nothing while the session is good", () => {
    const { container } = renderBanner(makeStore());
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the banner and a Sign in button after a 401", () => {
    renderBanner(makeStore({ authExpired: true }));
    expect(
      screen.getByText("Heads up — you've been signed out."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("appears when the store flips to expired", () => {
    const store = makeStore();
    const { container } = renderBanner(store);
    expect(container).toBeEmptyDOMElement();

    act(() => {
      runInAction(() => {
        store.authExpired = true;
      });
    });
    expect(
      screen.getByText("Heads up — you've been signed out."),
    ).toBeInTheDocument();
  });

  it("Sign in logs the session out", () => {
    const store = makeStore({ authExpired: true });
    renderBanner(store);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(store.logout).toHaveBeenCalledTimes(1);
  });

  it("announces sign-out in a live region outside #root once, keeping its named section", () => {
    const root = document.createElement("div");
    root.id = "root";
    document.body.appendChild(root);
    const store = makeStore();
    const announceSpy = vi.spyOn(toastStore, "announce");
    try {
      const { rerender } = render(
        <StoreContext.Provider value={store}>
          <ToastContainer />
          <SessionExpiredBanner />
        </StoreContext.Provider>,
        { container: root },
      );

      const status = screen.getByRole("status");
      expect(root.contains(status)).toBe(false);
      expect(status).toBeEmptyDOMElement();

      act(() => {
        runInAction(() => {
          store.authExpired = true;
        });
      });

      expect(status).toHaveTextContent("Heads up — you've been signed out.");
      expect(announceSpy).toHaveBeenCalledTimes(1);
      const firstId = toastStore.politeAnnouncement.id;

      // Re-rendering with a new context value while still signed out
      // forces observer() to render again and must not announce twice.
      rerender(
        <StoreContext.Provider value={makeStore({ authExpired: true })}>
          <ToastContainer />
          <SessionExpiredBanner />
        </StoreContext.Provider>,
      );
      expect(announceSpy).toHaveBeenCalledTimes(1);
      expect(toastStore.politeAnnouncement.id).toBe(firstId);

      const banner = screen.getByRole("region", { name: "Signed out" });
      expect(banner).not.toHaveAttribute("aria-live");
    } finally {
      announceSpy.mockRestore();
      root.remove();
    }
  });
});
