// react-modal has no TypeScript types. watch_dialog_focus.ts calls its
// tabbable helper directly so Tab from a focused dialog picks the same
// first control that react-modal's scopeTab uses.
declare module "react-modal/lib/helpers/tabbable" {
  export default function findTabbableDescendants(
    element: HTMLElement,
  ): HTMLElement[];
}
