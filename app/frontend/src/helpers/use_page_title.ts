import { useEffect, useId } from "react";

interface TitleEntry {
  id: string;
  level: number;
  title: string;
}

// Active page title claims from mounted components. The highest level
// wins (breaking ties by most recent), so a modal overrides its page
// and a page overrides AppRoutes's fallback regardless of React's
// bottom-up effect order.
const entries: TitleEntry[] = [];

function syncTitle(): void {
  let best: TitleEntry | null = null;
  for (const entry of entries) {
    if (best === null || entry.level >= best.level) {
      best = entry;
    }
  }
  if (best !== null) {
    document.title = `${best.title} - Comeals`;
  }
}

export function usePageTitle(title: string | null, level = 0): void {
  const id = useId();
  useEffect(
    function () {
      if (title === null) return;
      entries.push({ id, level, title });
      syncTitle();
      return function () {
        const index = entries.findIndex((entry) => entry.id === id);
        entries.splice(index, 1);
        syncTitle();
      };
    },
    [id, level, title],
  );
}
