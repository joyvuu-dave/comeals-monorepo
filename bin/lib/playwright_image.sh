# shellcheck shell=bash
# Finds and pulls the Playwright Docker image that matches @playwright/test
# in package-lock.json. Source it, then call ensure_playwright_image:
#
#   . "${ROOT}/bin/lib/playwright_image.sh"
#   ensure_playwright_image "$ROOT"
#
# Sets IMAGE to the image name. Validates PLAYWRIGHT_PULL_MINUTES (default 5)
# through bin/playwright-pull before calling docker, so bad values stop once
# even when the image is local. Pulls only when the image is not already on
# the machine, because a pull asks the registry every time and fails without
# internet even when the image is local. When a pull is needed,
# bin/playwright-pull runs it with that time limit on every machine (#240,
# #346). A failed pull or a pull that ran out of time (124) is tried once
# more; bad arguments (2) or a stop by a signal (exit above 128, such as
# Ctrl-C) stops at once with no second try.

ensure_playwright_image() {
  local root="$1"
  local pull_minutes="${PLAYWRIGHT_PULL_MINUTES:-5}"
  "${root}/bin/playwright-pull" --check "$pull_minutes" || return $?

  local version
  version=$(node -p "require('${root}/package-lock.json').packages['node_modules/@playwright/test'].version")
  IMAGE="mcr.microsoft.com/playwright:v${version}-noble"

  if docker image inspect "$IMAGE" >/dev/null 2>&1; then
    echo "Playwright image ${IMAGE} is already on this machine."
    return 0
  fi

  # A pull that stops getting data would otherwise wait until the whole job
  # runs out of time. The pull takes about 30 seconds on a GitHub runner.
  # bin/playwright-pull sends TERM after the limit and KILL 30 seconds later,
  # using Node instead of the GNU timeout command (which a Mac may lack).
  # Retry once on a failed pull or timeout (124). Stop at once on bad
  # arguments (2) or when a signal ended the pull (exit code above 128).
  local try status
  echo "Pulling ${IMAGE}..."
  for try in 1 2; do
    status=0
    "${root}/bin/playwright-pull" "$pull_minutes" 30 "$IMAGE" || status=$?
    if [ "$status" -eq 0 ]; then
      return 0
    fi
    if [ "$status" -gt 128 ] || [ "$status" -eq 2 ]; then
      return "$status"
    fi
    echo "docker pull ${IMAGE} failed or ran out of time (${pull_minutes}m) on try ${try} of 2." >&2
  done

  echo "Could not pull ${IMAGE} after 2 tries." >&2
  return 1
}
