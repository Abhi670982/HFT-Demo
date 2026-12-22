"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { toast } from "sonner";
import Icon from "./Icon";
import {
  MODE_LABEL, companyBadge, hrItem, itemLabel, jobItem, postedLabel,
  type EntityFilter, type HrItem, type JobItem, type ModeFilter, type RadarItem, type RevealState,
} from "./radarData";
import type { MapTheme } from "./RadarMap";
import { HrAvatar, HrEmail, HrLinkedIn } from "./RadarHrBits";
import { CompanyLogo } from "./RadarLogo";
import { takeOver } from "./takeover";
import { syncText, useRadarHrs, useRadarJobs } from "./useRadarJobs";

// Job Radar, client side: a filter bar, the map with its HUD, and the Radar Feed drawer on the
// right, over the REAL jobs of the shared snapshot (./useRadarJobs walks it in 250-job slices) and,
// the shared recruiter snapshot (same walk; emails masked). Both come from /api/radar/*.
// Every filter (All | Jobs | HRs, city, work mode, search, view) runs here in memory: changing one
// never calls the server. Apply opens the job's own link in a new tab. "Show email" asks the server
// for that ONE recruiter's address (rate limited, audited) and swaps it in with a Copy button.
//
// The map is the ONLY place leaflet loads, through next/dynamic with ssr:false, so this route's
// First Load JS carries a chunk reference and nothing else. On entry the page goes dark (the site's
// html.dark class); on the way out the visitor's saved hft-theme comes back (./takeover).
const RadarMap = dynamic(() => import("./RadarMap"), {
  ssr: false,
  loading: () => (
    <div className="radar-map radar-map-loading" role="status">
      <span>Loading map…</span>
    </div>
  ),
});

function subscribePhone(onChange: () => void) {
  const mq = window.matchMedia(MOBILE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
const readPhone = () => window.matchMedia(MOBILE_QUERY).matches;

function subscribeTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}
/** The site's theme: html.dark (the navbar's ThemeToggle flips it and saves hft-theme). */
function readTheme(): MapTheme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

type View = "map" | "grid" | "list";
/** auto = CSS decides (open from 768px, closed below); open/closed = the client chose. */
type Feed = "auto" | "open" | "closed";
const MOBILE_QUERY = "(max-width: 767px)";
const MODES: ModeFilter[] = ["ALL", "hybrid", "remote", "onsite"];
const HR_OFF = "Recruiters are not on your radar yet";
const ENTITIES: [EntityFilter, string][] = [["all", "All"], ["job", "Jobs"], ["hr", "HRs"]];
/** Cards rendered at once in the feed and grid; "Show more" adds this many again. */
const PAGE = 60;

function CompanyBadge({ company, logoDomain, small = false }: { company: string; logoDomain?: string; small?: boolean }) {
  const co = companyBadge(company);
  return (
    <CompanyLogo domain={logoDomain} small={small}>
      <span className="radar-co" style={{ ["--radar-hue" as string]: String(co.hue) }} aria-hidden="true">
        {co.short}
      </span>
    </CompanyLogo>
  );
}

function ApplyLink({ job, className = "" }: { job: JobItem; className?: string }) {
  return (
    <a className={`radar-btn is-primary ${className}`} href={job.applyUrl} target="_blank" rel="noopener noreferrer" aria-label={`Apply: ${itemLabel(job)} (opens a new tab)`}>
      Apply <Icon name="external" size={12} />
    </a>
  );
}

function RadarCard({ item, highlighted, rv, onSelect, onDismiss }: { item: RadarItem; highlighted: boolean; rv: RevealState; onSelect: (i: RadarItem) => void; onDismiss: (key: string) => void }) {
  const label = itemLabel(item);
  if (item.kind === "hr") {
    return (
      <article className={`radar-card is-hr${highlighted ? " is-on" : ""}`}>
        <button type="button" className="radar-card-main" onClick={() => onSelect(item)} aria-label={`Show on map: ${label}`}>
          <CompanyLogo domain={item.logoDomain} round>
            <HrAvatar name={item.name} />
          </CompanyLogo>
          <span className="radar-card-body">
            <span className="radar-card-title">
              <span className="radar-card-name">{item.name}</span>
              <span className="radar-tag is-hr">HR</span>
            </span>
            <span className="radar-card-sub">
              {item.title ? `${item.title} • ` : ""}{item.company} • <span className="radar-card-city">{item.cityName}</span>
            </span>
          </span>
        </button>
        <div className="radar-card-foot is-hr">
          <HrEmail hr={item} rv={rv} />
          <HrLinkedIn hr={item} />
        </div>
        <button type="button" className="radar-x radar-card-x" onClick={() => onDismiss(item.key)} aria-label={`Hide ${label}`} title="Dismiss card">
          <Icon name="x" size={14} />
        </button>
      </article>
    );
  }
  const posted = postedLabel(item.postedAt);
  return (
    <article className={`radar-card${highlighted ? " is-on" : ""}`}>
      <button type="button" className="radar-card-main" onClick={() => onSelect(item)} aria-label={`Show on map: ${label}`}>
        <CompanyBadge company={item.company} logoDomain={item.logoDomain} />
        <span className="radar-card-body">
          <span className="radar-card-title">
            <span className="radar-card-name">{item.role}</span>
          </span>
          <span className="radar-card-sub">
            {item.company} • <span className="radar-card-city">{item.cityName}</span>
          </span>
        </span>
      </button>
      <div className="radar-card-foot">
        {item.workMode ? <span className="radar-chip">{MODE_LABEL[item.workMode]}</span> : null}
        {posted ? <span className="radar-chip tnum">{posted}</span> : null}
        <ApplyLink job={item} className="radar-card-act" />
      </div>
      <button type="button" className="radar-x radar-card-x" onClick={() => onDismiss(item.key)} aria-label={`Hide ${label}`} title="Dismiss card">
        <Icon name="x" size={14} />
      </button>
    </article>
  );
}

function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
}

function CityOptions({ cities, allLabel }: { cities: { id: string; name: string; count: number }[]; allLabel: string }) {
  return (
    <>
      <option value="ALL">{allLabel}</option>
      {cities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </>
  );
}

function EntitySwitch({ entity, setEntity, hrsOn, className }: { entity: EntityFilter; setEntity: (v: EntityFilter) => void; hrsOn: boolean; className: string }) {
  return (
    <>
      {ENTITIES.map(([v, l]) => {
        const off = v !== "job" && !hrsOn;
        const on = hrsOn ? entity === v : v === "job";
        return (
          <button key={v} type="button" className={`${className}${on ? " is-on" : ""}`} aria-pressed={on} disabled={off} title={off ? HR_OFF : undefined} onClick={() => setEntity(v)}>
            {l}
          </button>
        );
      })}
    </>
  );
}

function FiltersSheet({
  cities, entity, setEntity, hrsOn, city, setCity, mode, setMode, query, setQuery, quickTags, onResetAll, onClose,
}: {
  cities: { id: string; name: string; count: number }[];
  entity: EntityFilter;
  setEntity: (v: EntityFilter) => void;
  hrsOn: boolean;
  city: string;
  setCity: (v: string) => void;
  mode: ModeFilter;
  setMode: (v: ModeFilter) => void;
  query: string;
  setQuery: (v: string) => void;
  quickTags: string[];
  onResetAll: () => void;
  onClose: () => void;
}) {
  useEscape(onClose);
  return (
    <div className="radar-modal-back is-sheet" onClick={onClose}>
      <div className="radar-modal radar-filters" role="dialog" aria-modal="true" aria-labelledby="radar-filters-t" onClick={(e) => e.stopPropagation()}>
        <div className="radar-modal-head is-row">
          <h2 id="radar-filters-t"><Icon name="funnel" size={16} /> All radar filters</h2>
          <button type="button" className="radar-x" onClick={onClose} aria-label="Close filters">
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="radar-modal-body">
          <section>
            <h3>Show on radar</h3>
            <div className="radar-opts is-3">
              <EntitySwitch entity={entity} setEntity={setEntity} hrsOn={hrsOn} className="radar-opt" />
            </div>
          </section>
          <section>
            <h3><label htmlFor="radar-filter-city">City / hub</label></h3>
            <select id="radar-filter-city" className="radar-select is-full" value={city} onChange={(e) => setCity(e.target.value)}>
              <CityOptions cities={cities} allLabel="All India" />
            </select>
          </section>
          <section>
            <h3>Work mode (jobs)</h3>
            <div className="radar-opts is-4">
              {MODES.map((m) => (
                <button key={m} type="button" className={`radar-opt${mode === m ? " is-on" : ""}`} aria-pressed={mode === m} onClick={() => setMode(m)}>{m === "ALL" ? "Any" : MODE_LABEL[m]}</button>
              ))}
            </div>
          </section>
          {quickTags.length ? (
            <section>
              <h3>Quick company tags</h3>
              <div className="radar-chips">
                {quickTags.map((t) => (
                  <button key={t} type="button" className={`radar-opt is-tag${query === t ? " is-on" : ""}`} aria-pressed={query === t} onClick={() => setQuery(query === t ? "" : t)}>{t}</button>
                ))}
              </div>
            </section>
          ) : null}
        </div>
        <div className="radar-modal-foot">
          <button type="button" className="radar-btn is-ghost" onClick={onResetAll}><Icon name="undo" size={14} /> Reset all</button>
          <button type="button" className="radar-btn is-primary" onClick={onClose}>Apply filters</button>
        </div>
      </div>
    </div>
  );
}

export default function RadarShell() {
  const theme = useSyncExternalStore(subscribeTheme, readTheme, (): MapTheme => "dark");
  const { jobs, cities: jobCities, sync } = useRadarJobs();
  const hrState = useRadarHrs();
  const hrsOn = hrState.enabled === true;
  const [entity, setEntityRaw] = useState<EntityFilter>("all");
  const [city, setCity] = useState("ALL");
  const [mode, setMode] = useState<ModeFilter>("ALL");
  const [query, setQuery] = useState("");
  const [feedQuery, setFeedQuery] = useState("");
  const [view, setView] = useState<View>("map");
  const [feed, setFeed] = useState<Feed>("auto");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const [focus, setFocus] = useState<{ item: RadarItem; seq: number } | null>(null);
  const phone = useSyncExternalStore(subscribePhone, readPhone, () => false);
  const [shown, setShown] = useState(PAGE);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Set<string>>(() => new Set());

  // Dark while the radar is open; the visitor's own theme comes back on the way out (./takeover).
  useLayoutEffect(() => takeOver(), []);

  // Crossing the 768px line hands the feed back to CSS: closed on a phone, open on a desktop.
  useEffect(() => subscribePhone(() => setFeed("auto")), []);

  const setEntity = useCallback((v: EntityFilter) => setEntityRaw(v), []);
  const effEntity: EntityFilter = hrsOn ? entity : "job";

  // The shared snapshots, jobs and recruiters interleaved (each already round robins over the
  // cities), so neither kind is buried at the bottom of the feed.
  const allItems = useMemo<RadarItem[]>(() => {
    const interleave = (js: RadarItem[], hs: RadarItem[]) => {
      const out: RadarItem[] = [];
      for (let i = 0; i < Math.max(js.length, hs.length); i++) {
        if (i < js.length) out.push(js[i]);
        if (i < hs.length) out.push(hs[i]);
      }
      return out;
    };
    return interleave(jobs.map((j) => jobItem(j)), hrsOn ? hrState.hrs.map((h) => hrItem(h)) : []);
  }, [jobs, hrsOn, hrState.hrs]);

  // The city list: both snapshots' cities (centres), with jobs + recruiters counted together.
  const cities = useMemo(() => {
    const byId = new Map(jobCities.map((c) => [c.id, { ...c }]));
    if (hrsOn) {
      for (const h of hrState.cities) {
        const c = byId.get(h.id);
        if (c) c.count += h.count;
        else byId.set(h.id, { ...h });
      }
    }
    return [...byId.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [jobCities, hrsOn, hrState.cities]);

  const items = useMemo(() => {
    const q = (query || feedQuery).trim().toLowerCase();
    return allItems.filter((it) => {
      if (dismissed.has(it.key)) return false;
      if (effEntity !== "all" && it.kind !== effEntity) return false;
      if (city !== "ALL" && it.cityId !== city) return false;
      if (mode !== "ALL" && (it.kind !== "job" || it.workMode !== mode)) return false;
      if (!q) return true;
      const hay = it.kind === "job"
        ? [it.role, it.company, it.cityName, it.workMode ? MODE_LABEL[it.workMode] : ""]
        : [it.name, it.title, it.company, it.cityName, "hr recruiter"];
      return hay.join(" ").toLowerCase().includes(q);
    });
  }, [allItems, dismissed, effEntity, city, mode, query, feedQuery]);

  // A new filter starts the list from the top again (a render-time reset, not an effect).
  const filterKey = `${effEntity}|${city}|${mode}|${query}|${feedQuery}`;
  const [shownFor, setShownFor] = useState(filterKey);
  if (shownFor !== filterKey) {
    setShownFor(filterKey);
    setShown(PAGE);
  }

  const quickTags = useMemo(() => {
    const n = new Map<string, number>();
    for (const j of jobs) n.set(j.company, (n.get(j.company) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c]) => c);
  }, [jobs]);

  const reveal = useCallback(async (hrId: string) => {
    setPending((p) => new Set(p).add(hrId));
    try {
      const res = await fetch("/api/radar/hr-reveal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ hrId }),
        cache: "no-store",
        credentials: "same-origin",
      });
      const b = (await res.json().catch(() => ({}))) as { email?: string; remaining?: number; error?: string; limit?: number };
      if (res.ok && b.email) {
        const email = b.email;
        setRevealed((r) => ({ ...r, [hrId]: email }));
        if (typeof b.remaining === "number" && b.remaining <= 3) toast(`${b.remaining} email reveal${b.remaining === 1 ? "" : "s"} left today`);
      } else if (b.error === "daily_limit") {
        toast.error(`Daily limit reached: ${b.limit ?? 20} emails a day. Try again tomorrow.`);
      } else if (res.status === 429) {
        toast.error("Too many requests. Try again in a minute.");
      } else if (b.error === "no_email") {
        toast.error("No email on file for this recruiter");
      } else if (res.status === 404) {
        toast.error("This contact is no longer available");
      } else {
        toast.error("Couldn't show the email. Try again.");
      }
    } catch {
      toast.error("Couldn't show the email. Try again.");
    } finally {
      setPending((p) => {
        const n = new Set(p);
        n.delete(hrId);
        return n;
      });
    }
  }, []);

  const copy = useCallback((email: string) => {
    void navigator.clipboard?.writeText(email).then(
      () => toast.success(`Copied ${email}`),
      () => toast.error("Couldn't copy. Select the address instead."),
    );
  }, []);

  const rv = useMemo<RevealState>(() => ({ emails: revealed, pending, reveal: (id) => void reveal(id), copy }), [revealed, pending, reveal, copy]);

  const reset = useCallback(() => {
    setCity("ALL");
    setFocus(null);
  }, []);
  const restore = useCallback(() => {
    setDismissed(new Set());
    toast("All dismissed cards restored");
  }, []);
  const clearAll = useCallback(() => {
    reset();
    setEntityRaw("all");
    setMode("ALL");
    setQuery("");
    setFeedQuery("");
    setDismissed(new Set());
  }, [reset]);
  // "Reset all" (the desktop bar, and the Filters sheet on phones): every filter and both searches back
  // to their start. Dismissed cards stay dismissed (the empty-feed "Reset Filters" brings those back).
  const resetAll = useCallback(() => {
    reset();
    setEntityRaw("all");
    setMode("ALL");
    setQuery("");
    setFeedQuery("");
  }, [reset]);
  const dismiss = useCallback((key: string) => {
    setDismissed((prev) => new Set(prev).add(key));
    toast("Card dismissed from current feed");
  }, []);
  const select = useCallback((it: RadarItem) => {
    setView("map");
    setFocus((f) => ({ item: it, seq: (f?.seq ?? 0) + 1 }));
    if (window.matchMedia(MOBILE_QUERY).matches) setFeed("closed");
  }, []);

  const filtersOn = (hrsOn && entity !== "all" ? 1 : 0) + (city !== "ALL" ? 1 : 0) + (mode !== "ALL" ? 1 : 0) + (query.trim() ? 1 : 0);
  const syncLine = syncText(sync);
  const synced = sync.phase === "synced";
  const loadingFirst = sync.phase === "loading" && !jobs.length;
  const card = (it: RadarItem) => <RadarCard key={it.key} item={it} highlighted={focus?.item.key === it.key} rv={rv} onSelect={select} onDismiss={dismiss} />;
  const more = items.length > shown ? (
    <button type="button" className="radar-btn is-ghost radar-more" onClick={() => setShown((s) => s + PAGE)}>
      Show more
    </button>
  ) : null;
  const empty = (
    <div className="radar-empty">
      {loadingFirst ? (
        <p>Indexing live jobs…</p>
      ) : sync.phase === "error" && !jobs.length ? (
        <p>{syncLine}</p>
      ) : (
        <>
          <p>No matching signals in view</p>
          <button type="button" className="radar-btn is-primary" onClick={clearAll}>Reset Filters</button>
        </>
      )}
    </div>
  );
  const heading = effEntity === "hr" ? "Pan-India recruiters" : effEntity === "job" ? "Pan-India live jobs" : "Pan-India live jobs & recruiters";

  return (
    <div className="radar" data-feed={feed} data-view={view}>
      <section className="radar-bar" aria-label="Radar filters">
        <div className="radar-bar-l">
          <div className="radar-seg radar-bar-filter" role="group" aria-label="Show">
            <EntitySwitch entity={entity} setEntity={setEntity} hrsOn={hrsOn} className="" />
          </div>
          <label className="radar-sr" htmlFor="radar-city">City</label>
          <select id="radar-city" className="radar-select radar-bar-filter" value={city} onChange={(e) => setCity(e.target.value)}>
            <CityOptions cities={cities} allLabel="All India" />
          </select>
          <label className="radar-sr" htmlFor="radar-mode">Work mode</label>
          <select id="radar-mode" className="radar-select radar-mode radar-bar-filter" value={mode} onChange={(e) => setMode(e.target.value as ModeFilter)}>
            <option value="ALL">Work Mode</option>
            <option value="hybrid">Hybrid</option>
            <option value="remote">Remote</option>
            <option value="onsite">On-site</option>
          </select>
          <button type="button" className="radar-select radar-filters-btn radar-bar-filter" onClick={resetAll}>
            <Icon name="undo" size={14} /> <span>Reset all</span>
          </button>
          <button type="button" className="radar-select radar-filters-btn radar-phone-only" onClick={() => setFiltersOpen(true)}>
            <Icon name="funnel" size={14} /> <span>Filters</span>
            {filtersOn ? <span className="radar-count tnum">{filtersOn}</span> : null}
          </button>
        </div>
        <div className="radar-bar-r">
          <label className="radar-search">
            <Icon name="search" size={14} />
            <span className="radar-sr">Search</span>
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={hrsOn ? "Search roles, companies, HRs..." : "Search roles, companies, cities..."} />
          </label>
          <div className="radar-seg" role="group" aria-label="View">
            {([["map", "map", "Map"], ["grid", "layout-grid", "Grid"], ["list", "list", "List"]] as const).map(([v, ic, l]) => (
              <button key={v} type="button" className={view === v ? "is-on" : ""} aria-pressed={view === v} onClick={() => setView(v)} aria-label={`${l} view`}>
                <Icon name={ic} size={12} /> <span className="radar-views-l">{l}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      <div className="radar-stage">
        {view === "map" ? (
          <>
            <RadarMap
              theme={theme}
              selectedCity={city}
              cities={cities}
              items={items}
              entity={effEntity}
              rv={rv}
              hrsOn={hrsOn}
              syncLine={syncLine}
              synced={synced}
              focusItem={focus}
              onSelectCity={setCity}
              onReset={reset}
              onOpenFeed={() => setFeed("open")}
              feedOpen={!phone && feed !== "closed"}
            />
            <aside className="radar-feed" aria-label="Radar feed">
              <div className="radar-feed-head">
                <div className="radar-feed-top">
                  <div>
                    <div className={`radar-kicker radar-sync${synced ? " is-done" : ""}`} role="status">{syncLine}</div>
                    <h2>
                      Radar Feed
                    </h2>
                  </div>
                  <button type="button" className="radar-x" onClick={() => setFeed("closed")} aria-label="Hide the radar feed" title="Hide Radar Feed">
                    <Icon name="x" size={16} />
                  </button>
                </div>
                <label className="radar-search is-feed">
                  <Icon name="search" size={14} />
                  <span className="radar-sr">Filter the feed</span>
                  <input type="search" value={feedQuery} onChange={(e) => setFeedQuery(e.target.value)} placeholder="Quick filter..." />
                </label>
                {dismissed.size ? (
                  <div className="radar-hidden">
                    <span>{dismissed.size} card{dismissed.size > 1 ? "s" : ""} hidden</span>
                    <button type="button" onClick={restore}>Restore</button>
                  </div>
                ) : null}
              </div>
              <div className="radar-feed-list">
                {items.length ? <>{items.slice(0, shown).map(card)}{more}</> : empty}
              </div>
            </aside>
          </>
        ) : view === "grid" ? (
          <div className="radar-scroll">
            <div className="radar-scroll-head">
              <h3>{heading}</h3>
              <span>{syncLine}</span>
            </div>
            <div className="radar-grid">{items.slice(0, shown).map(card)}</div>
            {items.length ? more : empty}
          </div>
        ) : (
          <div className="radar-scroll">
            <div className="radar-scroll-head">
              <h3>{heading}</h3>
              <span>{syncLine}</span>
            </div>
            <div className="radar-tablewrap">
              <table className="cardsonmobile radar-table">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Role / Recruiter</th>
                    <th>Company</th>
                    <th>City</th>
                    <th>Details</th>
                    <th>Action</th>
                    <th className="is-end">Dismiss</th>
                  </tr>
                </thead>
                <tbody>
                  {items.slice(0, shown).map((it) => (
                    <tr key={it.key}>
                      <td data-label="Type"><span className={`radar-tag${it.kind === "hr" ? " is-hr" : ""}`}>{it.kind === "hr" ? "HR" : "Job"}</span></td>
                      <td data-label="Role / Recruiter">
                        <button type="button" className="radar-link" onClick={() => select(it)}>{it.kind === "job" ? it.role : it.name}</button>
                      </td>
                      <td data-label="Company" className="is-sub"><span className="radar-td-co"><CompanyBadge company={it.company} logoDomain={it.logoDomain} small />{it.company}</span></td>
                      <td data-label="City" className="is-muted">{it.cityName}</td>
                      <td data-label="Details" className="is-sub tnum">
                        {it.kind === "job"
                          ? [it.workMode ? MODE_LABEL[it.workMode] : null, postedLabel(it.postedAt)].filter(Boolean).join(" • ") || "—"
                          : it.title || "—"}
                      </td>
                      <td data-label="Action">
                        {it.kind === "job" ? <ApplyLink job={it} /> : <span className="radar-hr-act"><HrEmail hr={it as HrItem} rv={rv} /><HrLinkedIn hr={it as HrItem} /></span>}
                      </td>
                      <td data-label="Dismiss" className="is-end">
                        <button type="button" className="radar-x" onClick={() => dismiss(it.key)} aria-label={`Hide ${itemLabel(it)}`}>
                          <Icon name="x" size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {items.length ? more : empty}
          </div>
        )}
      </div>

      {filtersOpen && phone ? (
        <FiltersSheet
          cities={cities}
          entity={effEntity}
          setEntity={setEntity}
          hrsOn={hrsOn}
          city={city}
          setCity={setCity}
          mode={mode}
          setMode={setMode}
          query={query}
          setQuery={setQuery}
          quickTags={quickTags}
          onResetAll={resetAll}
          onClose={() => setFiltersOpen(false)}
        />
      ) : null}
    </div>
  );
}
