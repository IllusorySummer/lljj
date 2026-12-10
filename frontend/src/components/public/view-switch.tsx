"use client";

export type PublicView = "songs" | "calendar";

function PlaylistSolidIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="1.5em"
      height="1.5em"
      viewBox="0 0 24 24"
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="2" y="4.25" width="18" height="1.6" rx="0.8" />
      <rect x="2" y="10.25" width="14" height="1.6" rx="0.8" />
      <rect x="2" y="16.25" width="11" height="1.6" rx="0.8" />
      <rect x="19.6" y="10" width="2.6" height="1.4" rx="0.3" />
      <rect x="19.6" y="10" width="1.4" height="9.4" rx="0.3" />
      <circle cx="18.5" cy="18.5" r="2.05" />
    </svg>
  );
}

function CalendarSolidIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="1.5em"
      height="1.5em"
      viewBox="0 0 24 24"
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="6.25" y="1.25" width="1.5" height="5.4" rx="0.75" />
      <rect x="14.25" y="1.25" width="1.5" height="5.4" rx="0.75" />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M5 4.75H19c1.24 0 2.25 1.01 2.25 2.25v12c0 1.24-1.01 2.25-2.25 2.25H5A2.25 2.25 0 0 1 2.75 19V7c0-1.24 1.01-2.25 2.25-2.25Zm-1.05 6.1v1.4h16.1v-1.4H3.95Z"
      />
    </svg>
  );
}

export function ViewSwitch({
  view,
  onChange,
  calendarEnabled,
}: {
  view: PublicView;
  onChange: (view: PublicView) => void;
  calendarEnabled: boolean;
}) {
  if (!calendarEnabled) return null;

  return (
    <div className="view-switch" role="tablist" aria-label="内容切换">
      <button
        type="button"
        role="tab"
        className="view-switch-btn"
        data-active={view === "songs"}
        aria-selected={view === "songs"}
        aria-label="歌单"
        title="歌单"
        onClick={() => onChange("songs")}
      >
        <PlaylistSolidIcon className="view-switch-icon" />
      </button>
      <button
        type="button"
        role="tab"
        className="view-switch-btn"
        data-active={view === "calendar"}
        aria-selected={view === "calendar"}
        aria-label="日历"
        title="日历"
        onClick={() => onChange("calendar")}
      >
        <CalendarSolidIcon className="view-switch-icon" />
      </button>
    </div>
  );
}
