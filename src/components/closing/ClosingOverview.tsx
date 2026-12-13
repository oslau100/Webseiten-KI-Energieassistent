import { Button } from "@/components/ui/button";

export type OverviewRow = { key: string; label: string; value: string; pending: boolean; edit?: () => void };

export function ClosingOverview({ rows, editLabel, emptyLabel, locked }: {
  rows: OverviewRow[]; editLabel: string; emptyLabel: string; locked: boolean;
}) {
  if (!rows.length) return <p className="closing-overview-empty">{emptyLabel}</p>;
  return <ul className="closing-overview">
    {rows.map(row => <li key={row.key} className="closing-overview-row">
      <dl>
        <dt>{row.label}</dt>
        <dd><bdi>{row.value}</bdi></dd>
      </dl>
      {row.edit && <Button type="button" className="closing-overview-edit" disabled={locked}
        aria-label={`${editLabel}: ${row.label}`} onClick={row.edit}>{editLabel}</Button>}
    </li>)}
  </ul>;
}
