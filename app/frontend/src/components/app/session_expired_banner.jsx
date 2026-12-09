import { useEffect } from "react";
import { observer } from "mobx-react-lite";
import { useStore } from "../../helpers/store_context";
import toastStore from "../../stores/toast_store";

const MESSAGE = "Heads up — you've been signed out.";

function SessionExpiredBanner() {
  const store = useStore();
  const expired = store.authExpired;

  // Announce through the message stack's polite live region, which is
  // always mounted outside #root so it is read even while a dialog is
  // open.
  useEffect(
    function () {
      if (expired) toastStore.announce(MESSAGE);
    },
    [expired],
  );

  if (!expired) {
    return null;
  }

  return (
    // A section with a name is a landmark, so a screen reader can find
    // the banner in its list of the page's parts.
    <section className="app-banner app-banner--error" aria-label="Signed out">
      <span>{MESSAGE}</span>
      <button
        className="app-banner__button"
        onClick={function () {
          store.logout();
          window.location.href = "/";
        }}
      >
        Sign in
      </button>
    </section>
  );
}

export default observer(SessionExpiredBanner);
