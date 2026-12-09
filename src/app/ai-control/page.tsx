"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { Activity, Bot, CircleStop, Clock3, KeyRound, Pause, Play, RefreshCw, Server, ShieldCheck, Zap } from "lucide-react";

type QueueStats = { pending: number | null; total: number | null; processed: number | null };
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
        <div className="flex items-center gap-2"><Server className="text-violet-700"/><h2 className="text-lg font-bold">Worker controls</h2><span className="ml-auto rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800">Not connected</span></div>
        <div className="mt-4 rounded-xl border border-dashed border-amber-300 bg-amber-50 p-4"><p className="font-semibold text-amber-900">Worker-control protocol required</p><p className="mt-1 text-sm leading-6 text-amber-800">The Python worker package is now available in workers/ (shared router, Sub Mapping and Qwen). Run it locally with the supplied Windows launchers. This dashboard does not yet have a secure command channel to your PC, so remote start/pause/resume/stop controls remain disabled.</p></div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button disabled className="inline-flex items-center gap-2 rounded-lg bg-amber-100 px-4 py-2 text-sm font-bold text-amber-800 opacity-60"><Pause size={16}/> Pause</button>
          <button disabled className="inline-flex items-center gap-2 rounded-lg bg-emerald-100 px-4 py-2 text-sm font-bold text-emerald-800 opacity-60"><Play size={16}/> Resume</button>
          <button disabled className="inline-flex items-center gap-2 rounded-lg bg-rose-100 px-4 py-2 text-sm font-bold text-rose-800 opacity-60"><CircleStop size={16}/> Stop worker</button>
        </div>
        <div className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-700"><p className="font-semibold">Run locally on Windows</p><p className="mt-1">Clone this feature branch, follow workers/README.md, then use workers\\run_sub_mapping.bat, workers\\run_qwen.bat, or workers\\run_both.bat. The full pipeline runs Sub Mapping first and Qwen second.</p><p className="mt-2 text-xs text-amber-800">Both processors perform live Supabase writes. Start with a small test batch.</p></div><p className="mt-4 text-xs text-slate-500">Queue counts are live Supabase queries. Worker status and throughput will become live after a secure local-agent command and heartbeat channel is implemented.</p>
      </div>
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center gap-2"><Bot className="text-violet-700"/><h2 className="text-lg font-bold">Worker integration checklist</h2></div>
        <ul className="mt-4 space-y-3 text-sm text-slate-600"><li>✓ Shared AI router and both Python processors added under workers/</li><li>✓ Independent Windows launchers and sequential run_both.bat added</li><li>□ Local worker heartbeat and status reporting</li><li>□ Secure command channel for start / pause / resume / stop</li><li>□ Live worker throughput and provider telemetry</li></ul>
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
