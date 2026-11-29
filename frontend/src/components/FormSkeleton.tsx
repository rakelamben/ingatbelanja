export function FormSkeleton({ label = "Memuat formulir…" }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className="flex flex-col gap-4 py-2 animate-pulse motion-reduce:animate-none"
    >
      <div className="bg-white rounded-lg p-4 flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <div className="h-12 rounded-md bg-olive-200/80" />
          <div className="h-12 rounded-md bg-olive-200/80" />
        </div>
        <div className="h-12 rounded-md bg-olive-200/80" />
      </div>

      <div className="bg-white rounded-lg p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <div className="h-5 w-40 rounded bg-olive-200/80" />
          <div className="h-9 w-28 rounded-md bg-olive-200/80" />
        </div>
        <div className="h-24 rounded-md bg-olive-200/60" />
        <div className="h-24 rounded-md bg-olive-200/60" />
      </div>

      <span className="sr-only">{label}</span>
    </div>
  );
}
