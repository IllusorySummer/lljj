export function BiliIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="1.1em"
      height="1.1em"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M7.5 3.5 10 6.5M16.5 3.5 14 6.5" />
      <rect x="3" y="6.5" width="18" height="13" rx="3.5" />
      <path d="M8.5 11.5v3M15.5 11.5v3" />
    </svg>
  );
}
