import { REPORT_TABS, type ReportTab } from '../../../stores/reportStore'

/** A report's heading: the name the report list opened it by. Nine reports
 *  had a second name here, and two of them read almost alike ("Where it
 *  went", "Where the money went"). */
export function ReportTitle({ report }: { report: ReportTab }) {
  return (
    <h2 className="report-section__title">{REPORT_TABS.find((t) => t.id === report)?.label}</h2>
  )
}
