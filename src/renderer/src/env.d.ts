import type { PrepairApi } from "../../shared/ipc";

declare global {
  interface Window {
    /** Exposed by src/preload/index.ts. */
    readonly prepair: PrepairApi;
  }
}
