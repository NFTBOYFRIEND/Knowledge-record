"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { Activity, Bot, CircleStop, Clock3, KeyRound, Pause, Play, RefreshCw, Server, ShieldCheck, Zap } from "lucide-react";

type QueueStats = { pending: number | null; total: number | null; processed: number | null };
type WorkerSnapshot = { worker: { online: boolean; status: string; hostname: string; last_seen_at: string; active_action: string | null } | null; commands: Array<{id:string;action:string;status:string;requested_at:string;completed_at:string|null;error:string|null}>; worker_id:string };
type Provider = { id: string; name: string; model: string; baseUrl: string; rpm: string; tpm: string; maxOutput: string; concurrency: string };

const initialProviders: Provider[] = [
  { id: "groq", name: "Groq", model: "openai/gpt-oss-120b", baseUrl: "https://api.groq.com/openai/v1", rpm: "30", tpm: "8000", maxOutput: "500", concurrency: "2" },
  { id: "zai", name: "Z.ai", model: "glm-4.5-flash", baseUrl: "https://api.z.ai/api/paas/v4", rpm: "", tpm: "", maxOutput: "1000", concurrency: "2" },
  { id: "coarena", name: "Coarena", model: "deepseek-v4-1-flash-1017", baseUrl: "https://coarena.ai/api/v1", rpm: "", tpm: "", maxOutput: "1000", concurrency: "2" },
  { id: "openrouter", name: "OpenRouter", model: "", baseUrl: "https://openrouter.ai/api/v1", rpm: "", tpm: "", maxOutput: "1000", concurrency: "1" },
];

export default function AiControlCenter() {
  const [queue, setQueue] = useState<QueueStats>({ pending: null, total: null, processed: null });
  const [queueError, setQueueError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [provider, setProvider] = useState("zai");
  const [providers, setProviders] = useState(initialProviders);
  const [prompt, setPrompt] = useState('Return strict JSON: {"ok":true,"classification":"test"}');
  const [apiKey, setApiKey] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ok:boolean;message:string;duration?:number;body?:string}|null>(null);
  const [controlNotice, setControlNotice] = useState("");
  const [controlToken, setControlToken] = useState("");
  const [workerSnapshot, setWorkerSnapshot] = useState<WorkerSnapshot | null>(null);
  const [workerError, setWorkerError] = useState("");
  const [workerLoading, setWorkerLoading] = useState(false);
  const [workerAction, setWorkerAction] = useState("start_both");
  const [batchLimit, setBatchLimit] = useState("10");
  const [commandBusy, setCommandBusy] = useState(false);

  const refreshQueue = useCallback(async () => {
    setRefreshing(true); setQueueError("");
    const [pending, total] = await Promise.all([
      supabase.from("previous_year_questions").select("id", { count: "exact", head: true }).or("learning_unit_id.is.null,question_pattern_id.is.null"),
      supabase.from("previous_year_questions").select("id", { count: "exact", head: true }),
    ]);
    if (pending.error || total.error) {
      setQueueError(pending.error?.message || total.error?.message || "Queue query failed. Check Supabase access.");
      setQueue({ pending: null, total: null, processed: null });
    } else {
      const p = pending.count ?? 0; const t = total.count ?? 0;
      setQueue({ pending: p, total: t, processed: Math.max(0, t-p) });
    }
    setRefreshing(false);
  }, []);

  useEffect(() => { void refreshQueue(); }, [refreshQueue]);

  const refreshWorker = useCallback(async () => {
    if (!controlToken.trim()) return;
    setWorkerLoading(true);
    try {
      const response = await fetch("/api/worker", {
        headers: { Authorization: `Bearer ${controlToken.trim()}` },
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      setWorkerSnapshot(data);
      setWorkerError("");
    } catch (error) {
      setWorkerError(error instanceof Error ? error.message : "Could not read worker status.");
    } finally {
      setWorkerLoading(false);
    }
  }, [controlToken]);

  useEffect(() => {
    if (!controlToken.trim()) return;
    void refreshWorker();
    const timer = window.setInterval(() => void refreshWorker(), 4000);
    return () => window.clearInterval(timer);
  }, [controlToken, refreshWorker]);

  async function sendWorkerCommand(action: string, args: Record<string, unknown> = {}) {
    if (!controlToken.trim()) { setWorkerError("Enter the operations control token first."); return; }
    setCommandBusy(true); setControlNotice("");
    try {
      const response = await fetch("/api/worker", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${controlToken.trim()}` },
        body: JSON.stringify({ action, args }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      setControlNotice(`${action.replaceAll("_", " ")} queued · ${data.command.id}`);
      await refreshWorker();
    } catch (error) {
      setWorkerError(error instanceof Error ? error.message : "Could not send worker command.");
    } finally {
      setCommandBusy(false);
    }
  }

  const workerStatus = workerSnapshot?.worker?.online ? workerSnapshot.worker.status : "offline";
  const workerBusy = workerStatus === "running" || workerStatus === "paused" || workerStatus === "stopping";
  const selected = providers.find(item => item.id === provider)!;
  function updateProvider(patch: Partial<Provider>) {
    setProviders(current => current.map(item => item.id === provider ? { ...item, ...patch } : item));
  }

  async function testApi() {
    if (!apiKey.trim() || !selected.baseUrl.trim() || !selected.model.trim()) {
      setTestResult({ ok:false, message:"Enter an API key, base URL and model ID first." }); return;
    }
    setTesting(true); setTestResult(null);
    const started = performance.now();
    try {
      const response = await fetch(selected.baseUrl.replace(/\/$/, "") + "/chat/completions", {
        method:"POST",
        headers:{ "Content-Type":"application/json", "Authorization":`Bearer ${apiKey.trim()}` },
        body:JSON.stringify({ model:selected.model, messages:[{role:"user",content:prompt}], max_tokens:Number(selected.maxOutput)||512, temperature:0, response_format:{type:"json_object"} }),
      });
      const body = await response.text();
      setTestResult({ ok:response.ok, message:response.ok ? "API request completed." : `HTTP ${response.status} ${response.statusText}`, duration:Math.round(performance.now()-started), body:body.slice(0,6000) });
    } catch (error) {
      setTestResult({ ok:false, message:error instanceof Error ? error.message : "Network request failed. The provider may block browser CORS; test through a server-side route instead." , duration:Math.round(performance.now()-started) });
    } finally { setTesting(false); }
  }

  return <main className="mx-auto min-h-screen max-w-[1600px] space-y-6 p-4 text-slate-800 md:p-8">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div><p className="mb-2 text-xs font-bold uppercase tracking-widest text-violet-700">Operations / AI orchestration</p><h1 className="text-3xl font-black tracking-tight text-slate-950">AI Control Center</h1><p className="mt-2 text-sm text-slate-500">Monitor the classification queue, manage provider settings and test API connectivity.</p></div>
      <button onClick={() => void refreshQueue()} disabled={refreshing} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold shadow-sm hover:bg-slate-50 disabled:opacity-50"><RefreshCw size={16} className={refreshing?"animate-spin":""}/> Refresh metrics</button>
    </header>

    <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {[{label:"Unmapped PYQs",value:queue.pending,icon:Clock3},{label:"Total PYQs",value:queue.total,icon:Activity},{label:"Mapped / completed",value:queue.processed,icon:ShieldCheck},{label:"Queue completion",value:queue.pending===null||!queue.total?"—":`${Math.round((queue.processed||0)/queue.total*100)}%`,icon:Zap}].map(({label,value,icon:Icon})=><div key={label} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex items-center justify-between text-sm text-slate-500"><span>{label}</span><Icon size={18}/></div><p className="mt-3 text-3xl font-black tabular-nums text-slate-950">{value===null?"—":typeof value==="number"?value.toLocaleString():value}</p></div>)}
    </section>
    {queueError&&<div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">Queue metrics unavailable: {queueError}. This may be caused by table access or RLS restrictions; no policies have been changed.</div>}

    <section className="grid gap-5 xl:grid-cols-[1.2fr_.8fr]">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center gap-2"><Server className="text-violet-700"/><h2 className="text-lg font-bold">Local worker controls</h2><span className={`ml-auto rounded-full px-3 py-1 text-xs font-bold ${workerStatus==="running"?"bg-emerald-100 text-emerald-800":workerStatus==="paused"?"bg-amber-100 text-amber-800":"bg-slate-100 text-slate-600"}`}>{workerStatus}</span></div>
        <div className="mt-4">
          <label className="text-sm font-semibold">Operations control token<input type="password" autoComplete="off" value={controlToken} onChange={e=>{setControlToken(e.target.value);setWorkerSnapshot(null);setWorkerError("");}} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-mono text-sm" placeholder="Enter OPS_CONTROL_TOKEN (not a Supabase key)"/></label>
          <p className="mt-1 text-xs text-slate-500">Held in page memory only. The server validates it; your Supabase service-role key never reaches this browser.</p>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_120px]">
          <label className="text-sm font-semibold">Workflow<select value={workerAction} onChange={e=>setWorkerAction(e.target.value)} className="mt-2 w-full rounded-lg border border-slate-300 bg-white p-3"><option value="start_both">Both workflows (sequential)</option><option value="start_sub_mapping">Sub Mapping only</option><option value="start_qwen">Qwen only</option></select></label>
          {workerAction==="start_sub_mapping" ? <label className="text-sm font-semibold">Limit<input type="number" min="1" max="10000" value={batchLimit} onChange={e=>setBatchLimit(e.target.value)} className="mt-2 w-full rounded-lg border border-slate-300 p-3"/></label> : <div className="self-end text-xs text-slate-500">Live DB writes</div>}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button onClick={()=>void sendWorkerCommand(workerAction,workerAction==="start_sub_mapping"?{limit:Number(batchLimit)}:{})} disabled={commandBusy||workerBusy||!controlToken.trim()} className="inline-flex items-center gap-2 rounded-lg bg-slate-950 px-4 py-2 text-sm font-bold text-white disabled:opacity-40"><Play size={16}/> Start workflow</button>
          <button onClick={()=>void sendWorkerCommand("pause")} disabled={commandBusy||workerStatus!=="running"} className="inline-flex items-center gap-2 rounded-lg bg-amber-100 px-4 py-2 text-sm font-bold text-amber-800 disabled:opacity-40"><Pause size={16}/> Pause</button>
          <button onClick={()=>void sendWorkerCommand("resume")} disabled={commandBusy||workerStatus!=="paused"} className="inline-flex items-center gap-2 rounded-lg bg-emerald-100 px-4 py-2 text-sm font-bold text-emerald-800 disabled:opacity-40"><Play size={16}/> Resume</button>
          <button onClick={()=>void sendWorkerCommand("stop")} disabled={commandBusy||!workerBusy} className="inline-flex items-center gap-2 rounded-lg bg-rose-100 px-4 py-2 text-sm font-bold text-rose-800 disabled:opacity-40"><CircleStop size={16}/> Stop</button>
          <button onClick={()=>void refreshWorker()} disabled={workerLoading||!controlToken.trim()} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold disabled:opacity-40"><RefreshCw size={15} className={workerLoading?"animate-spin":""}/> Refresh</button>
        </div>
        {controlNotice&&<p className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{controlNotice}</p>}
        {workerError&&<p role="alert" className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{workerError}</p>}
        {workerSnapshot?.worker&&<div className="mt-4 rounded-xl bg-slate-50 p-4 text-sm"><div className="flex flex-wrap justify-between gap-2"><strong>{workerSnapshot.worker.hostname}</strong><span className="text-slate-500">ID: {workerSnapshot.worker_id}</span></div><p className="mt-1 text-slate-600">Current task: {workerSnapshot.worker.active_action||"None"} · Last heartbeat: {new Date(workerSnapshot.worker.last_seen_at).toLocaleTimeString()}</p></div>}
        <div className="mt-4"><p className="mb-2 text-sm font-bold">Recent commands</p>{workerSnapshot?.commands?.length ? <ul className="space-y-2">{workerSnapshot.commands.slice(0,6).map(command=><li key={command.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 p-2 text-xs"><span className="font-semibold">{command.action.replaceAll("_"," ")}</span><span className="text-slate-500">{command.status}</span>{command.error&&<span className="w-full text-rose-700">{command.error}</span>}</li>)}</ul> : <p className="text-xs text-slate-500">Enter the token to load worker status and command history.</p>}</div>
        <p className="mt-4 text-xs leading-5 text-amber-800">Both processors write directly to Supabase. Start with a small Sub Mapping limit. Pause/resume are process-level controls; stopping does not roll back completed writes.</p>
      </div>
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center gap-2"><Bot className="text-violet-700"/><h2 className="text-lg font-bold">Worker integration checklist</h2></div>
        <ul className="mt-4 space-y-3 text-sm text-slate-600"><li>✓ Shared AI router and both Python processors added</li><li>✓ Local agent heartbeat and command polling</li><li>✓ Token-protected dashboard command API</li><li>✓ Start / pause / resume / stop actions</li><li>□ Detailed live throughput and provider telemetry</li></ul>
      </div>
    </section>

    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center gap-2"><KeyRound className="text-violet-700"/><h2 className="text-lg font-bold">Provider API laboratory</h2><span className="ml-auto rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">Test only</span></div>
      <p className="mt-1 text-sm text-slate-500">Test an OpenAI-compatible chat-completions endpoint. API keys stay in this browser session and are not saved to Supabase.</p>
      <div className="mt-5 grid gap-4 md:grid-cols-2">
        <label className="text-sm font-semibold">Provider<select value={provider} onChange={e=>{setProvider(e.target.value);setTestResult(null);}} className="mt-2 w-full rounded-lg border border-slate-300 bg-white p-3">{providers.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label className="text-sm font-semibold">Model ID<input value={selected.model} onChange={e=>updateProvider({model:e.target.value})} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-mono text-sm" placeholder="exact-provider-model-id"/></label>
        <label className="text-sm font-semibold md:col-span-2">Base URL<input value={selected.baseUrl} onChange={e=>updateProvider({baseUrl:e.target.value})} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-mono text-sm"/></label>
        <label className="text-sm font-semibold md:col-span-2">API key<input type="password" autoComplete="off" value={apiKey} onChange={e=>setApiKey(e.target.value)} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-mono text-sm" placeholder="Paste key for this test only"/></label>
        <label className="text-sm font-semibold md:col-span-2">Test prompt<textarea value={prompt} onChange={e=>setPrompt(e.target.value)} rows={4} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-mono text-sm"/></label>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3"><button onClick={()=>void testApi()} disabled={testing} className="rounded-xl bg-slate-950 px-5 py-3 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-50">{testing?"Testing API…":"Send test request"}</button><span className="text-xs text-slate-500">Max output: {selected.maxOutput} · Concurrency setting: {selected.concurrency} (reference only)</span></div>
      {testResult&&<div className={`mt-5 rounded-xl border p-4 ${testResult.ok?"border-emerald-200 bg-emerald-50":"border-rose-200 bg-rose-50"}`}><div className="flex flex-wrap justify-between gap-2"><strong>{testResult.message}</strong><span className="text-sm tabular-nums">{testResult.duration} ms</span></div><pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{testResult.body||""}</pre></div>}
      <p className="mt-4 text-xs leading-5 text-amber-800">Browser-based testing may fail due to provider CORS restrictions. Production API testing should move to an authenticated server-side route so API keys are never exposed to page JavaScript.</p>
    </section>
    <p className="text-xs text-slate-400">Provider edits on this page are temporary UI values only. Persistent provider configuration belongs in Render environment variables / backend secret storage, not browser storage or database rows.</p>
  </main>;
}
