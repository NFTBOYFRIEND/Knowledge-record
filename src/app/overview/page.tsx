'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';

type EntityKey =
  | 'subjects'
  | 'topics'
  | 'subtopics'
  | 'learning_units'
  | 'question_patterns'
  | 'difficulty_profiles'
  | 'knowledge_records';

type MappingKey =
  | 'subject_id'
  | 'topic_id'
  | 'subtopic_id'
  | 'learning_unit_id'
  | 'question_pattern_id';

type Counts = Record<EntityKey, number> & {
  pyqTotal: number;
  mapping: Record<MappingKey, { mapped: number; remaining: number }>;
  fullyTaxonomyMapped: number;
};

const entityCards: { key: EntityKey; label: string; note: string; tone: string; mark: string }[] = [
  { key: 'subjects', label: 'Subjects', note: 'Top-level curriculum areas', tone: 'blue', mark: 'S' },
  { key: 'topics', label: 'Topics', note: 'Subject-level topics', tone: 'violet', mark: 'T' },
  { key: 'subtopics', label: 'Subtopics', note: 'Detailed topic divisions', tone: 'cyan', mark: 'ST' },
  { key: 'learning_units', label: 'Learning Units', note: 'Atomic learning objectives', tone: 'amber', mark: 'LU' },
  { key: 'question_patterns', label: 'Question Patterns', note: 'Reusable question structures', tone: 'emerald', mark: 'QP' },
  { key: 'difficulty_profiles', label: 'Difficulty Profiles', note: 'Difficulty definitions per pattern', tone: 'rose', mark: 'DP' },
  { key: 'knowledge_records', label: 'Knowledge Records', note: 'Verified and reference knowledge', tone: 'indigo', mark: 'KR' },
];

const mappingRows: { key: MappingKey; label: string; note: string }[] = [
  { key: 'subject_id', label: 'Subject', note: 'PYQs linked to a subject' },
  { key: 'topic_id', label: 'Topic', note: 'PYQs linked to a topic' },
  { key: 'subtopic_id', label: 'Subtopic', note: 'PYQs linked to a subtopic' },
  { key: 'learning_unit_id', label: 'Learning Unit', note: 'PYQs linked to a learning unit' },
  { key: 'question_pattern_id', label: 'Question Pattern', note: 'PYQs linked to a question pattern' },
];

const toneClasses: Record<string, string> = {
  blue: 'bg-blue-50 text-blue-700',
  violet: 'bg-violet-50 text-violet-700',
  cyan: 'bg-cyan-50 text-cyan-700',
  amber: 'bg-amber-50 text-amber-700',
  emerald: 'bg-emerald-50 text-emerald-700',
  rose: 'bg-rose-50 text-rose-700',
  indigo: 'bg-indigo-50 text-indigo-700',
};

const emptyCounts: Counts = {
  subjects: 0,
  topics: 0,
  subtopics: 0,
  learning_units: 0,
  question_patterns: 0,
  difficulty_profiles: 0,
  knowledge_records: 0,
  pyqTotal: 0,
  fullyTaxonomyMapped: 0,
  mapping: {
    subject_id: { mapped: 0, remaining: 0 },
    topic_id: { mapped: 0, remaining: 0 },
    subtopic_id: { mapped: 0, remaining: 0 },
    learning_unit_id: { mapped: 0, remaining: 0 },
    question_pattern_id: { mapped: 0, remaining: 0 },
  },
};

export default function KnowledgeOverviewPage() {
  const [counts, setCounts] = useState<Counts>(emptyCounts);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const loadCounts = useCallback(async (silent = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError('');

    try {
      const entityResults = await Promise.all(
        entityCards.map(async (item) => {
          const { count, error: queryError } = await supabase
            .from(item.key)
            .select('id', { count: 'exact', head: true });
          if (queryError) throw new Error(`${item.label}: ${queryError.message}`);
          return [item.key, count ?? 0] as const;
        })
      );

      const { count: pyqTotal, error: totalError } = await supabase
        .from('previous_year_questions')
        .select('id', { count: 'exact', head: true });
      if (totalError) throw new Error(`Previous Year Questions: ${totalError.message}`);

      // Count each foreign-key mapping independently; these counts may overlap.
      const mappingResults = await Promise.all(
        mappingRows.map(async (item) => {
          const [mappedResult, remainingResult] = await Promise.all([
            supabase.from('previous_year_questions').select('id', { count: 'exact', head: true }).not(item.key, 'is', null),
            supabase.from('previous_year_questions').select('id', { count: 'exact', head: true }).is(item.key, null),
          ]);
          if (mappedResult.error) throw new Error(`${item.label} mapped count: ${mappedResult.error.message}`);
          if (remainingResult.error) throw new Error(`${item.label} remaining count: ${remainingResult.error.message}`);
          return [item.key, { mapped: mappedResult.count ?? 0, remaining: remainingResult.count ?? 0 }] as const;
        })
      );

      const { count: fullyTaxonomyMapped, error: taxonomyError } = await supabase
        .from('previous_year_questions')
        .select('id', { count: 'exact', head: true })
        .not('subject_id', 'is', null)
        .not('topic_id', 'is', null)
        .not('subtopic_id', 'is', null);
      if (taxonomyError) throw new Error(`Taxonomy completion: ${taxonomyError.message}`);

      setCounts({
        ...emptyCounts,
        ...Object.fromEntries(entityResults),
        pyqTotal: pyqTotal ?? 0,
        mapping: { ...emptyCounts.mapping, ...Object.fromEntries(mappingResults) },
        fullyTaxonomyMapped: fullyTaxonomyMapped ?? 0,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load overview metrics.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadCounts();
    const interval = window.setInterval(() => void loadCounts(true), 30000);
    const handleFocus = () => void loadCounts(true);
    window.addEventListener('focus', handleFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', handleFocus);
    };
  }, [loadCounts]);

  const fmt = (value: number) => value.toLocaleString();
  const completion = counts.pyqTotal
    ? Math.round((counts.fullyTaxonomyMapped / counts.pyqTotal) * 100)
    : 0;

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
          <p className="mt-2 text-sm text-slate-500">Knowledge-base inventory and Previous Year Questions mapping coverage.</p>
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
          <span className="font-bold">Overview could not load completely.</span> {error}
          <button type="button" onClick={() => void loadCounts()} className="ml-2 font-bold underline">Try again</button>
        </div>
      )}

      <section aria-label="Knowledge base totals" className="mb-8">
        <div className="mb-4 flex items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Knowledge Base Inventory</h2>
            <p className="mt-1 text-sm text-slate-500">Total records currently stored in each knowledge table.</p>
          </div>
          <span className="text-xs font-medium text-slate-400">7 entities</span>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {entityCards.map((item) => (
            <article key={item.key} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
              <div className="flex items-start justify-between">
                <span className={`flex h-10 min-w-10 items-center justify-center rounded-xl px-2 text-xs font-black ${toneClasses[item.tone]}`}>{item.mark}</span>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Total records</span>
              </div>
              <p className="mt-5 text-sm font-semibold text-slate-500">{item.label}</p>
              <p className="mt-1 text-3xl font-black tracking-tight text-slate-950 tabular-nums">
                {loading ? <span className="inline-block h-9 w-24 animate-pulse rounded-lg bg-slate-100 align-middle" /> : fmt(counts[item.key])}
              </p>
              <p className="mt-2 text-xs text-slate-400">{item.note}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-4 border-b border-slate-100 px-5 py-5 md:flex-row md:items-center md:justify-between md:px-7">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-slate-900">Previous Year Questions</h2>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600">{loading ? '…' : fmt(counts.pyqTotal)} total</span>
            </div>
            <p className="mt-1 text-sm text-slate-500">Mapping coverage is calculated from populated foreign-key IDs, not status labels.</p>
          </div>
          <Link href="/pyq-pipeline" className="text-sm font-bold text-blue-700 hover:text-blue-800 hover:underline">Open PYQ pipeline →</Link>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-left">
            <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-5 py-4 font-bold md:px-7">Mapping type</th>
                <th className="px-5 py-4 text-right font-bold">Mapped</th>
                <th className="px-5 py-4 text-right font-bold">Remaining</th>
                <th className="px-5 py-4 text-right font-bold md:px-7">Coverage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {mappingRows.map((item) => {
                const row = counts.mapping[item.key];
                const pct = counts.pyqTotal ? Math.round((row.mapped / counts.pyqTotal) * 100) : 0;
                return (
                  <tr key={item.key} className="transition hover:bg-slate-50/80">
                    <td className="px-5 py-4 md:px-7">
                      <p className="text-sm font-semibold text-slate-800">{item.label}</p>
                      <p className="mt-0.5 text-xs text-slate-400">{item.note}</p>
                    </td>
                    <td className="px-5 py-4 text-right text-sm font-semibold text-emerald-700 tabular-nums">{loading ? '—' : fmt(row.mapped)}</td>
                    <td className="px-5 py-4 text-right text-sm font-bold text-amber-700 tabular-nums">{loading ? '—' : fmt(row.remaining)}</td>
                    <td className="px-5 py-4 md:px-7">
                      <div className="flex items-center justify-end gap-3">
                        <span className="text-xs font-semibold text-slate-600 tabular-nums">{loading ? '—' : `${pct}%`}</span>
                        <div className="h-2 w-24 overflow-hidden rounded-full bg-slate-100">
                          <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    </td>
                  </tr>
                );
              })}
              <tr className="bg-slate-50/60">
                <td className="px-5 py-4 md:px-7">
                  <p className="text-sm font-semibold text-slate-800">Knowledge Record</p>
                  <p className="mt-0.5 text-xs text-slate-400">No direct knowledge_record_id column exists on previous_year_questions</p>
                </td>
                <td colSpan={3} className="px-5 py-4 text-right text-xs font-semibold text-slate-500 md:px-7">Not tracked in this table</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="grid gap-4 border-t border-slate-100 bg-slate-50/70 p-5 md:grid-cols-3 md:px-7">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Taxonomy complete</p>
            <p className="mt-1 text-2xl font-black text-slate-900 tabular-nums">{loading ? '—' : fmt(counts.fullyTaxonomyMapped)}</p>
            <p className="text-xs text-slate-400">Subject + Topic + Subtopic all present</p>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Taxonomy remaining</p>
            <p className="mt-1 text-2xl font-black text-amber-700 tabular-nums">{loading ? '—' : fmt(counts.pyqTotal - counts.fullyTaxonomyMapped)}</p>
            <p className="text-xs text-slate-400">At least one taxonomy ID is missing</p>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Taxonomy completion</p>
            <p className="mt-1 text-2xl font-black text-blue-700 tabular-nums">{loading ? '—' : `${completion}%`}</p>
            <p className="text-xs text-slate-400">Based on all three taxonomy IDs</p>
          </div>
        </div>
      </section>

      <footer className="mt-5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
        <span>Connected to Supabase · auto-refresh every 30 seconds</span>
        <span>Last refresh: page load, manual refresh, or automatic interval</span>
      </footer>
    </main>
  );
}
