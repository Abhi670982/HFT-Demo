import type { NextRequest } from "next/server";
import { radarGate, radarJson } from "@/lib/radar/gate";
import { parseSlice } from "@/lib/radar/radarJobs";
import { getRadarSlice, RadarWarming } from "@/lib/radar/radarJobsSnapshot";

// Job Radar jobs, one slice at a time: GET /api/radar/jobs?offset=0&limit=250[&v=<version>].
// Behind the demo session cookie and rate limited per IP (before anything else) and per user
// (lib/radar/gate). The jobs come ONLY from the shared snapshot (lib/radar/radarJobsSnapshot): no
// request reads the database.
export const dynamic = "force-dynamic";
export const maxDuration = 45; // a cold build reads up to 20 s, then writes Redis

export async function GET(req: NextRequest) {
  const gate = await radarGate(req, { bucket: "jobs", perIp: 120, perUser: 180 });
  if ("res" in gate) return gate.res;

  const sp = req.nextUrl.searchParams;
  const { offset, limit } = parseSlice(sp.get("offset"), sp.get("limit"));
  const v = (sp.get("v") ?? "").trim().slice(0, 64) || undefined;
  try {
    const out = await getRadarSlice(offset, limit, v);
    if (out === "stale_version") return radarJson({ error: "stale_version" }, 409);
    return radarJson(out);
  } catch (e) {
    if (e instanceof RadarWarming) return radarJson({ error: "warming" }, 503, { "Retry-After": "3" });
    console.error("[job-radar] slice failed:", e instanceof Error ? e.message : e);
    return radarJson({ error: "unavailable" }, 500);
  }
}
