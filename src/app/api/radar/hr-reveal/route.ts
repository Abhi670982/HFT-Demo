import type { NextRequest } from "next/server";
import { radarGate, radarJson, sameOrigin } from "@/lib/radar/gate";
import { REVEALS_PER_DAY, revealHrEmail, takeRevealQuota } from "@/lib/radar/radarHrsSnapshot";
import { RadarWarming } from "@/lib/radar/radarSnapshotStore";

// Job Radar: reveal ONE recruiter's email. POST /api/radar/hr-reveal { hrId }.
// Same-origin only (Sec-Fetch-Site / Origin), then the shared front door (lib/radar/gate), then a
// per-user DAILY cap (REVEALS_PER_DAY, counted per attempt so it cannot be probed), then
// revealHrEmail: the recruiter must be in the current shared snapshot, is re-checked against the
// global suppression list right now, and the reveal is written to radar_hr_reveal before the
// address is returned.
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return radarJson({ error: "forbidden" }, 403);
  const gate = await radarGate(req, { bucket: "reveal", perIp: 30, perUser: 10 });
  if ("res" in gate) return gate.res;

  let hrId = "";
  try {
    const body = (await req.json()) as { hrId?: unknown };
    hrId = typeof body?.hrId === "string" ? body.hrId.trim().slice(0, 200) : "";
  } catch {
    /* empty or not JSON */
  }
  if (!hrId) return radarJson({ error: "bad_request" }, 400);

  try {
    const quota = await takeRevealQuota(gate.sub);
    if (!quota.ok) return radarJson({ error: "daily_limit", limit: REVEALS_PER_DAY }, 429);
    const out = await revealHrEmail(gate.sub, hrId);
    if (out === "not_found" || out === "suppressed") return radarJson({ error: "not_available" }, 404);
    if (out === "no_email") return radarJson({ error: "no_email" }, 404);
    console.info(JSON.stringify({ m: "job_radar", ev: "hr_reveal", used: quota.used }));
    return radarJson({ email: out.email, remaining: Math.max(0, REVEALS_PER_DAY - quota.used) });
  } catch (e) {
    if (e instanceof RadarWarming) return radarJson({ error: "warming" }, 503, { "Retry-After": "3" });
    console.error("[job-radar] reveal failed:", e instanceof Error ? e.message : e);
    return radarJson({ error: "unavailable" }, 500);
  }
}
