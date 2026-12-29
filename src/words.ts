/** "1 row", "2 rows" or "1,234 activities". */
export const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-CA")} ${n === 1 ? one : many}`;
export const activityCount = (n: number): string => count(n, "activity", "activities");
