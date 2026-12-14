/**
 * Every row of a paged list, one page after another — for downloads, where leaving rows out silently would be worse than
 * waiting. Stops when the server's total is reached, or if a page comes back empty (records removed meanwhile).
 */
export async function fetchAllPages<T>(load: (page: number) => Promise<{ rows: T[]; total: number }>): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const { rows, total } = await load(page);
    all.push(...rows);
    if (rows.length === 0 || all.length >= total) return all;
  }
}
