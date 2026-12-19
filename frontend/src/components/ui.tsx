import type { ReactNode } from "react";

const PATHS = {
  undo: "M3 7v6h6M21 17a9 9 0 0 0-15-6.7L3 13",
  plus: "M12 5v14M5 12h14",
  git: "M6 8.5v7M18 11.5c0 4-6 3-12 4",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  box: "M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8",
  warn: "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01",
  info: "M12 11v5M12 8h.01",
  check: "m5 12 5 5 9-10",
  chev: "m9 6 6 6-6 6",
  moon: "M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z",
  ext: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
      {name === "git" && (
        <>
          <circle cx="6" cy="6" r="2.5" />
          <circle cx="6" cy="18" r="2.5" />
          <circle cx="18" cy="9" r="2.5" />
        </>
      )}
      {name === "info" && <circle cx="12" cy="12" r="9" />}
    </svg>
  );
}

export const initials = (name: string) => name.slice(0, 2).toUpperCase();

export function Avatar({ name, small }: { name: string; small?: boolean }) {
  return (
    <span className={`avatar${small ? " sm" : ""}`} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export function Alert({ kind, title, children }: { kind: "warn" | "info" | "ok" | "danger"; title?: string; children: ReactNode }) {
  return (
    <div className={`alert ${kind}`} role={kind === "danger" ? "alert" : undefined}>
      <Icon name={kind === "ok" ? "check" : kind === "info" ? "info" : "warn"} />
      <div>
        {title && <b>{title}</b>}
        {children}
      </div>
    </div>
  );
}

export function Switch({ checked, onChange, label, children }: { checked: boolean; onChange: (v: boolean) => void; label: string; children?: ReactNode }) {
  return (
    <div className="toggle">
      <span className="switch">
        <input type="checkbox" role="switch" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span />
      </span>
      <div>
        <b>{label}</b>
        {children && <div className="sub">{children}</div>}
      </div>
    </div>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton" />
      ))}
    </div>
  );
}

/**
 * Full-screen loader for actions in progress. It blocks clicks so an action cannot be
 * triggered twice, and only becomes visible after a short delay so quick actions do not flash.
 */
export function BusyOverlay({ show, label }: { show: boolean; label: string }) {
  if (!show) return null;
  return (
    <div className="overlay" role="status" aria-live="polite">
      <div className="overlay-box">
        <span className="spinner" aria-hidden="true" />
        <span>{label}</span>
      </div>
    </div>
  );
}
