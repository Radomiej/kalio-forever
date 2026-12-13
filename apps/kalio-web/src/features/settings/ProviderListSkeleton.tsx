/** Placeholder rows shown while credentials load, so the list does not jump when data arrives. */
export function ProviderListSkeleton() {
  return (
    <div className="flex flex-col gap-2" role="status" aria-label="Loading providers" data-testid="provider-list-skeleton">
      {[0, 1].map((row) => (
        <div key={row} className="flex items-center gap-3 rounded-lg border border-base-300 bg-base-200/50 px-4 py-3">
          <div className="skeleton h-8 w-8 shrink-0 rounded-md" />
          <div className="skeleton h-4 w-20" />
          <div className="skeleton h-4 flex-1 max-w-48" />
          <div className="skeleton h-4 w-24 ml-auto" />
        </div>
      ))}
      <span className="sr-only">Loading credentials...</span>
    </div>
  );
}
