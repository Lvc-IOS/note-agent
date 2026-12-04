export function NoteListSkeleton() {
  return (
    <div className="skeleton" aria-busy="true" aria-live="polite">
      {Array.from({ length: 4 }).map((_, index) => (
        <div className="skeleton--card" key={index} />
      ))}
    </div>
  );
}
