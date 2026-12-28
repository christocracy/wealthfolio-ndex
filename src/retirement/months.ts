/** Months are "YYYY-MM" strings, or a count of months since year 0. */
export const monthNumber = (month: string): number => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return y * 12 + m - 1;
};
export const monthName = (n: number): string => `${String(Math.floor(n / 12)).padStart(4, "0")}-${String((n % 12) + 1).padStart(2, "0")}`;
export const isMonth = (text: string): boolean => /^(19|20|21)\d\d-(0[1-9]|1[0-2])$/.test(text);
