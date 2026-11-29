export function AnalyticsSkeleton({ label = "Memuat ringkasan laporan bulanan…" }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className="flex flex-col gap-4 animate-pulse motion-reduce:animate-none"
    >
      <div className="bg-white rounded-xl p-5 border border-black/5 flex flex-col items-center gap-4">
        <div className="self-start h-5 w-36 rounded bg-olive-200" />
        <div className="h-[240px] w-[240px] rounded-full border-[28px] border-olive-200/80" />
        <div className="w-full space-y-2.5">
          <div className="h-5 w-full rounded bg-olive-200/70" />
          <div className="h-5 w-5/6 rounded bg-olive-200/70" />
          <div className="h-5 w-4/6 rounded bg-olive-200/70" />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white rounded-xl p-4 border border-black/5 h-24" />
        <div className="bg-white rounded-xl p-4 border border-black/5 h-24" />
        <div className="bg-white rounded-xl p-4 border border-black/5 h-24" />
      </div>

      <div className="bg-white rounded-xl p-4 border border-black/5">
        <div className="h-5 w-40 rounded bg-olive-200 mb-3" />
        <div className="h-[150px] w-full rounded-lg bg-olive-200/60" />
      </div>

      <span className="sr-only">{label}</span>
    </div>
  );
}
