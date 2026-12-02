import { z } from 'zod';

export const EXPENSE_CATEGORIES = ['hosting', 'domain', 'sms_otp', 'apis', 'marketing', 'salaries', 'other'] as const;
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const ExpenseSchema = z.object({
  title: z.string().trim().min(1).max(120),
  category: z.enum(EXPENSE_CATEGORIES),
  amount: z.number().min(0).max(100_000_000),
  expense_date: dateStr,
  recurrence: z.enum(['none', 'monthly', 'yearly']).default('none'),
  recurrence_end: dateStr.nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

