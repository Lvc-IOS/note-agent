interface EmptyStateProps {
  title: string;
  text: string;
  filtered?: boolean;
}

export function EmptyState({ title, text }: EmptyStateProps) {
  return (
    <div className="empty">
      <svg
        className="empty__art"
        viewBox="0 0 48 48"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M14 7h15l6 6v24a3 3 0 0 1-3 3H14a3 3 0 0 1-3-3V10a3 3 0 0 1 3-3z" />
        <path d="M29 7v6h6" />
        <path d="M19 18h10" />
        <path d="M16 23l8-8 8 8" stroke="var(--accent)" />
      </svg>
      <h2 className="empty__title">{title}</h2>
      <p className="empty__text">{text}</p>
    </div>
  );
}
