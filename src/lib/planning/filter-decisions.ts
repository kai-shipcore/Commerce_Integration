/**
 * Filters rows, judging each row once and keeping the answer.
 *
 * A grid's column filters are applied when the user presses Apply, not every
 * time a value changes: a row that passed stays while it is being edited, and
 * a row that failed stays hidden, until the caller asks again. `decisions` is
 * that memory, one pass / fail per row id. The caller owns it and starts a new
 * Map whenever the rows are to be judged afresh.
 *
 * Rows not judged yet (rows a search or a toolbar filter has just brought in)
 * are judged now, on their current values, and remembered.
 *
 * `remember: false` is for a moment when the values are known to be
 * incomplete, such as figures still being computed after a load. Rows already
 * judged keep their answer; the others are filtered on what there is, and
 * judged properly on a later call.
 */
export function filterRowsKeepingDecisions<Row>(
  rows: Row[],
  decisions: Map<string, boolean>,
  getRowId: (row: Row) => string,
  evaluate: (rows: Row[]) => Row[],
  remember = true,
): Row[] {
  const undecided = rows.filter((row) => !decisions.has(getRowId(row)));
  const passing = new Set(undecided.length ? evaluate(undecided) : []);
  if (remember) {
    for (const row of undecided) decisions.set(getRowId(row), passing.has(row));
  }
  return rows.filter((row) => decisions.get(getRowId(row)) ?? passing.has(row));
}
