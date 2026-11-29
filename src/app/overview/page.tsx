'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';

type MetricKey =
  | 'topics'
  | 'subtopics'
  | 'learning_units'
  | 'question_patterns'
  | 'knowledge_records'
  | 'difficulty_profiles'
  | 'groq_pending_pyqs'
  | 'unit_pattern_pending_pyqs';

type Metric = {
  key: MetricKey;
  label: string;
  description: string;
  table: string;
  accent: string;
  icon: string;
};

const metrics: Metric[] = [
  { key: 'topics', label: 'Topics', description: 'Curriculum topics', table: 'topics', accent: 'blue', icon: 'T' },
  { key: 'subtopics', label: 'Subtopics', description: 'Topic-level subdivisions', table: 'subtopics', accent: 'violet', icon: 'S' },
  { key: 'learning_units', label: 'Learning Units', description: 'Atomic learning objectives', table: 'learning_units', accent: 'cyan', icon: 'L' },
  { key: 'question_patterns', label: 'Question Patterns', description: 'Reusable question frameworks', table: 'question_patterns', accent: 'amber', icon: 'P' },
  { key: 'knowledge_records', label: 'Knowledge Records', description: 'Stored factual knowledge', table: 'knowledge_records', accent: 'emerald', icon: 'K' },
  { key: 'difficulty_profiles', label: 'Difficulty Profiles', description: 'Easy, moderate and hard profiles', table: 'difficulty_profiles', accent: 'rose', icon: 'D' },
  { key: 'groq_pending_pyqs', label: 'Groq mapping pending', description: 'Subject, topic and subtopic classification is pending', table: 'previous_year_questions', accent: 'orange', icon: 'G' },
  { key: 'unit_pattern_pending_pyqs', label: 'Learning Unit & Pattern mapping pending', description: 'Curriculum classification is done; Learning Unit and Question Pattern mapping is pending', table: 'previous_year_questions', accent: 'rose', icon: 'M' },
];

const accentStyles: Record<string, { icon: string; value: string; border: string }> = {
  blue: { icon: 'bg-blue-50 text-blue-700', value: 'text-blue-700', border: 'hover:border-blue-200' },
  violet: { icon: 'bg-violet-50 text-violet-700', value: 'text-violet-700', border: 'hover:border-violet-200' },
  cyan: { icon: 'bg-cyan-50 text-cyan-700', value: 'text-cyan-700', border: 'hover:border-cyan-200' },
  amber: { icon: 'bg-amber-50 text-amber-700', value: 'text-amber-700', border: 'hover:border-amber-200' },
  emerald: { icon: 'bg-emerald-50 text-emerald-700', value: 'text-emerald-700', border: 'hover:border-emerald-200' },
  rose: { icon: 'bg-rose-50 text-rose-700', value: 'text-rose-700', border: 'hover:border-rose-200' },
  orange: { icon: 'bg-orange-50 text-orange-700', value: 'text-orange-700', border: 'hover:border-orange-200' },
};

export default function KnowledgeOverviewPage() {
  const [counts, setCounts] = useState<Partial<Record<MetricKey, number>>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const loadCounts = useCallback(async (silent = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError('');

    try {
      const results = await Promise.all(
        metrics.map(async (metric) => {
          let query = supabase
            .from(metric.table)
            .select('id', { count: 'exact', head: true });

          if (metric.key === 'groq_pending_pyqs') {
            query = query.eq('groq_status', 'pending');
          } else if (metric.key === 'unit_pattern_pending_pyqs') {
            query = query.eq('groq_status', 'completed').eq('mapping_status', 'pending');
          }

          const { count, error: queryError } = await query;
          if (queryError) throw new Error(`${metric.label}: ${queryError.message}`);
          return [metric.key, count ?? 0] as const;
        })
      );

      setCounts(Object.fromEntries(results) as Record<MetricKey, number>);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load overview counts.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts]);

  const lastUpdated = 'Live database counts';

  return (
    <main className="mx-auto min-h-screen w-full max-w-[1500px] bg-slate-50 p-4 text-slate-800 md:p-8">
      <header className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.16em] text-blue-700">
            <span className="rounded-full bg-blue-100 px-3 py-1">Knowledge Studio</span>
            <span className="text-slate-300">/</span>
            <span className="text-slate-500">Overview</span>
          </div>
          <h1 className="text-3xl font-black tracking-tight text-slate-950 md:text-4xl">Knowledge Overview</h1>
          <p className="mt-2 text-sm text-slate-500">A live snapshot of curriculum, knowledge coverage, and PYQ mapping backlog.</p>
        </div>
        <button
          type="button"
          onClick={() => void loadCounts(true)}
          disabled={loading || refreshing}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60"
        >
          <svg className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M20 7v5h-5M4 17v-5h5M5.6 9A7 7 0 0 1 18 6l2 2M4 16l2 2a7 7 0 0 0 12.4-3" />
          </svg>
          {refreshing ? 'Refreshing…' : 'Refresh counts'}
        </button>
      </header>

      {error && (
        <div role="alert" className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span className="font-bold">Could not load all metrics.</span> {error}
          <button type="button" onClick={() => void loadCounts()} className="ml-2 font-bold underline">Try again</button>
        </div>
      )}

      <section aria-label="Knowledge base counts" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {metrics.map((metric) => {
          const style = accentStyles[metric.accent];
          const value = counts[metric.key];
          return (
            <article key={metric.key} className={`rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${style.border}`}>
              <div className="flex items-start justify-between gap-4">
                <div className={`flex h-10 w-10 items-center justify-center rounded-xl text-sm font-black ${style.icon}`}>
                  {metric.icon}
                </div>
                {(metric.key === 'groq_pending_pyqs' || metric.key === 'unit_pattern_pending_pyqs') && (
                  <span className="rounded-full bg-orange-50 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-orange-700">Needs attention</span>
                )}
              </div>
              <p className="mt-5 text-sm font-semibold text-slate-500">{metric.label}</p>
              <p className={`mt-1 text-3xl font-black tracking-tight tabular-nums ${style.value}`}>
                {loading ? <span className="inline-block h-9 w-24 animate-pulse rounded-lg bg-slate-100 align-middle" /> : (value ?? '—').toLocaleString()}
              </p>
              <p className="mt-2 text-xs text-slate-400">{metric.description}</p>
            </article>
          );
        })}
      </section>

      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-bold text-slate-900">PYQ mapping queues</h2>
            <p className="mt-1 text-sm text-slate-500">
              The two queues are counted independently: Groq classification first, then Learning Unit and Question Pattern mapping after Groq is complete.
            </p>
          </div>
          <Link href="/pyq-pipeline" className="text-sm font-bold text-blue-700 hover:text-blue-800 hover:underline">
            Open PYQ pipeline →
          </Link>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-slate-500">
          <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-emerald-500" /> Connected to Supabase</span>
          <span>Counts refresh on page load or with Refresh counts.</span>
        </div>
      </section>
    </main>
  );
}
