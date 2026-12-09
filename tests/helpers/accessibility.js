// Accessibility checks for the browser suite (challenge 32).
//
// expectAccessible(page) runs axe on the page as it is now and fails
// on any violation of WCAG 2.2 A and AA, and of axe's best-practice
// rules. The visual suite calls it before every screenshot, so every
// screen state it pictures is checked.
//
// walkWithTab(page) presses Tab from where the focus is until the
// focus comes back to the first stop, and records each stop. The
// keyboard spec (tests/e2e/keyboard.spec.js) uses it to check that
// every stop shows the focus ring and that nothing a mouse can click
// is left out.
const AxeBuilder = require("@axe-core/playwright").default;
const { expect } = require("@playwright/test");

const AXE_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22aa",
  "best-practice",
];

// One line per element that fails a rule, with axe's reason (for
// color contrast: the ratio and both colors), so the failure says what
// to fix without opening the report.
function describeViolations(violations) {
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => {
      const reason = [...node.any, ...node.all, ...node.none]
        .map((check) => check.message)
        .filter(Boolean)[0];
      return (
        `${violation.id} (${violation.impact}): ${violation.help} — ` +
        `${node.target.join(" ")}` +
        (reason ? ` — ${reason}` : "")
      );
    }),
  );
}

// toHaveScreenshot finishes every running CSS transition and
// animation before it takes the picture, and cancels the ones that
// never end (a spinner). axe must see the same screen: in the middle of
// a fade it would measure a color that is never shown at rest.
function settleAnimations() {
  for (const animation of window.document.getAnimations()) {
    const timing = animation.effect && animation.effect.getComputedTiming();
    if (timing && timing.endTime === Infinity) continue;
    animation.finish();
  }
}

// css-orientation-lock is tagged experimental in axe-core, so the tags
// above do not include it. Enable it by name before withTags() because
// AxeBuilder#options() replaces any options set earlier.
const AXE_EXTRA_RULES = {
  "css-orientation-lock": { enabled: true },
};

async function expectAccessible(page) {
  await page.evaluate(settleAnimations);
  const result = await new AxeBuilder({ page })
    .options({ rules: AXE_EXTRA_RULES })
    .withTags(AXE_TAGS)
    .analyze();
  expect(
    describeViolations(result.violations),
    "axe found accessibility violations on this screen",
  ).toEqual([]);
}

// Animations would make the focus ring's width read as a value between
// 0 and its end value for 0.1s after each Tab. Also hide the focus ring
// cleanly while walkWithTab takes the "without ring" picture of a stop.
async function stopTransitions(page) {
  const sel = "[data-hide-focus-ring]".repeat(6);
  await page.addStyleTag({
    content: [
      "*, *::before, *::after { transition: none !important; }",
      `${sel}, ${sel}::before, ${sel}::after { outline: none !important; }`,
    ].join("\n"),
  });
}

// Facts about the element that has the focus, read in the page. The
// element is marked with data-tab-stop, so the walk knows when the
// focus comes back to an element it has seen, and missedByTab can tell
// which elements the walk reached.
//
// Checks that the element carrying the focus ring is visible, not
// clipped away, inside what its clipping parents show, and has a CSS
// outline at least 2px wide. Also returns the viewport clip around it
// so walkWithTab can check that pixels of the ring are really drawn.
function readFocus(index) {
  const el = window.document.activeElement;
  if (!el || el === window.document.body) return { none: true };
  if (el.hasAttribute("data-tab-stop")) return { seenBefore: true };
  el.setAttribute("data-tab-stop", String(index));

  // Some controls draw their focus ring on a visible neighbor or
  // wrapper instead of the focused element itself:
  // - A calendar entry draws its ring on .rbc-event because the text
  //   box inside it clips overflow (styles.css).
  // - A switch hides its checkbox and draws its ring on label::before.
  // - An Extras checkbox (pretty-checkbox) hides its input with
  //   opacity: 0 and draws its ring on .state label::before.
  let host = el;
  let pseudo = null;
  const rbcEvent = el.closest(".rbc-event");
  const pretty = el.closest(".pretty");
  if (rbcEvent) {
    host = rbcEvent;
  } else if (el.matches(".switch input")) {
    const label = (el.labels && el.labels[0]) || el.nextElementSibling;
    if (label) {
      host = label;
      pseudo = "::before";
    }
  } else if (pretty) {
    const label = pretty.querySelector(".state label");
    if (label) {
      host = label;
      pseudo = "::before";
    }
  }

  for (const prev of window.document.querySelectorAll("[data-ring-host]")) {
    prev.removeAttribute("data-ring-host");
  }
  host.setAttribute("data-ring-host", "1");

  const ringStyle = window.getComputedStyle(host, pseudo);
  const outlineWidth = parseFloat(ringStyle.outlineWidth) || 0;
  const outlineOffset = parseFloat(ringStyle.outlineOffset) || 0;
  const hasOutline =
    ringStyle.outlineStyle !== "none" &&
    outlineWidth >= 2 &&
    ringStyle.outlineColor !== "transparent" &&
    !/^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)$/.test(ringStyle.outlineColor);

  const visible = host.checkVisibility({
    opacityProperty: true,
    visibilityProperty: true,
  });

  let clippedSelf = false;
  for (
    let node = host;
    node && node !== window.document.documentElement;
    node = node.parentElement
  ) {
    const s = window.getComputedStyle(node);
    if (s.clipPath !== "none" || s.clip === "rect(0px, 0px, 0px, 0px)") {
      clippedSelf = true;
      break;
    }
  }
  if (
    pseudo &&
    (ringStyle.clipPath !== "none" ||
      ringStyle.clip === "rect(0px, 0px, 0px, 0px)" ||
      parseFloat(ringStyle.opacity) === 0 ||
      ringStyle.visibility === "hidden")
  ) {
    clippedSelf = true;
  }

  const rect = host.getBoundingClientRect();
  const boxWidth = pseudo
    ? parseFloat(ringStyle.width) || rect.width
    : rect.width;
  const boxHeight = pseudo
    ? parseFloat(ringStyle.height) || rect.height
    : rect.height;
  const largeEnough = boxWidth >= 4 && boxHeight >= 4;

  // The part of host that its clipping parents leave visible.
  let vLeft = rect.left;
  let vTop = rect.top;
  let vRight = rect.right;
  let vBottom = rect.bottom;
  for (let p = host.parentElement; p; p = p.parentElement) {
    const s = window.getComputedStyle(p);
    if (s.overflowX !== "visible" || s.overflowY !== "visible") {
      const c = p.getBoundingClientRect();
      vLeft = Math.max(vLeft, c.left);
      vTop = Math.max(vTop, c.top);
      vRight = Math.min(vRight, c.right);
      vBottom = Math.min(vBottom, c.bottom);
    }
  }
  const insideParents = vRight - vLeft >= 4 && vBottom - vTop >= 4;

  const styleOk =
    hasOutline && visible && !clippedSelf && largeEnough && insideParents;

  // Clip box around the control and its outline, clamped to the
  // viewport, so walkWithTab can compare pixels with and without the
  // outline.
  const pad = Math.ceil(Math.max(outlineOffset, 0) + outlineWidth + 6);
  const frame = pretty ? pretty.getBoundingClientRect() : rect;
  const x = Math.max(0, Math.floor(frame.left - pad));
  const y = Math.max(0, Math.floor(frame.top - pad));
  const right = Math.min(window.innerWidth, Math.ceil(frame.right + pad));
  const bottom = Math.min(window.innerHeight, Math.ceil(frame.bottom + pad));
  const clip =
    right - x > 0 && bottom - y > 0
      ? { x, y, width: right - x, height: bottom - y }
      : null;

  return {
    tag: el.tagName.toLowerCase(),
    name: (
      el.getAttribute("aria-label") ||
      el.textContent ||
      el.getAttribute("placeholder") ||
      el.getAttribute("type") ||
      ""
    )
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 60),
    ring: styleOk,
    clip,
  };
}

// Count pixels that changed noticeably between two PNG screenshots of
// the same clip, decoded in the browser's canvas so no PNG library is
// needed.
async function countChangedPixels(page, beforeBase64, afterBase64) {
  return page.evaluate(
    async ([aB64, bB64]) => {
      async function toImageData(b64) {
        const bytes = window.Uint8Array.from(window.atob(b64), (c) =>
          c.charCodeAt(0),
        );
        const bitmap = await window.createImageBitmap(
          new window.Blob([bytes], { type: "image/png" }),
        );
        const canvas = window.document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      }
      const a = await toImageData(aB64);
      const b = await toImageData(bB64);
      let changed = 0;
      for (let i = 0; i < a.length; i += 4) {
        const diff =
          Math.abs(a[i] - b[i]) +
          Math.abs(a[i + 1] - b[i + 1]) +
          Math.abs(a[i + 2] - b[i + 2]);
        if (diff > 60) changed++;
      }
      return changed;
    },
    [beforeBase64, afterBase64],
  );
}

// The key that moves to the next control. Safari, by default, stops
// on text fields only when Tab is pressed, and on every control when
// Option+Tab is (or when "Press Tab to highlight each item" is on in
// its settings). WebKit here works the same way, so under WebKit the
// tests press Option+Tab, as a keyboard user on a Mac does.
function nextKey(page) {
  return page.context().browser().browserType().name() === "webkit"
    ? "Alt+Tab"
    : "Tab";
}

async function walkWithTab(page, { maxPresses = 250 } = {}) {
  const key = nextKey(page);
  const stops = [];
  for (let i = 0; i < maxPresses; i++) {
    await page.keyboard.press(key);
    const stop = await page.evaluate(readFocus, i);
    if (stop.seenBefore) return stops;
    if (stop.none) continue;
    let ring = stop.ring;
    if (ring && stop.clip) {
      const withRing = await page.screenshot({
        clip: stop.clip,
        caret: "hide",
      });
      await page.evaluate(() => {
        const host = window.document.querySelector("[data-ring-host]");
        if (host) host.setAttribute("data-hide-focus-ring", "1");
      });
      const withoutRing = await page.screenshot({
        clip: stop.clip,
        caret: "hide",
      });
      await page.evaluate(() => {
        const host = window.document.querySelector("[data-ring-host]");
        if (host) host.removeAttribute("data-hide-focus-ring");
      });
      if (withRing.equals(withoutRing)) {
        ring = false;
      } else {
        const changed = await countChangedPixels(
          page,
          withRing.toString("base64"),
          withoutRing.toString("base64"),
        );
        if (changed < 20) ring = false;
      }
    } else if (ring && !stop.clip) {
      ring = false;
    }
    stops.push({ tag: stop.tag, name: stop.name, ring });
  }
  throw new Error(
    `the focus did not come back to the first stop in ${maxPresses} presses of Tab`,
  );
}

// Elements a mouse user can click that the walk did not reach: shown,
// not disabled, with a pointer cursor, inside `scope`, and neither
// marked themselves nor holding or held by a marked element. The
// pointer cursor is how this app shows that something takes a click
// (a name cell, a calendar entry), so it finds a clickable element
// that is not a button or a link, which a list of tag names would not.
async function missedByTab(page, scope = "body") {
  return page.evaluate((scopeSelector) => {
    const root = window.document.querySelector(scopeSelector);
    const missed = [];
    for (const el of root.querySelectorAll("*")) {
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      if (el.closest("[disabled], [aria-hidden='true'], [inert]")) continue;
      if (window.getComputedStyle(el).cursor !== "pointer") continue;
      if (el.closest("[data-tab-stop]")) continue;
      if (el.querySelector("[data-tab-stop]")) continue;
      // A label works through its control: it is reached when its
      // control is.
      const control = el.tagName === "LABEL" ? el.control : el;
      if (control && control.hasAttribute("data-tab-stop")) continue;
      // Tab stops on one radio button of a group; the arrow keys move
      // to the others. So a radio button is reached when one of its
      // group is.
      if (control && control.type === "radio" && control.name) {
        const group = window.document.querySelectorAll(
          `input[type="radio"][name="${window.CSS.escape(control.name)}"]`,
        );
        if ([...group].some((r) => r.hasAttribute("data-tab-stop"))) {
          continue;
        }
      }
      // Only the outermost of a clickable group is reported.
      const parent = el.parentElement;
      if (parent && window.getComputedStyle(parent).cursor === "pointer")
        continue;
      missed.push(
        el.tagName.toLowerCase() +
          (el.id ? "#" + el.id : "") +
          (el.getAttribute("aria-label")
            ? `[aria-label="${el.getAttribute("aria-label")}"]`
            : "") +
          (el.className && typeof el.className === "string"
            ? "." + el.className.trim().split(/\s+/).join(".")
            : "") +
          ` "${el.textContent.trim().slice(0, 40)}"`,
      );
    }
    return missed;
  }, scope);
}

// Layout faults that large text causes, inside `scope`: two controls
// drawn on top of each other (a tap meant for one hits the other), and
// text that a box with hidden overflow cuts off, hides in a box that
// scrolls up and down by itself, or spills out of a button, link,
// label, heading or header bar. Two controls overlap only where both
// can be seen: a box that clips or scrolls hides what is outside it. A select is left out:
// it shows one option and hides the rest on purpose. So is text hidden
// for everyone but a screen reader (.visually-hidden).
// Runs in the page, so it uses nothing from this file. The iOS
// Safari check (tests/ios/check.mjs) sends its source to the simulator.
function findLayoutProblems(scopeSelector) {
  const root = window.document.querySelector(scopeSelector);
  const shown = (el) =>
    el.checkVisibility({ visibilityProperty: true }) &&
    !el.closest(".visually-hidden, [aria-hidden='true'], [inert]");
  const name = (el) =>
    (el.getAttribute("aria-label") || el.textContent || el.tagName)
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 40);

  // The part of an element that can be seen: its box, less what a box
  // around it that clips or scrolls its content hides.
  const visibleRect = (el) => {
    const r = el.getBoundingClientRect();
    let { left, top, right, bottom } = r;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const style = window.getComputedStyle(p);
      if (style.overflowX !== "visible" || style.overflowY !== "visible") {
        const c = p.getBoundingClientRect();
        left = Math.max(left, c.left);
        top = Math.max(top, c.top);
        right = Math.min(right, c.right);
        bottom = Math.min(bottom, c.bottom);
      }
    }
    return { left, top, right, bottom };
  };

  const controls = [
    ...root.querySelectorAll(
      "button, a[href], input, select, textarea, [role='button']",
    ),
  ]
    .filter(shown)
    .map((el) => [el, visibleRect(el)])
    .filter(([, r]) => r.right - r.left > 0 && r.bottom - r.top > 0);
  // The nearest box that stays put while the page scrolls (the
  // sticky row of form buttons). Fields scroll under it by design, so
  // a control inside one and a control outside it may overlap.
  const pinnedBox = (el) => {
    for (let p = el; p; p = p.parentElement) {
      const position = window.getComputedStyle(p).position;
      if (position === "sticky" || position === "fixed") return p;
    }
    return null;
  };
  const overlaps = [];
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const [a, ra] = controls[i];
      const [b, rb] = controls[j];
      if (a.contains(b) || b.contains(a)) continue;
      if (pinnedBox(a) !== pinnedBox(b)) continue;
      // A label's control sits inside or beside it; a switch draws
      // its input under its own button.
      if (a.closest("label") && a.closest("label") === b.closest("label"))
        continue;
      const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (w > 1 && h > 1) {
        overlaps.push(`"${name(a)}" overlaps "${name(b)}"`);
      }
    }
  }

  const cut = [];
  for (const el of root.querySelectorAll("*")) {
    if (el.tagName === "SELECT" || el.closest("select")) continue;
    if (!shown(el) || !el.textContent.trim()) continue;
    const style = window.getComputedStyle(el);
    const hides = (v) => v === "hidden" || v === "clip";
    const scrolls = (v) => v === "auto" || v === "scroll";
    if (
      (hides(style.overflowX) && el.scrollWidth > el.clientWidth + 1) ||
      (hides(style.overflowY) && el.scrollHeight > el.clientHeight + 1)
    ) {
      cut.push(`text cut off: "${name(el)}"`);
    } else if (
      scrolls(style.overflowY) &&
      el.scrollHeight > el.clientHeight + 1 &&
      el !== window.document.scrollingElement &&
      !el.closest("[role='dialog']")
    ) {
      // A part of the page that scrolls up and down by itself. A phone
      // shows no scroll bar, so nothing tells a person that more is
      // hidden in it (a calendar week with more entries than fit). A
      // form in a dialog may scroll: its own title and buttons stay.
      cut.push(`text hidden in a box that scrolls by itself: "${name(el)}"`);
    } else if (
      !hides(style.overflowY) &&
      (el.matches(
        "button, a[href], [role='button'], label, h1, h2, h3, h4, h5, h6",
      ) ||
        el.classList.contains("header")) &&
      el.scrollHeight > el.clientHeight + 2 &&
      el.clientHeight > 0
    ) {
      // A box whose text is taller than the box itself: the text is
      // drawn over whatever comes next (a fixed height or a line
      // height in pixels that did not grow with the text).
      cut.push(`text spills out of its box: "${name(el)}"`);
    }
  }
  return [...overlaps, ...cut];
}

async function layoutProblems(page, scope = "body") {
  return page.evaluate(findLayoutProblems, scope);
}

module.exports = {
  AXE_TAGS,
  AXE_EXTRA_RULES,
  findLayoutProblems,
  layoutProblems,
  expectAccessible,
  nextKey,
  stopTransitions,
  walkWithTab,
  missedByTab,
};
