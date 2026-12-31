// Keep the complete gradebook for exports and history. Calculations receive
// just one published average and the assignments that produced it.
export function countedGrade(grade, preferredId) {
  const sheets = grade.spreadsheets;
  if (!sheets?.length) return grade;
  const sheet = sheets.find((item) => item.id === preferredId)
    || sheets.find((item) => Number.isFinite(item.score))
    || sheets[0];
  return {
    subject: grade.subject,
    countedSpreadsheetId: sheet.id,
    score: sheet.score,
    assignments: grade.assignments.filter((item) => item.spreadsheetId === sheet.id)
  };
}

export function sortGrades(grades) {
  return [...grades].sort((a, b) => {
    if (Number.isFinite(a.score) !== Number.isFinite(b.score)) return Number.isFinite(a.score) ? -1 : 1;
    return Number.isFinite(a.score)
      ? b.score - a.score || a.subject.localeCompare(b.subject)
      : a.subject.localeCompare(b.subject);
  });
}
