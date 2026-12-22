import { Fragment } from 'react'

/** A backup file's name with a break opportunity after each hyphen, so a
 *  narrow column wraps it at its parts (`igab-attachments-` /
 *  `20260817-005854.tar.gz`) and never mid-word. The text is unchanged:
 *  `<wbr>` adds no characters. */
export function BackupFileName({ name }: { name: string }) {
  return (
    <span className="bkp-table__file">
      {name.split(/(?<=-)/).map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </span>
  )
}
