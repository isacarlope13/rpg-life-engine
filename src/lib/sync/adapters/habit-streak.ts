/**
 * Cálculo determinista de rachas de hábitos (YYYY-MM-DD en America/Bogota).
 * Puramente funcional: cero efectos sobre GP, XP o recompensas.
 */
export function computeHabitStreak(
  occurrenceDates: Iterable<string>,
  referenceDateIso: string
): { currentStreak: number; longestStreak: number; uniqueDays: number } {
  const valid = [...new Set([...occurrenceDates].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort();
  if (valid.length === 0) return { currentStreak: 0, longestStreak: 0, uniqueDays: 0 };

  const toDayNum = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
  const nums = valid.map(toDayNum);
  const set = new Set(nums);

  let longest = 1;
  let run = 1;
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] === nums[i - 1] + 1) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }

  let refDay = toDayNum(referenceDateIso.slice(0, 10));
  if (!set.has(refDay) && set.has(refDay - 1)) refDay -= 1;
  let current = 0;
  while (set.has(refDay - current)) current += 1;

  return { currentStreak: current, longestStreak: longest, uniqueDays: valid.length };
}
