export * from '../../../../packages/shared/floorplan.js'

// The wide studio needs enough width for the three inward-facing desks.
// A portrait tablet uses the same aisle as a phone.
export function portraitLayout(count: number, width: number, height: number) {
  return width / height < (count === 3 ? 0.9 : 0.735)
}
