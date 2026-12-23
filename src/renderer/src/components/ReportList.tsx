import {
  reportLabels,
  type ReportEntry,
  type ReportKind,
} from '../../../shared/transfer/report.ts';

const kinds = Object.keys(reportLabels) as ReportKind[];

/** Everything that an import or export left out or changed. */
export function ReportList({ entries }: { entries: readonly ReportEntry[] }) {
  return kinds.map((kind) => {
    const list = entries.filter((entry) => entry.kind === kind);
    if (list.length === 0) return null;
    return (
      <section key={kind} aria-label={reportLabels[kind]} className="select-text">
        <h3 className="mb-1 font-semibold">{reportLabels[kind]}</h3>
        <ul className="space-y-1.5">
          {list.map(({ message, places, count }) => (
            <li key={message} className="rounded border border-line px-2.5 py-1.5">
              <p className="wrap-anywhere">{message}</p>
              {places.length === 1 && (
                <p className="text-xs wrap-anywhere text-muted">{places[0]}</p>
              )}
              {places.length > 1 && (
                <details className="text-xs text-muted">
                  <summary className="cursor-default">In {count} places</summary>
                  <ul className="mt-1 space-y-0.5 pl-3">
                    {places.map((place) => (
                      <li key={place} className="wrap-anywhere">
                        {place}
                      </li>
                    ))}
                    {count > places.length && <li>and more</li>}
                  </ul>
                </details>
              )}
            </li>
          ))}
        </ul>
      </section>
    );
  });
}
