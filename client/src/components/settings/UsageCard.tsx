import { Loader2 } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useMyUsage, type UsageTotals } from '@/lib/queries';
import { timeAgo } from '@/lib/format';

const FEATURE_LABELS: Record<string, string> = {
  course_creation: 'Creating courses',
  course_rebuild: 'Rebuilding courses',
  course_sources: 'Adding material',
  test_generation: 'Module tests',
  exam_generation: 'Course exams',
  analysis: 'Test analysis',
  formatting: 'Formatting modules',
  ocr: 'Reading scanned pages',
  other: 'Other',
};

/** AI costs are fractions of a cent: show enough digits to see them */
function usd(n: number): string {
  if (n === 0) return '$0.00';
  if (n < 0.0001) return '< $0.0001';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

function Period({ label, t }: { label: string; t: UsageTotals }) {
  return (
    <div className="rounded-lg border border-studywise-gray-200 p-4">
      <dt className="text-xs font-medium uppercase tracking-wide text-studywise-gray-500">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold text-studywise-gray-900">{usd(t.listCostUsd)}</dd>
      <dd className="mt-1 text-xs text-studywise-gray-500">
        {t.requests} {t.requests === 1 ? 'request' : 'requests'} · charged {usd(t.costUsd)}
      </dd>
    </div>
  );
}

/**
 * The signed-in user's AI usage and what it cost. "Cost" is at paid list
 * prices (what it would cost without free tiers); "charged" is what was
 * actually billed.
 */
export function UsageCard() {
  const { data, isPending, isError, refetch, isFetching } = useMyUsage();

  return (
    <Card className="shadow-sm border-studywise-gray-200 mb-6">
      <div className="flex items-center justify-between px-6 py-4 border-b border-studywise-gray-200">
        <h2 className="text-lg font-semibold text-studywise-gray-900">AI usage</h2>
        {isFetching && !isPending && <Loader2 className="h-4 w-4 animate-spin text-studywise-gray-400" aria-label="Refreshing" />}
      </div>
      <CardContent className="p-6">
        {isPending ? (
          <div className="flex items-center gap-2 text-sm text-studywise-gray-500" aria-busy="true">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Loading usage…
          </div>
        ) : isError && !data ? (
          <p className="text-sm text-studywise-gray-600">
            Could not load your usage.{' '}
            <Button variant="link" className="h-auto p-0" onClick={() => void refetch()}>
              Try again
            </Button>
          </p>
        ) : !data?.totals ? (
          <p className="text-sm text-studywise-gray-600">Usage tracking isn't switched on yet.</p>
        ) : data.totals.allTime.requests === 0 ? (
          <p className="text-sm text-studywise-gray-600">No AI usage yet. Create a course or take a test to see it here.</p>
        ) : (
          <>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Period label="Today" t={data.totals.today} />
              <Period label="Last 30 days" t={data.totals.last30Days} />
              <Period label="All time" t={data.totals.allTime} />
            </dl>

            {data.byFeature.length > 0 && (
              <div className="mt-6 overflow-x-auto">
                <table className="w-full text-sm">
                  <caption className="mb-2 text-left text-xs font-medium uppercase tracking-wide text-studywise-gray-500">
                    Last 30 days by feature
                  </caption>
                  <thead>
                    <tr className="border-b border-studywise-gray-200 text-left text-studywise-gray-500">
                      <th scope="col" className="py-2 pr-4 font-medium">Feature</th>
                      <th scope="col" className="py-2 pr-4 text-right font-medium">Requests</th>
                      <th scope="col" className="hidden py-2 pr-4 text-right font-medium sm:table-cell">Tokens in / out</th>
                      <th scope="col" className="py-2 text-right font-medium">Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-studywise-gray-100">
                    {data.byFeature.map((f) => (
                      <tr key={f.feature}>
                        <td className="py-2 pr-4 text-studywise-gray-900">
                          {FEATURE_LABELS[f.feature] ?? f.feature}
                          {f.failed > 0 && <span className="ml-2 text-xs text-amber-700">{f.failed} failed</span>}
                        </td>
                        <td className="py-2 pr-4 text-right tabular-nums">{f.requests}</td>
                        <td className="hidden py-2 pr-4 text-right tabular-nums text-studywise-gray-600 sm:table-cell">
                          {tokens(f.inputTokens)} / {tokens(f.outputTokens)}
                        </td>
                        <td className="py-2 text-right tabular-nums">{usd(f.listCostUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <p className="mt-4 text-xs text-studywise-gray-500">
              Cost is at paid AI prices. “Charged” is what was actually billed, which is lower while free tiers cover part of it.
              {data.lastUsedAt && ` Last used ${timeAgo(data.lastUsedAt)}.`}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
