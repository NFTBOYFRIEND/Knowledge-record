import { createClient } from "@supabase/supabase-js";
import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACTIONS = new Set([
  "start_sub_mapping",
  "start_qwen",
  "start_both",
  "pause",
  "resume",
  "stop",
]);

function json(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store, max-age=0" },
  });
}

function authorized(request: NextRequest): boolean {
  const expected = process.env.OPS_CONTROL_TOKEN ?? "";
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (expected.length < 32 || supplied.length !== expected.length) return false;
  if (!timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return false;

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).origin !== request.nextUrl.origin) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function adminClient() {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Server Supabase URL and service-role key are not configured.");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

const workerId = () => process.env.WORKER_ID ?? "mock-madness-pc";

export async function GET(request: NextRequest) {
  if (!authorized(request)) return json({ error: "Unauthorized. Enter the valid operations control token." }, 401);
  try {
    const supabase = adminClient();
    const [heartbeat, commands] = await Promise.all([
      supabase.from("ai_worker_heartbeats").select("*").eq("worker_id", workerId()).maybeSingle(),
      supabase.from("ai_worker_commands").select("id,action,status,requested_at,completed_at,error,result")
        .eq("worker_id", workerId()).order("requested_at", { ascending: false }).limit(12),
    ]);
    if (heartbeat.error) throw heartbeat.error;
    if (commands.error) throw commands.error;

    const lastSeen = heartbeat.data?.last_seen_at ? new Date(heartbeat.data.last_seen_at).getTime() : 0;
    const online = Boolean(lastSeen && Date.now() - lastSeen < 20000);
    return json({
      worker: heartbeat.data ? { ...heartbeat.data, online, status: online ? heartbeat.data.status : "offline" } : null,
      commands: commands.data ?? [],
      worker_id: workerId(),
    });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unable to read worker status." }, 500);
  }
}

export async function POST(request: NextRequest) {
  if (!authorized(request)) return json({ error: "Unauthorized. Enter the valid operations control token." }, 401);
  try {
    const body = await request.json();
    const action = typeof body?.action === "string" ? body.action : "";
    if (!ACTIONS.has(action)) return json({ error: "Unsupported worker action." }, 400);

    const args: Record<string, unknown> = {};
    if (action === "start_sub_mapping" && body?.args?.limit !== undefined) {
      const limit = Number(body.args.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 10000) {
        return json({ error: "Sub Mapping limit must be an integer from 1 to 10000." }, 400);
      }
      args.limit = limit;
    }

    const supabase = adminClient();
    const { data: heartbeat, error: heartbeatError } = await supabase
      .from("ai_worker_heartbeats").select("status,last_seen_at")
      .eq("worker_id", workerId()).maybeSingle();
    if (heartbeatError) throw heartbeatError;
    const heartbeatAge = heartbeat?.last_seen_at ? Date.now() - new Date(heartbeat.last_seen_at).getTime() : Infinity;
    if (!heartbeat || heartbeatAge >= 20000) return json({ error: "Local worker is offline. Start workers\\run_agent.bat first." }, 409);
    const active = heartbeat.status === "running" || heartbeat.status === "paused" || heartbeat.status === "stopping";
    if (action.startsWith("start_") && active) return json({ error: "A workflow is already active on this worker." }, 409);
    if (action === "pause" && heartbeat.status !== "running") return json({ error: "Worker is not running." }, 409);
    if (action === "resume" && heartbeat.status !== "paused") return json({ error: "Worker is not paused." }, 409);
    if (action === "stop" && !active) return json({ error: "No active workflow to stop." }, 409);

    const { data, error } = await supabase.from("ai_worker_commands").insert({
      worker_id: workerId(),
      action,
      args,
      status: "pending",
    }).select("id,action,status,requested_at").single();
    if (error) throw error;
    return json({ command: data, message: "Command queued for the local worker." }, 202);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unable to queue worker command." }, 500);
  }
}
