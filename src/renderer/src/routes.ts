import type { Track } from "../../shared/view-models";

/**
 * Every page of the main pane, as history entries. Setup takes the whole window and hides both
 * sidebars. A running recall match is not a page: it covers the pane until it ends.
 */
export type Route =
  | { screen: "today" }
  | { screen: "ladder"; track?: Track }
  | { screen: "pair" }
  | { screen: "profile" }
  /** A subconcept's overview, or with item one of its rows open in the split view. */
  | { screen: "subconcept"; id: string; item?: string }
  /** The graded result of the last recall match. */
  | { screen: "result" }
  | { screen: "setup" };

export type Navigate = (route: Route) => void;

export type SidebarScreen = "today" | "ladder" | "pair" | "profile";

/** The sidebar entry a route belongs under, or null for setup. */
export function sidebarEntry(route: Route): SidebarScreen | null {
  switch (route.screen) {
    case "subconcept":
    case "result":
      return "ladder";
    case "setup":
      return null;
    default:
      return route.screen;
  }
}

/** True when two routes show the same page. */
export function sameRoute(a: Route, b: Route): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
