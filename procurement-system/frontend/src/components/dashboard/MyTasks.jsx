// "My tasks": what the signed-in person has to do next (GET /api/tasks), grouped,
// with counts, the oldest items first and a link to the page where it is done.
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, ListTodo } from 'lucide-react';
import api, { background } from '../../api/axios';
import { usePolling } from '../../hooks';
import { cn, dataOf } from '../../lib/utils';

const TONE = {
  red: { dot: 'bg-red-500', count: 'bg-red-50 text-red-700 border-red-200' },
  amber: { dot: 'bg-amber-500', count: 'bg-amber-50 text-amber-800 border-amber-200' },
  brand: { dot: 'bg-brand-600', count: 'bg-brand-50 text-brand-700 border-brand-200' },
  slate: { dot: 'bg-slate-400', count: 'bg-slate-50 text-slate-600 border-slate-200' },
};

export default function MyTasks({ className = '', compact = false }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(dataOf(await api.get('/tasks', background), { total: 0, groups: [] }));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  usePolling(load, 60000);

  if (failed && !data) return null;

  return (
    <section className={cn('surface p-5 sm:p-6', className)} aria-labelledby="my-tasks-title">
      <div className="flex items-center justify-between gap-3 mb-4">
        <h2 id="my-tasks-title" className="flex items-center gap-2 text-base font-bold text-slate-900">
          <ListTodo className="w-5 h-5 text-brand-600" /> My tasks
          {data?.total ? <span className="ml-1 rounded-full bg-brand-600 text-white text-xs font-semibold px-2 py-0.5 tabular">{data.total}</span> : null}
        </h2>
      </div>

      {!data ? (
        <div className="grid gap-3 sm:grid-cols-2"><div className="skeleton h-24 rounded-xl" /><div className="skeleton h-24 rounded-xl" /></div>
      ) : data.groups.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3">
          <CheckCircle2 className="w-4 h-4" /> Nothing waiting for you. You are all caught up.
        </p>
      ) : (
        <div className={cn('grid gap-3', compact ? 'sm:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-3')}>
          {data.groups.map((g) => {
            const tone = TONE[g.tone] || TONE.brand;
            return (
              <div key={g.key} className="rounded-xl border border-slate-200 p-4 flex flex-col">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                      <span className={cn('w-2 h-2 rounded-full shrink-0', tone.dot)} aria-hidden /> {g.title}
                    </p>
                    {g.hint && <p className="text-xs text-slate-500 mt-0.5">{g.hint}</p>}
                  </div>
                  <span className={cn('shrink-0 rounded-full border text-xs font-bold px-2 py-0.5 tabular', tone.count)}>{g.count}</span>
                </div>
                <ul className="mt-3 space-y-1.5 flex-1">
                  {g.items.map((i) => (
                    <li key={`${g.key}-${i.id}`}>
                      <Link to={i.link || g.link} className="group flex items-baseline justify-between gap-2 rounded-lg px-2 py-1.5 -mx-2 hover:bg-slate-50">
                        <span className="font-mono text-[12.5px] font-semibold text-brand-700 shrink-0">{i.title}</span>
                        <span className="text-xs text-slate-500 truncate text-right">{i.meta}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
                {g.count > g.items.length && (
                  <Link to={g.link} className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-brand-600 hover:text-brand-700">
                    See all {g.count} <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
