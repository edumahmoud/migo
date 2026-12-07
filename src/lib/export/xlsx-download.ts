'use client';

import { supabase } from '@/lib/supabase';
import type { ExportSpec } from './xlsx-spec';

/**
 * Downloads a workbook built by the server, so the file the user gets is styled
 * exactly like the ones generated on the server side. Same click, same file name.
 */
export async function downloadXlsx(spec: ExportSpec): Promise<void> {
  const { data: { session } } = await supabase.auth.getSession();
  const response = await fetch('/api/export/xlsx', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: JSON.stringify(spec),
  });
  if (!response.ok) throw new Error(`export failed: ${response.status}`);

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = spec.fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * A sheet from a list of row objects: the first object's keys are the header
 * row, in the order the export built them.
 */
export function objectsToSheet(name: string, list: Array<Record<string, unknown>>): import('./xlsx-spec').SheetSpec {
  const headers = list.length > 0 ? Object.keys(list[0]) : [];
  const rows = list.map((row) => headers.map((key) => {
    const value = row[key];
    return value === undefined || value === null ? null : (value as string | number);
  }));
  return { name, headers, rows };
}
