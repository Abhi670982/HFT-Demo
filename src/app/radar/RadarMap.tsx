"use client";

// Job Radar map. Loaded ONLY through next/dynamic({ ssr:false }) from RadarShell, so `leaflet`
// lands in an async chunk of /v/[token]/radar and never in any route's First Load JS (perf gate,
// perf-budget.json). Do not import this file statically anywhere.
//
// Safety: marker contents are DOM nodes filled with textContent, never HTML strings built from
// data, and popups are React portals into a Leaflet popup container, so there are no inline
// onclick handlers and no window.__hft* globals. Apply links are plain anchors (new tab, noopener).
//
// Camera: only the client moves it (city picked, feed card picked, Reset View, zoom/pan). New
// batches of jobs arriving in the background redraw the markers and never move the map, and a pin
// already drawn does not replay its entry animation.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import L from "leaflet";
import Icon from "./Icon";
import { MODE_LABEL, companyBadge, initialsOf, itemLabel, postedLabel, type EntityFilter, type HrItem, type JobItem, type RadarCity, type RadarItem, type RevealState } from "./radarData";
import { HrEmail, HrLinkedIn } from "./RadarHrBits";
import { CompanyLogo, logoNode } from "./RadarLogo";

export type MapTheme = "light" | "dark";

/** Where the radar waves start with no city picked: central India (Nagpur). */
const WAVE_ORIGIN: L.LatLngTuple = [22.5, 79.0];
const MOBILE_MAX = 767; // the feed's own breakpoint (feed closed by default below 768px)
/** The mockup's Pan-India view: Chandigarh/Amritsar down through Hyderabad/Vijayawada, Gujarat to Guwahati. */
const INDIA_VIEW: L.LatLngTuple = [22.8, 79.2];
const indiaZoom = (width = typeof window !== "undefined" ? window.innerWidth : 1024) => (width <= MOBILE_MAX ? 4.3 : 5);
/** All of India, Kashmir to Kanyakumari and Gujarat to the North-East: how far the radar waves reach. */
const INDIA_BOUNDS = L.latLngBounds([6.5, 67.5], [37.2, 97.5]);
/** City bubbles closer than this (px) at country zoom are drawn as one, so labels never pile up. */
const MERGE_PX = 38;
const FEED_W = 296; // keep in step with --rd-feed-w (radar.css)
const CLUSTER_MAX_ZOOM = 8; // below: one bubble per city; from here: pins
const LABEL_ZOOM = 11; // pins show their company name from here
const CITY_ZOOM = 11;
const PIN_ZOOM = 13;

/**
 * "All India" / Reset View: INDIA_VIEW at zoom 5 (4.3 on phones). With the feed docked on the right
 * (desktop), the centre moves half the feed's width so the view sits in the part the feed leaves.
 */
function frameIndia(map: L.Map, feedOpen: boolean, animate: boolean) {
  const width = map.getSize().x;
  const z = indiaZoom(width);
  let centre = L.latLng(INDIA_VIEW);
  if (feedOpen && width > MOBILE_MAX) centre = map.unproject(map.project(centre, z).add([FEED_W / 2, 0]), z);
  if (animate) map.flyTo(centre, z, { duration: 0.75 });
  else map.setView(centre, z);
}

/** Diameter (px) that takes a wave from `origin` out past every edge of the country. */
function waveDiameter(map: L.Map, origin: L.LatLngExpression = WAVE_ORIGIN): number {
  const o = map.latLngToContainerPoint(origin);
  const r = Math.max(
    ...[INDIA_BOUNDS.getNorthWest(), INDIA_BOUNDS.getNorthEast(), INDIA_BOUNDS.getSouthWest(), INDIA_BOUNDS.getSouthEast()].map((c) => o.distanceTo(map.latLngToContainerPoint(c))),
  );
  return Math.round(r * 2 * 0.82);
}

/** Around one city the rings only need to reach the edges of the view. */
function cityWaveDiameter(map: L.Map): number {
  const s = map.getSize();
  return Math.round(Math.min(Math.max(s.x, s.y) * 0.95, 1400));
}

/** Restart the ring animation so every ring grows from the new centre, none mid-flight. */
function restartWaves(waves: HTMLElement) {
  for (const ring of Array.from(waves.children) as HTMLElement[]) {
    ring.style.animation = "none";
    void ring.offsetWidth; // force a style flush so the animation starts again
    ring.style.animation = "";
  }
}

// MapTiler raster tiles (NEXT_PUBLIC_MAPTILER_KEY), English labels (language=en), drawn as they
// come: no CSS filter. 256px tiles, @2x on high-density screens. Without a key (local dev) there
// are no tiles at all: the cluster bubbles sit on the plain #060B14 canvas.
const MAPTILER_KEY = process.env.NEXT_PUBLIC_MAPTILER_KEY || "";
const MAPTILER_STYLE: Record<MapTheme, string> = { light: "dataviz", dark: "dataviz-dark" };
const MT_ATTR =
  '&copy; <a href="https://www.maptiler.com/copyright/" target="_blank" rel="noreferrer">MapTiler</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors';

function tileLayerFor(theme: MapTheme): L.TileLayer | null {
  if (!MAPTILER_KEY) return null;
  const dpr = L.Browser.retina ? "@2x" : "";
  return L.tileLayer(`https://api.maptiler.com/maps/${MAPTILER_STYLE[theme]}/256/{z}/{x}/{y}${dpr}.png?key=${encodeURIComponent(MAPTILER_KEY)}&language=en`, {
    tileSize: 256,
    maxZoom: 19,
    crossOrigin: true,
    attribution: MT_ATTR,
  });
}

/** A tiny DOM builder: text only ever goes in through textContent. */
function el(tag: string, cls: string, text?: string): HTMLElement {
  const n = document.createElement(tag);
  n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function clusterNode(count: number, label: string | null, hr: boolean): HTMLElement {
  const wrap = el("div", "radar-cl");
  wrap.appendChild(el("div", `radar-cl-bubble${hr ? " is-hr" : ""}`, count.toLocaleString("en-IN")));
  if (label) wrap.appendChild(el("div", "radar-cl-label", label));
  return wrap;
}

type CityGroup = { head: RadarCity; members: RadarCity[]; n: number; p: L.Point };

/**
 * Country-zoom bubbles: cities whose bubbles would overlap on screen become one bubble (the bigger
 * city's, with the sum), and a label is drawn only where it hits no other bubble or label, biggest
 * first. Zooming in separates them again.
 */
function groupCities(map: L.Map, cities: RadarCity[], counts: Map<string, number>): { g: CityGroup; label: string | null }[] {
  const groups: CityGroup[] = [];
  const ranked = cities.filter((c) => counts.get(c.id)).sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || a.name.localeCompare(b.name));
  for (const c of ranked) {
    const p = map.latLngToContainerPoint([c.lat, c.lng]);
    const near = groups.find((g) => g.p.distanceTo(p) < MERGE_PX);
    if (near) {
      near.members.push(c);
      near.n += counts.get(c.id) ?? 0;
    } else groups.push({ head: c, members: [c], n: counts.get(c.id) ?? 0, p });
  }
  type Box = [number, number, number, number];
  const hit = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  const taken: Box[] = groups.map((g) => [g.p.x - 18, g.p.y - 21, g.p.x + 18, g.p.y + 15]);
  // taken[0 .. groups.length-1] are the bubbles, in group order; labels are appended after them.
  return groups.map((g, gi) => {
    const text = g.head.name; // the primary city only, never "Delhi +3"
    const w = text.length * 7.2 + 10;
    const box: Box = [g.p.x - w / 2, g.p.y + 16, g.p.x + w / 2, g.p.y + 32];
    if (taken.some((b, i) => i !== gi && hit(box, b))) return { g, label: null };
    taken.push(box);
    return { g, label: text };
  });
}

/** The text a labelled pin carries. */
const pinText = (item: RadarItem) => (item.kind === "hr" ? `${item.name.split(" ")[0]} (HR) • ${item.company}` : item.company);
/** Width (px) of a labelled pin: badge, gap, text (capped by .radar-pin-t max-width), padding. */
const pinWidth = (item: RadarItem) => 34 + Math.min(pinText(item).length * 6.3, 150) + 12;
const PIN_H = 32;

function pinNode(item: RadarItem, delayMs: number | null, labelled: boolean): HTMLElement {
  const wrap = el("div", `radar-pin ${item.kind === "hr" ? "is-hr" : "is-job"}${delayMs === null ? " is-still" : ""}${labelled ? "" : " is-compact"}`);
  if (delayMs !== null) wrap.style.setProperty("--radar-delay", `${delayMs}ms`);
  let badge: HTMLElement;
  if (item.kind === "hr") {
    badge = el("span", "radar-pin-badge is-hr", initialsOf(item.name));
  } else {
    const co = companyBadge(item.company);
    badge = el("span", "radar-pin-badge", co.short);
    badge.style.setProperty("--radar-hue", String(co.hue));
  }
  // The company logo over the monogram, once it has loaded (RadarLogo.tsx logoNode).
  const logo = logoNode(item.logoDomain, item.kind === "hr");
  if (logo) badge.appendChild(logo);
  wrap.appendChild(badge);
  if (labelled) wrap.appendChild(el("span", "radar-pin-t", pinText(item)));
  return wrap;
}

function HrPopup({ hr, rv }: { hr: HrItem; rv: RevealState }) {
  return (
    <div className="radar-pop">
      <div className="radar-pop-top">
        <span className="radar-tag is-hr">HR</span>
        {hr.openRolesCount ? <span className="radar-pop-meta is-hr tnum">{hr.openRolesCount} open roles on the radar</span> : null}
      </div>
      <div className="radar-pop-head">
        <CompanyLogo domain={hr.logoDomain} round>
          <span className="radar-avatar" aria-hidden="true">{initialsOf(hr.name)}</span>
        </CompanyLogo>
        <div>
          <div className="radar-pop-title">{hr.name}</div>
          <div className="radar-pop-sub">{hr.title ? `${hr.title} at ` : ""}{hr.company} • {hr.cityName}</div>
        </div>
      </div>
      <div className="radar-pop-foot is-hr">
        <HrEmail hr={hr} rv={rv} />
        <HrLinkedIn hr={hr} />
      </div>
    </div>
  );
}

function PopBadge({ company, logoDomain }: { company: string; logoDomain?: string }) {
  const co = companyBadge(company);
  return (
    <CompanyLogo domain={logoDomain}>
      <span className="radar-co" style={{ ["--radar-hue" as string]: String(co.hue) }} aria-hidden="true">{co.short}</span>
    </CompanyLogo>
  );
}

function PinPopup({ job }: { job: JobItem }) {
  const posted = postedLabel(job.postedAt);
  return (
    <div className="radar-pop">
      <div className="radar-pop-top">
        <span className="radar-tag">Live job</span>
        {job.workMode ? <span className="radar-pop-meta">{MODE_LABEL[job.workMode]}</span> : null}
      </div>
      <div className="radar-pop-head">
        <PopBadge company={job.company} logoDomain={job.logoDomain} />
        <div>
          <div className="radar-pop-title">{job.role}</div>
          <div className="radar-pop-sub">{job.company} • {job.cityName}</div>
        </div>
      </div>
      <div className="radar-pop-foot">
        <span className="radar-pop-meta">{posted ? `Posted ${posted}` : ""}</span>
        <a className="radar-btn is-primary" href={job.applyUrl} target="_blank" rel="noopener noreferrer">
          Apply <Icon name="external" size={12} />
        </a>
      </div>
    </div>
  );
}

export default function RadarMap({
  theme,
  selectedCity,
  cities,
  items,
  entity,
  rv,
  hrsOn,
  syncLine,
  synced,
  focusItem,
  onSelectCity,
  onReset,
  onOpenFeed,
  feedOpen,
}: {
  theme: MapTheme;
  selectedCity: string;
  /** every city on the snapshot (centres) */
  cities: RadarCity[];
  /** the jobs and recruiters that pass the client's filters */
  items: RadarItem[];
  entity: EntityFilter;
  rv: RevealState;
  /** the recruiter layer is on for this client */
  hrsOn: boolean;
  syncLine: string;
  synced: boolean;
  /** a feed card the client picked: fly to it and open its popup */
  focusItem: { item: RadarItem; seq: number } | null;
  onSelectCity: (id: string) => void;
  onReset: () => void;
  onOpenFeed: () => void;
  /** the Radar Feed covers the right side (desktop): India is framed in the space left of it */
  feedOpen: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const popupRef = useRef<L.Popup | null>(null);
  const wavesRef = useRef<L.Marker | null>(null);
  const wavesElRef = useRef<HTMLElement | null>(null);
  /** How big the rings are for the current centre (country-wide, or one city's view). */
  const waveSizeRef = useRef<(map: L.Map) => number>((map) => waveDiameter(map));
  const sizeWavesRef = useRef<() => void>(() => {});
  const waveAtRef = useRef<string>("ALL");
  const shownRef = useRef<Set<string>>(new Set());
  const [zoom, setZoom] = useState<number>(indiaZoom);
  const [viewTick, setViewTick] = useState(0);
  const [popupItem, setPopupItem] = useState<RadarItem | null>(null);
  // The one popup container React renders into (portal). Client-only component, so document exists.
  const popupEl = useMemo(() => document.createElement("div"), []);

  const cityById = useMemo(() => new Map(cities.map((c) => [c.id, c])), [cities]);
  const cb = useRef({ onSelectCity });
  const feedOpenRef = useRef(feedOpen);
  const cityByIdRef = useRef(cityById);
  // Latest values for the long-lived Leaflet handlers, written after render (before any effect runs).
  useLayoutEffect(() => {
    cb.current = { onSelectCity };
    feedOpenRef.current = feedOpen;
    cityByIdRef.current = cityById;
  });

  // Map, once.
  useEffect(() => {
    if (!boxRef.current || mapRef.current) return;
    const map = L.map(boxRef.current, {
      center: INDIA_VIEW,
      zoom: indiaZoom(),
      zoomSnap: 0.1,
      minZoom: 4,
      maxZoom: 16,
      zoomControl: false,
      attributionControl: true,
    });
    map.attributionControl.setPrefix(false);
    // The radar waves live on the map, centred on central India, under the markers: they pan and
    // zoom with the country instead of floating over the screen centre.
    // When a city is picked (or a city bubble hovered) the same marker moves to that city's centre,
    // so the rings grow from it: the 0x0 icon sits exactly on the projected lat/lng and each ring is
    // centred on it with translate(-50%, -50%) (radar.css).
    map.createPane("radarWaves").style.zIndex = "350";
    const waves = el("div", "radar-waves-geo");
    for (let i = 0; i < 3; i++) waves.appendChild(el("span", "radar-wave"));
    wavesElRef.current = waves;
    wavesRef.current = L.marker(WAVE_ORIGIN, {
      icon: L.divIcon({ html: waves, className: "radar-divicon radar-waves-icon", iconSize: [0, 0], iconAnchor: [0, 0] }),
      pane: "radarWaves",
      interactive: false,
      keyboard: false,
    }).addTo(map);
    const sizeWaves = () => waves.style.setProperty("--rd-wave-d", `${waveSizeRef.current(map)}px`);
    sizeWavesRef.current = sizeWaves;
    map.on("zoomend resize", sizeWaves);
    layerRef.current = L.layerGroup().addTo(map);
    popupRef.current = L.popup({ className: "radar-popup", closeButton: true, autoPanPadding: [24, 24], maxWidth: 280, minWidth: 220 });
    popupRef.current.on("remove", () => setPopupItem(null));
    map.on("moveend resize", () => {
      setZoom(map.getZoom());
      setViewTick((t) => t + 1);
    });
    mapRef.current = map;
    frameIndia(map, feedOpenRef.current, false);
    sizeWaves();
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(boxRef.current);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
      popupRef.current = null;
      wavesRef.current = null;
      wavesElRef.current = null;
    };
  }, []);

  // Tiles follow the portal theme.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileRef.current) map.removeLayer(tileRef.current);
    tileRef.current = tileLayerFor(theme)?.addTo(map) ?? null;
  }, [theme]);

  /** Centre the radar waves on a city (its centre, not a jittered pin) or, with none, on India. */
  const moveWaves = (cityId: string) => {
    const map = mapRef.current;
    const marker = wavesRef.current;
    const waves = wavesElRef.current;
    if (!map || !marker || !waves || waveAtRef.current === cityId) return;
    const c = cityId === "ALL" ? undefined : cityByIdRef.current.get(cityId);
    waveAtRef.current = c ? cityId : "ALL";
    const at: L.LatLngTuple = c ? [c.lat, c.lng] : WAVE_ORIGIN;
    marker.setLatLng(at);
    waveSizeRef.current = c ? cityWaveDiameter : (m) => waveDiameter(m, at);
    waves.classList.toggle("is-city", Boolean(c));
    sizeWavesRef.current();
    restartWaves(waves);
  };
  const moveWavesRef = useRef(moveWaves);
  useLayoutEffect(() => {
    moveWavesRef.current = moveWaves;
  });

  // Fly when the client picks a city (never when data arrives: cities are read, not watched).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const c = selectedCity === "ALL" ? undefined : cityByIdRef.current.get(selectedCity);
    moveWavesRef.current(c ? selectedCity : "ALL");
    if (c) map.flyTo([c.lat, c.lng], CITY_ZOOM, { duration: 0.8 });
    else frameIndia(map, feedOpenRef.current, true);
  }, [selectedCity]);

  // The feed opened or closed while looking at the whole country: re-frame around it.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || selectedCity !== "ALL" || map.getZoom() >= CLUSTER_MAX_ZOOM) return;
    frameIndia(map, feedOpen, true);
    // selectedCity is read, not watched: a city change frames itself above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedOpen]);

  // A feed card was picked: go to it and open its popup.
  useEffect(() => {
    const map = mapRef.current;
    const pop = popupRef.current;
    if (!map || !pop || !focusItem) return;
    const { item } = focusItem;
    map.flyTo([item.lat, item.lng], Math.max(map.getZoom(), PIN_ZOOM), { duration: 0.8 });
    map.once("moveend", () => {
      pop.setLatLng([item.lat, item.lng]).setContent(popupEl).openOn(map);
      setPopupItem(item);
    });
  }, [focusItem, popupEl]);

  // Markers: one bubble per city below CLUSTER_MAX_ZOOM (All India), pins in view from there.
  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    const pop = popupRef.current;
    if (!map || !layer || !pop) return;
    layer.clearLayers();

    if (zoom < CLUSTER_MAX_ZOOM && selectedCity === "ALL") {
      // Bubbles redrawn under a hovering pointer never get their mouseout: start from India again.
      moveWavesRef.current("ALL");
      const counts = new Map<string, number>();
      for (const it of items) counts.set(it.cityId, (counts.get(it.cityId) ?? 0) + 1);
      for (const { g, label } of groupCities(map, cities, counts)) {
        const one = g.members.length === 1;
        L.marker([g.head.lat, g.head.lng], {
          icon: L.divIcon({ html: clusterNode(g.n, label, entity === "hr"), className: "radar-divicon", iconSize: [96, 56], iconAnchor: [48, 20] }),
          title: one ? `Zoom into ${g.head.name}` : `Zoom into ${g.members.map((m) => m.name).join(", ")}`,
          riseOnHover: true,
        })
          .addTo(layer)
          // Hovering a city bubble sends the waves out from it; leaving brings them back.
          .on("mouseover", () => moveWavesRef.current(g.head.id))
          .on("mouseout", () => moveWavesRef.current("ALL"))
          .on("click", () => {
            if (one) return cb.current.onSelectCity(g.head.id);
            // Several cities in one bubble: zoom in until they come apart.
            const b = L.latLngBounds(g.members.map((m) => [m.lat, m.lng] as L.LatLngTuple));
            const z = Math.max(map.getBoundsZoom(b.pad(1.2)), map.getZoom() + 1.5);
            map.flyTo(b.getCenter(), Math.min(z, CLUSTER_MAX_ZOOM + 1), { duration: 0.75 });
          });
      }
      return;
    }

    // The picked city's own rings are the radar waves (moved there by moveWaves).
    const view = map.getBounds().pad(0.25);
    const labelZoom = zoom >= LABEL_ZOOM;
    // Labels never overlap: a pin keeps its label only where its card hits no card already placed
    // (feed order, so the newest win); the others stay compact logo chips. Compact chips that would
    // sit almost on top of a card are skipped at label zoom.
    type Box = [number, number, number, number];
    const placed: Box[] = [];
    const hit = (a: Box) => placed.some((b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]);
    let fresh = 0;
    for (const item of items) {
      if (!view.contains([item.lat, item.lng])) continue;
      let labelled = false;
      if (labelZoom) {
        const p = map.latLngToContainerPoint([item.lat, item.lng]);
        const card: Box = [p.x - 16, p.y - PIN_H / 2, p.x - 16 + pinWidth(item), p.y + PIN_H / 2];
        if (!hit(card)) {
          placed.push(card);
          labelled = true;
        } else {
          const chip: Box = [p.x - 10, p.y - 10, p.x + 10, p.y + 10];
          if (hit(chip)) continue; // fully under another card: reachable from the feed and by zooming in
          placed.push(chip);
        }
      }
      const centre = cityById.get(item.cityId);
      if (centre && labelled) {
        L.polyline([[centre.lat, centre.lng], [item.lat, item.lng]], { className: `radar-leader ${item.kind === "hr" ? "is-hr" : "is-job"}`, weight: 1, dashArray: "3 4", interactive: false }).addTo(layer);
      }
      const isNew = !shownRef.current.has(item.key);
      if (isNew) shownRef.current.add(item.key);
      L.marker([item.lat, item.lng], {
        icon: L.divIcon({
          html: pinNode(item, isNew ? Math.min(fresh++ * 30, 600) : null, labelled),
          className: "radar-divicon",
          iconSize: labelled ? [pinWidth(item), PIN_H] : [32, 32],
          iconAnchor: [16, 16],
        }),
        title: itemLabel(item),
        zIndexOffset: labelled ? 500 : 0,
        riseOnHover: true,
      })
        .addTo(layer)
        .on("click", () => {
          // Open first, then set: reopening the same popup fires "remove" (which clears the item).
          pop.setLatLng([item.lat, item.lng]).setContent(popupEl).openOn(map);
          setPopupItem(item);
        });
    }
  }, [selectedCity, cities, cityById, items, entity, zoom, viewTick, popupEl]);

  // The portal fills popupEl after Leaflet measured it: re-measure once React has rendered.
  useEffect(() => {
    if (popupItem && popupRef.current?.isOpen()) popupRef.current.update();
  }, [popupItem, rv.emails]);

  // Reset View / All India always re-frames, also when "All India" is already selected.
  const resetView = () => {
    onReset();
    if (mapRef.current) frameIndia(mapRef.current, feedOpenRef.current, true);
  };

  const active = selectedCity === "ALL" ? undefined : cityById.get(selectedCity);

  return (
    <div className="radar-map" data-theme-map={theme}>
      <div ref={boxRef} className="radar-leaflet" />

      {active ? (
        <div className="radar-hud radar-banner">
          <span className="radar-banner-dot" aria-hidden="true" />
          <span className="radar-banner-t">
            {active.name}
          </span>
          <button type="button" className="radar-btn is-primary radar-banner-btn" onClick={resetView}>All India</button>
        </div>
      ) : null}

      <div className="radar-ctrls">
        <div className="radar-hud radar-zoom" role="group" aria-label="Map zoom">
          <button type="button" className="radar-ctrl" onClick={() => mapRef.current?.zoomIn()} aria-label="Zoom in" title="Zoom in">
            <Icon name="plus" size={16} />
          </button>
          <button type="button" className="radar-ctrl" onClick={() => mapRef.current?.zoomOut()} aria-label="Zoom out" title="Zoom out">
            <Icon name="minus" size={16} />
          </button>
        </div>
        <button type="button" className="radar-hud radar-ctrl radar-ctrl-wide" onClick={resetView}>
          Reset View
        </button>
        <button type="button" className="radar-ctrl radar-ctrl-wide radar-openfeed" onClick={onOpenFeed}>
          Open Feed
        </button>
      </div>

      <div className="radar-hud radar-legend" aria-label="Legend">
        <div className="radar-legend-head"><span>Job Radar</span><span className="radar-legend-tag">Pan-India</span></div>
        <div className="radar-legend-row"><span className="radar-dot is-job" aria-hidden="true" /> Live jobs by city</div>
        {hrsOn ? <div className="radar-legend-row"><span className="radar-dot is-hr" aria-hidden="true" /> HRs / Recruiters</div> : null}
        <div className={`radar-legend-row radar-sync${synced ? " is-done" : ""}`} role="status" aria-live="polite">
          {synced ? <Icon name="check" size={12} /> : <span className="radar-sync-dot" aria-hidden="true" />} {syncLine}
        </div>
      </div>

      {popupItem ? createPortal(popupItem.kind === "hr" ? <HrPopup hr={popupItem} rv={rv} /> : <PinPopup job={popupItem} />, popupEl) : null}
    </div>
  );
}
