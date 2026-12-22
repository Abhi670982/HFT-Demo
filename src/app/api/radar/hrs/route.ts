import type { NextRequest } from "next/server";
import { radarGate, radarJson } from "@/lib/radar/gate";
import type { RadarHrsResponse } from "@/lib/radar/radarHrs";
import { getRadarHrSlice } from "@/lib/radar/radarHrsSnapshot";
import { parseSlice } from "@/lib/radar/radarJobs";
import { RadarWarming } from "@/lib/radar/radarSnapshotStore";

// Job Radar recruiters, one slice at a time: GET /api/radar/hrs?offset=0&limit=250[&v=<version>].
// Same front door as the jobs route (lib/radar/gate). The SHARED recruiter snapshot
// (lib/radar/radarHrsSnapshot: suppressed contacts removed, emails MASKED), from Redis; no request
// reads radar_hrs.
export const dynamic = "force-dynamic";
export const maxDuration = 60; // a cold build may build the jobs snapshot first (open-role counts), then the recruiters

export async function GET(req: NextRequest) {
  const gate = await radarGate(req, { bucket: "hrs", perIp: 120, perUser: 180 });
  if ("res" in gate) return gate.res;

  const sp = req.nextUrl.searchParams;
  const { offset, limit } = parseSlice(sp.get("offset"), sp.get("limit"));
  const v = (sp.get("v") ?? "").trim().slice(0, 64) || undefined;
  try {
    const out = await getRadarHrSlice(offset, limit, v);
    if (out === "stale_version") return radarJson({ error: "stale_version" }, 409);
    return radarJson({ enabled: true, ...out } satisfies RadarHrsResponse);
  } catch (e) {
    if (e instanceof RadarWarming) return radarJson({ error: "warming" }, 503, { "Retry-After": "3" });
    console.error("[job-radar] hrs failed:", e instanceof Error ? e.message : e);
    return radarJson({ error: "unavailable" }, 500);
  }
}
