/* The smallest description of the global that assets/session.js installs.
   session.js is a classic script (it must run before the modules), so its surface reaches the
   modules through `window.GNSession` and has to be declared for the type checker. */
interface GNSessionStatus {
  page: string;
  auth: "pending" | "signed-in" | "guest" | "failed";
  data: Record<string, "pending" | "ready" | "failed">;
}

interface GNSessionGlobal {
  status: GNSessionStatus;
  onAuth(fn: (state: string) => void): void;
  setAuth(state: string): void;
  watchData(name: string, observer?: { stop?: () => void }, onTimeout?: () => void): unknown;
  markBoot(state: string, detail?: string): void;
  showError(title: string, body: string): void;
  actionsReady(): void;
  clearWatchdog(): void;
  WATCHDOG_MS: number;
}

declare var GNSession: GNSessionGlobal;
interface Window {
  GNSession?: GNSessionGlobal;
}
