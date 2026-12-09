import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import { Navigate, useLocation, useNavigate } from "react-router";
import axios from "axios";
import Cookie from "js-cookie";
import Modal from "react-modal";

import { useStore } from "../../helpers/store_context";
import handleAxiosError from "../../helpers/handle_axios_error";
import watchDialogFocus from "../../helpers/watch_dialog_focus";
import toastStore from "../../stores/toast_store";
import { communityNow } from "../../helpers/helpers";
import ResidentsPasswordNew from "./password_new";
import ResidentsEmailConfirm from "./email_confirm";

// Where to send a signed-in resident when no redirect target was saved:
// today's calendar, in the community's timezone.
function defaultFrom() {
  return { pathname: `/calendar/all/${communityNow().format("YYYY-MM-DD")}` };
}

const styles = {
  box: {
    marginRight: "auto",
    marginLeft: "auto",
    paddingRight: "15px",
    paddingLeft: "15px",
    width: "100%",
  },
  title: {
    fontSize: "2rem",
  },
};

Modal.setAppElement("#root");

// One page component for three pages of routes.json: the sign-in page
// ("login"), the same page with the new-password form open over it
// ("resetPassword", the link in a reset email), and the page an email
// change link opens ("confirmEmail"). AppRoutes says which.
const ResidentsLogin = observer(({ page = "login" }) => {
  const store = useStore();
  const location = useLocation();
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);

  // The requests outlive a navigation away; the flag keeps their
  // callbacks from setting state after unmount, like the class's
  // _isMounted.
  const mountedRef = useRef(true);
  // True from a successful login until the full page load replaces this page.
  const reloadingRef = useRef(false);
  useEffect(function () {
    mountedRef.current = true;
    return function () {
      mountedRef.current = false;
    };
  }, []);

  // The id of the "Email required." message this page showed, or null.
  // It comes from a check the page makes itself, so it goes as soon as
  // the email box holds an email, without waiting for the person to
  // close it (#137).
  const emailRequiredRef = useRef(null);
  // The ids of the errors that tries of "Reset your password" got. A try
  // that works shows that their cause is fixed, so it takes them away.
  const resetErrorsRef = useRef([]);

  useEffect(
    function () {
      if (emailRequiredRef.current === null || email.trim() === "") return;
      toastStore.remove(emailRequiredRef.current);
      emailRequiredRef.current = null;
    },
    [email],
  );

  // The email with the spaces around it taken off, or null after saying
  // that an email is required. The server checks the same thing, with
  // the same words; asking first saves a trip to the server, and makes
  // the message one the page can take away.
  function emailOrSayRequired() {
    const trimmedEmail = email.trim();
    if (trimmedEmail !== "") return trimmedEmail;
    emailRequiredRef.current = toastStore.show("Email required.", "error");
    return null;
  }

  // The reset link opens /reset-password#token=... .
  const modalOpen = page === "resetPassword";

  function handleCloseModal() {
    navigate("/");
  }

  function handleResetPassword() {
    const trimmedEmail = emailOrSayRequired();
    if (trimmedEmail === null) return;

    setLoading(true);
    axios
      .post(`/api/v1/residents/password-reset`, { email: trimmedEmail })
      .then(function (response) {
        if (!mountedRef.current) return;
        setLoading(false);
        resetErrorsRef.current.forEach(function (id) {
          toastStore.remove(id);
        });
        resetErrorsRef.current = [];
        toastStore.show(response.data.message, "success");
      })
      .catch(function (error) {
        if (!mountedRef.current) return;
        setLoading(false);
        resetErrorsRef.current.push(handleAxiosError(error));
      });
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (emailOrSayRequired() === null) return;
    setLoading(true);

    axios
      .post(`/api/v1/residents/token`, {
        email: email,
        password: password,
      })
      .then(function (response) {
        if (!mountedRef.current) return;

        // The page is about to be replaced by a full load (below), so
        // the loader stays up and the Navigate branch in render is
        // switched off first. Without both, the re-render finds the
        // token cookie, mounts the calendar client-side, and its first
        // requests are cancelled by the reload a few ms later — WebKit
        // reports that as an uncaught error (#80).
        reloadingRef.current = true;
        Cookie.set("token", response.data.token, {
          expires: 7300,
        });
        Cookie.set("community_id", response.data.community_id, {
          expires: 7300,
        });
        // The Common House screen signs in here too, and its answer names
        // no resident. A cookie written from a missing value would hold
        // the text "undefined", and the calendar link would read that as
        // a resident id; one left by a resident's session would show the
        // screen as that resident, and a common_house cookie left by the
        // screen would show a resident's page as the screen. So each is
        // written when the answer has it, and removed when it does not.
        ["resident_id", "username", "common_house"].forEach(function (name) {
          if (response.data[name] === undefined) {
            Cookie.remove(name);
          } else {
            Cookie.set(name, response.data[name], { expires: 7300 });
          }
        });
        if (response.data.timezone) {
          Cookie.set("timezone", response.data.timezone, {
            expires: 7300,
          });
        }

        // The timezone cookie was just written (if present in the
        // response), so defaultFrom() picks up the fresh value here.
        // `from` is where PrivateRoute sent the visitor from, or today's
        // calendar.
        var { from } = location.state || { from: defaultFrom() };
        window.location.href = from.pathname;
      })
      .catch(function (error) {
        if (!mountedRef.current) return;
        setLoading(false);
        handleAxiosError(error);
      });
  }

  const { from } = location.state || { from: defaultFrom() };

  // Before the signed-in check below: the person who opens the link is
  // most often signed in.
  if (page === "confirmEmail") {
    return <ResidentsEmailConfirm />;
  }

  if (
    !reloadingRef.current &&
    typeof Cookie.get("token") !== "undefined" &&
    Cookie.get("token") !== "undefined"
  ) {
    return <Navigate to={from} replace />;
  }

  return (
    <div>
      <header className="flex space-between header">
        {/* An h1 in the size of an h2: the page's one top heading. */}
        <h1 className="pad-l-sm" style={styles.title}>
          Comeals
        </h1>
        {store.isOnline ? (
          <span className="online">ONLINE</span>
        ) : (
          <span className="offline">OFFLINE</span>
        )}
      </header>
      <div style={styles.box}>
        <br />
        <div>
          <form onSubmit={handleSubmit}>
            <fieldset className="login-box">
              <legend>Resident Login</legend>
              <label className="w-80" htmlFor="login-email">
                <input
                  id="login-email"
                  name="email"
                  type="email"
                  placeholder="Email"
                  autoCapitalize="none"
                  autoComplete="username"
                  disabled={loading}
                  aria-label="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              <br />
              <label className="w-80" htmlFor="login-password">
                <input
                  id="login-password"
                  name="password"
                  type="password"
                  placeholder="Password"
                  autoComplete="current-password"
                  disabled={loading}
                  aria-label="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
            </fieldset>

            <button
              className={loading ? "button-loader" : ""}
              type="submit"
              disabled={loading}
            >
              Submit
            </button>
          </form>
          <br />
          <button
            type="button"
            className="text-black button-link"
            disabled={loading}
            onClick={handleResetPassword}
          >
            Reset your password
          </button>
        </div>
      </div>
      <Modal
        isOpen={modalOpen}
        contentLabel="Reset Password"
        onRequestClose={handleCloseModal}
        // The form disables its field and Submit while its request is
        // out, which in Chrome moves focus to <body>, where Escape
        // does nothing (#152).
        contentRef={watchDialogFocus}
        style={{
          content: {
            backgroundColor: "var(--powder-blue)",
          },
        }}
      >
        {modalOpen && <ResidentsPasswordNew />}
      </Modal>
    </div>
  );
});

export default ResidentsLogin;
