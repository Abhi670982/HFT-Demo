"use client";

import { Briefcase, ExternalLink, Radar, UserRound } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { RadarHr, RadarHrsResponse } from "@/lib/radar/radarHrs";
import type { RadarBatch, RadarJob } from "@/lib/radar/radarJobs";
import { cn } from "@/lib/utils";

// The dashboard's Opportunities and Recruiters tabs: the first few items of the live Job Radar
// snapshots (GET /api/radar/jobs, /api/radar/hrs), no sample data. The radar's session cookie is the
// credential; without it the tab says how to open Job Radar instead.

const SHOW = 6;

type State<T> =
  | { phase: "loading" }
  | { phase: "signed_out" }
  | { phase: "error" }
  | { phase: "ready"; items: T[]; total: number };

function useFirstSlice<T>(kind: "jobs" | "hrs", pick: (body: unknown) => { items: T[]; total: number }): State<T> {
  const [state, setState] = useState<State<T>>({ phase: "loading" });
  useEffect(() => {
    const ctrl = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/radar/${kind}?offset=0&limit=250`, { signal: ctrl.signal, cache: "no-store", credentials: "same-origin" });
        if (res.status === 401) return setState({ phase: "signed_out" });
        if (!res.ok) return setState({ phase: "error" });
        const { items, total } = pick(await res.json());
        setState({ phase: "ready", items: items.slice(0, SHOW), total });
      } catch {
        if (!ctrl.signal.aborted) setState({ phase: "error" });
      }
    })();
    return () => ctrl.abort();
    // `pick` is a module-level function per kind.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
  return state;
}

const pickJobs = (b: unknown) => {
  const r = b as RadarBatch;
  return { items: r.jobs ?? [], total: r.totalMapped ?? 0 };
};
const pickHrs = (b: unknown) => {
  const r = b as RadarHrsResponse;
  return r.enabled ? { items: r.hrs ?? [], total: r.totalMapped ?? 0 } : { items: [] as RadarHr[], total: 0 };
};

function Row({ icon: IconC, title, meta, chip, href }: { icon: typeof Briefcase; title: string; meta: string; chip: string; href?: string }) {
  const body = (
    <>
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-pastel-blue">
        <IconC className="size-5 text-icon-blue opacity-80" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-bold text-ink-900 dark:text-white">{title}</p>
        <p className="truncate text-[13px] text-ink-500 dark:text-dark-text-muted">{meta}</p>
      </div>
      <span className="flex items-center gap-1 rounded-full bg-pastel-mint px-3 py-1.5 text-[11px] font-bold text-icon-teal">
        {chip}
        {href ? <ExternalLink className="size-3" aria-hidden="true" /> : null}
      </span>
    </>
  );
  const cls = "group flex flex-wrap items-center gap-4 rounded-card border border-line dark:border-dark-line bg-surface dark:bg-dark-surface p-5 shadow-soft transition-all duration-300 hover:-translate-y-0.5 hover:border-brand-200 hover:shadow-card sm:p-6";
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>{body}</a>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-card border border-dashed border-line dark:border-dark-line-strong bg-surface dark:bg-dark-surface/60 p-6 text-center text-sm leading-relaxed text-ink-500 dark:text-dark-text-muted">
      {children}
    </div>
  );
}

function Shell<T>({ state, noun, render }: { state: State<T>; noun: string; render: (item: T) => React.ReactNode }) {
  if (state.phase === "loading") {
    return (
      <div className="grid gap-4" aria-busy="true">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="h-[84px] animate-pulse rounded-card border border-line dark:border-dark-line bg-surface dark:bg-dark-surface" />
        ))}
      </div>
    );
  }
  if (state.phase === "signed_out") {
    return (
      <Notice>
        Live {noun} come from Job Radar. Open Job Radar from your HFT dashboard to sign in, then come back here.
      </Notice>
    );
  }
  if (state.phase === "error") return <Notice>Couldn&apos;t load live {noun} right now. Try again in a minute.</Notice>;
  if (!state.items.length) return <Notice>No live {noun} on the radar yet.</Notice>;
  return (
    <div className="grid gap-4">
      {state.items.map(render)}
      <Link
        href="/radar"
        className={cn("flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold text-brand-600 hover:underline")}
      >
        <Radar className="size-4" aria-hidden="true" /> See all {noun} on Job Radar
      </Link>
    </div>
  );
}

function JobsList() {
  const state = useFirstSlice<RadarJob>("jobs", pickJobs);
  return (
    <Shell
      state={state}
      noun="jobs"
      render={(j) => (
        <Row key={j.id} icon={Briefcase} title={`${j.role} — ${j.company}`} meta={`${j.cityName}${j.postedAt ? ` · posted ${j.postedAt}` : ""}`} chip="Apply" href={j.applyUrl} />
      )}
    />
  );
}

function HrsList() {
  const state = useFirstSlice<RadarHr>("hrs", pickHrs);
  return (
    <Shell
      state={state}
      noun="recruiters"
      render={(h) => (
        <Row
          key={h.id}
          icon={UserRound}
          title={`${h.name}${h.title ? ` — ${h.title}` : ""}`}
          meta={`${h.company} · ${h.cityName}${h.openRolesCount ? ` · ${h.openRolesCount} open role${h.openRolesCount === 1 ? "" : "s"}` : ""}`}
          chip="LinkedIn"
          href={h.linkedinUrl}
        />
      )}
    />
  );
}

export default function LiveRadarList({ kind }: { kind: "jobs" | "hrs" }) {
  return kind === "jobs" ? <JobsList /> : <HrsList />;
}
