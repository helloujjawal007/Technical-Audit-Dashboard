import { useSyncExternalStore } from "react";

export const EXPORT_UPGRADE_MESSAGE =
  "Downloads and exports (CSV, Excel, ZIP, TXT, and PDF reports) are available on Paid User, Admin, and Super Admin plans. You can still run audits and view complete results inside the dashboard.";

interface ExportAccessState {
  allowed: boolean;
  reason: string;
  isExpired: boolean;
  isGuest: boolean;
  promptOpen: boolean;
  promptMessage: string;
  onUpgrade: (() => void) | null;
}

let state: ExportAccessState = {
  allowed: false,
  reason: EXPORT_UPGRADE_MESSAGE,
  isExpired: false,
  isGuest: true,
  promptOpen: false,
  promptMessage: EXPORT_UPGRADE_MESSAGE,
  onUpgrade: null,
};

const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((fn) => fn());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ExportAccessState {
  return state;
}

export function setExportAccessState(next: {
  allowed: boolean;
  isExpired?: boolean;
  isGuest?: boolean;
  reason?: string;
  onUpgrade?: () => void;
}): void {
  const nextReason =
    next.reason ||
    (next.isExpired
      ? "Your subscription has expired. Renew your plan to download or export reports."
      : EXPORT_UPGRADE_MESSAGE);

  if (
    state.allowed === next.allowed &&
    state.isExpired === Boolean(next.isExpired) &&
    state.isGuest === Boolean(next.isGuest) &&
    state.reason === nextReason &&
    state.onUpgrade === (next.onUpgrade ?? state.onUpgrade)
  ) {
    return;
  }

  state = {
    ...state,
    allowed: next.allowed,
    isExpired: Boolean(next.isExpired),
    isGuest: Boolean(next.isGuest),
    reason: nextReason,
    onUpgrade: next.onUpgrade ?? state.onUpgrade,
    promptOpen: next.allowed ? false : state.promptOpen,
  };
  emit();
}

export function requestExportUpgrade(customMessage?: string): void {
  state = {
    ...state,
    promptOpen: true,
    promptMessage: customMessage || state.reason || EXPORT_UPGRADE_MESSAGE,
  };
  emit();
}

export function dismissExportPrompt(): void {
  if (!state.promptOpen) return;
  state = { ...state, promptOpen: false };
  emit();
}

/**
 * Centralized guard called by every download/export utility (CSV, Excel/XLSX, ZIP, TXT, PDF).
 * Returns false and opens the upgrade prompt when the active user is on Free/Guest/Expired.
 */
export function assertCanExport(customMessage?: string): boolean {
  if (state.allowed) return true;
  requestExportUpgrade(customMessage);
  return false;
}

export function canExportReports(): boolean {
  return state.allowed;
}

export function getExportUpgradeTooltip(): string {
  if (state.allowed) return "";
  return state.isExpired
    ? "Subscription expired — renew your plan to download or export reports"
    : "Upgrade to a Paid Plan to unlock CSV, Excel, ZIP, and PDF downloads";
}

export function useExportAccess() {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  return {
    canExport: snap.allowed,
    isExpired: snap.isExpired,
    isGuest: snap.isGuest,
    reason: snap.reason,
    promptOpen: snap.promptOpen,
    promptMessage: snap.promptMessage,
    tooltip: snap.allowed
      ? ""
      : snap.isExpired
      ? "Subscription expired — renew your plan to download or export reports"
      : "Upgrade to a Paid Plan to unlock CSV, Excel, ZIP, and PDF downloads",
    requestUpgrade: requestExportUpgrade,
    dismissPrompt: dismissExportPrompt,
    triggerUpgrade: () => {
      dismissExportPrompt();
      snap.onUpgrade?.();
    },
    guardExport: <T extends unknown[]>(fn: (...args: T) => void) => {
      return (...args: T) => {
        if (!assertCanExport()) return;
        fn(...args);
      };
    },
  };
}
