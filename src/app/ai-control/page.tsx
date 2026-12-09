"use client";

import { useMemo, useState } from "react";
import { Activity, Pause, Play, Square, Radio, Cpu, FlaskConical, Settings2, Terminal, ShieldAlert, CheckCircle2, Clock3, Zap } from "lucide-react";

type Provider = { name: string; model: string; kind: string; concurrency: string; status: "Configured" | "Needs credentials" | "Not connected" };

const initialProviders: Provider[] = [
  { name: "Groq", model: "GPT-OSS 120B", kind: "Cloud API", concurrency: "Account quota", status: "Configured" },
  { name: "FortyTwo", model: "DeepSeek V4.1 Flash", kind: "Cloud API", concurrency: "Account quota", status: "Configured" },
  { name: "APInex", model: "GPT-6 Luna", kind: "Cloud API", concurrency: "Account quota", status: "Configured" },
  { name: "Z.ai", model: "GLM-4.5-Flash", kind: "Cloud API", concurrency: "2 concurrent (shown in your account)", status: "Needs credentials" },
  { name: "Coarena", model: "Free model catalogue", kind: "Cloud API", concurrency: "Verify account quota", status: "Needs credentials" },
  { name: "OpenRouter", model: "Model catalogue", kind: "Cloud API", concurrency: "Model/provider dependent", status: "Not connected" },
  { name: "Hugging Face", model: "Inference Providers", kind: "Hosted / self-hosted", concurrency: "Plan/provider dependent", status: "Not connected" },
];

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p><p className="mt-2 text-3xl font-black tracking-tight text-slate-900">{value}</p><p className="mt-1 text-xs text-slate-500">{note}</p></div>;
}

export default function AIControlCenterPage() {
  const [testProvider, setTestProvider] = useState("Z.ai");
  const [testModel, setTestModel] = useState("glm-4.5-flash");
  const [prompt, setPrompt] = useState('Return JSON only: {"status":"ok","classification":"Number System"}');
  const providers = useMemo(() => initialProviders, []);
  const [notice, setNotice] = useState("Worker control is not connected yet. This page is a control-plane UI foundation, not a live process controller.");
  const [testResult, setTestResult] = useState("");
  const [testing, setTesting] = useState(false);

  async function testApi() {
    setTesting(true);
    setTestResult("");
    setNotice("API tests are disabled until a secure server-side provider-test endpoint is configured. API keys must never be sent from this browser page.");
    setTesting(false);
  }

  return (
    <main className="mx-auto min-h-screen w-full max-w-[1600px] space-y-7 p-4 text-slate-800 md:p-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-violet-700"><span className="rounded-full bg-violet-100 px-3 py-1">OPERATIONS</span><span className="text-slate-400">/</span><span className="text-slate-500">AI infrastructure</span></div>
          <h1 className="text-3xl font-black tracking-tight text-slate-950">AI Control Center</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">Monitor workers, manage model providers, test API connections and inspect processing health from one workspace.</p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800"><span className="h-2 w-2 rounded-full bg-amber-500" /> Not connected to worker</span>
      </header>

      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
        <strong>Integration status:</strong> This repository currently has no Python worker-control API. Live counters, pause/resume/stop and API execution will become active after the worker reports its heartbeat and polls the shared job-control state. No processing actions are simulated here.
      </div>

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Worker state" value="Offline" note="No worker heartbeat registered" />
        <Stat label="Active requests" value="—" note="Awaiting router telemetry" />
        <Stat label="Processed today" value="—" note="Awaiting job counters" />
        <Stat label="Queue remaining" value="—" note="Connect job source to display" />
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:p-6">
        <div className="mb-5 flex items-center gap-2"><Activity className="text-violet-600" size={20}/><h2 className="text-lg font-extrabold">Worker controls</h2></div>
        <div className="flex flex-wrap gap-3">
          <button disabled className="inline-flex cursor-not-allowed items-center gap-2 rounded-xl bg-slate-200 px-5 py-3 text-sm font-bold text-slate-500"><Play size={16}/> Start worker</button>
          <button disabled className="inline-flex cursor-not-allowed items-center gap-2 rounded-xl bg-slate-100 px-5 py-3 text-sm font-bold text-slate-400"><Pause size={16}/> Pause</button>
          <button disabled className="inline-flex cursor-not-allowed items-center gap-2 rounded-xl bg-slate-100 px-5 py-3 text-sm font-bold text-slate-400"><Square size={16}/> Stop</button>
          <span className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-4 py-3 text-xs text-slate-500"><ShieldAlert size={15}/> Controls unlock after worker integration</span>
        </div>
        <p className="mt-4 text-xs leading-5 text-slate-500">Pause is cooperative (stop scheduling new requests and wait between batches). Stop is graceful (finish or safely settle in-flight calls, checkpoint, then exit). A browser button cannot terminate a remote Python process by itself.</p>
      </section>

      <section className="grid gap-5 xl:grid-cols-[1.25fr_.75fr]">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:p-6">
          <div className="mb-5 flex items-center gap-2"><Cpu className="text-violet-600" size={20}/><h2 className="text-lg font-extrabold">Provider registry</h2></div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[650px] text-left text-sm">
              <thead><tr className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-400"><th className="pb-3">Provider</th><th className="pb-3">Model</th><th className="pb-3">Concurrency</th><th className="pb-3">Connection</th></tr></thead>
              <tbody>{providers.map(p => <tr key={p.name} className="border-b border-slate-100 last:border-0"><td className="py-4 font-bold text-slate-800">{p.name}</td><td className="py-4 text-slate-600">{p.model}</td><td className="py-4 text-xs text-slate-500">{p.concurrency}</td><td className="py-4"><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${p.status === "Configured" ? "bg-emerald-50 text-emerald-700" : p.status === "Needs credentials" ? "bg-amber-50 text-amber-700" : "bg-slate-100 text-slate-500"}`}>{p.status}</span></td></tr>)}</tbody>
            </table>
          </div>
          <p className="mt-4 text-xs text-slate-500">Provider statuses are an integration checklist, not a live secrets audit. Actual keys remain in the worker's environment or a secure server-side vault.</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:p-6">
          <div className="mb-5 flex items-center gap-2"><FlaskConical className="text-violet-600" size={20}/><h2 className="text-lg font-extrabold">API test bench</h2></div>
          <label className="mb-2 block text-xs font-bold text-slate-600">Provider</label>
          <select value={testProvider} onChange={e => setTestProvider(e.target.value)} className="mb-4 w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm"><option>Z.ai</option><option>Groq</option><option>FortyTwo</option><option>APInex</option><option>Coarena</option><option>OpenRouter</option><option>Hugging Face</option></select>
          <label className="mb-2 block text-xs font-bold text-slate-600">Model ID</label>
          <input value={testModel} onChange={e => setTestModel(e.target.value)} className="mb-4 w-full rounded-xl border border-slate-200 px-3 py-3 text-sm" placeholder="provider/model-id"/>
          <label className="mb-2 block text-xs font-bold text-slate-600">Test prompt</label>
          <textarea value={prompt} onChange={e => setPrompt(e.target.value)} rows={5} className="w-full rounded-xl border border-slate-200 px-3 py-3 font-mono text-xs leading-5"/>
          <button onClick={testApi} disabled={testing || !prompt.trim() || !testModel.trim()} className="mt-3 inline-flex items-center gap-2 rounded-xl bg-violet-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50"><Zap size={16}/>{testing ? "Testing…" : "Test API connection"}</button>
          {testResult && <pre className="mt-4 overflow-auto rounded-xl bg-slate-950 p-4 text-xs text-green-300">{testResult}</pre>}
          <p className="mt-3 text-xs leading-5 text-slate-500">API calls are intentionally not sent from the browser. A server-side endpoint will use protected provider credentials and return redacted diagnostics (latency, status, token usage and response preview).</p>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:p-6">
        <div className="mb-4 flex items-center gap-2"><Terminal className="text-violet-600" size={20}/><h2 className="text-lg font-extrabold">Recent worker events</h2></div>
        <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-4 text-sm text-slate-500"><Clock3 size={17}/> No worker events received yet. Connect the Python worker telemetry to populate this timeline.</div>
      </section>
    </main>
  );
}
