/**
 * The line a receipt prints for a sale: the course, and the plan that was bought.
 *
 * A course can carry several plans with the same price, so the course name alone does not say
 * what the student actually paid for. The plan label is printed next to the course when the
 * order recorded one, and the line stays the course name alone for older orders that have none.
 */
export function receiptLineDescription(subjectName: string | null | undefined, planLabel?: string | null): string {
  const subject = (subjectName ?? '').trim() || '-';
  const plan = (planLabel ?? '').trim();
  return plan ? `${subject} — ${plan}` : subject;
}
