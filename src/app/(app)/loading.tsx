// Shown instantly while a page loads (or compiles, in dev), so navigation never feels ignored.
export default function Loading() {
  return (
    <div className="h-full animate-pulse px-8 py-8">
      <div className="mx-auto max-w-4xl">
        <div className="mb-2 h-7 w-40 rounded-lg bg-surface-2" />
        <div className="mb-8 h-4 w-64 rounded-lg bg-surface-2" />
        <div className="space-y-3 rounded-2xl border bg-surface p-5">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center gap-4">
              <div className="h-10 w-10 rounded-full bg-surface-2" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-1/3 rounded bg-surface-2" />
                <div className="h-3 w-1/2 rounded bg-surface-2" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
