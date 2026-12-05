export function clean(value: any): any {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, clean(entry)]));
  }
  return value;
}

export function numerize<T extends Record<string, any>>(rows: T[], fields: string[]): T[] {
  return rows.map((row) => ({
    ...row,
    ...Object.fromEntries(fields.filter((field) => row[field] !== null && row[field] !== undefined).map((field) => [field, Number(row[field])])),
  }) as T);
}
