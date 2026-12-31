import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGradebookSummary } from '../functions/_lib/webtess.js';
import { countedGrade, sortGrades } from '../public/spreadsheet.js';
import { predictCourseScore } from '../public/prediction.js';

const precalculus = parseGradebookSummary([
  '12003\tPrecalculus 12\t801\tMain spreadsheet\t80',
  '<pubmark>\t1\t0\t2\t8\t0\t0\t100%\t80%\t...\tTest\t10',
  '12003\tPrecalculus 12\t802\tMain spreadsheet\t90',
  '<pubmark>\t1\t0\t2\t9\t0\t0\t100%\t90%\t...\tTest\t10'
].join('\n'));

test('switching Precalculus sheets changes the total and isolates identical assignment IDs and weights', () => {
  const initial = structuredClone(precalculus);
  const second = countedGrade(precalculus, '802');
  assert.equal(second.score, 90);
  assert.equal(second.assignments.length, 1);
  assert.equal(predictCourseScore(second, 'weight:100', 100).score, 95);
  assert.equal(countedGrade(precalculus, '801').score, 80);
  assert.deepEqual(precalculus, initial);
});

test('a missing preference falls back to the first published average, including zero', () => {
  const grade = { ...precalculus, spreadsheets: [{ id: '801', score: null }, { id: '802', score: 0 }] };
  assert.equal(countedGrade(grade, 'gone').score, 0);
  assert.equal(countedGrade(grade).countedSpreadsheetId, '802');
  const blank = countedGrade(grade, '801');
  assert.equal(blank.score, null);
  assert.equal(blank.assignments.length, 1);
  assert.equal(predictCourseScore(blank, 'weight:100', 100), null);
  assert.equal(countedGrade({ score: 78 }).score, 78);
});

test('keeps a second multiline Precalculus header and its published average together', () => {
  const parsed = parseGradebookSummary([
    '12003\nPrecalculus 12\n801\nMain spreadsheet\n80',
    '<pubmark>\t1\t0\t2\t8\t0\t0\t100%\t80%\t...\tTest\t10',
    '12003\nPrecalculus 12\n802\nMain spreadsheet\n90',
    '<pubmark>\t1\t0\t2\t9\t0\t0\t100%\t90%\t...\tExam\t10'
  ].join('\n'));
  const selected = countedGrade(parsed, '802');
  assert.equal(selected.score, 90);
  assert.deepEqual(selected.assignments.map((item) => item.category), ['Exam']);
});

test('WebTESS sends a single course prefix and two stavg rows with the same title', () => {
  const parsed = parseGradebookSummary([
    '12003\tPrecalculus 12',
    '<stavg>\t801\tMain spreadsheet\t81.2',
    '<pubmark>\t1\t0\t2\t8\t0\t0\t25%\t80%\t...\tQuiz\t10',
    '<stavg>\t802\tMain spreadsheet\t92.4',
    '<pubmark>\t1\t0\t2\tEXC\t0\t0\t15%\tEXC\t...\tQuiz\t10',
    '<pubmark>\t2\t0\t2\t9\t0\t0\t30%\t90%\t...\tExam\t10'
  ].join('\r\n'));
  assert.equal(parsed.score, 81.2);
  assert.deepEqual(parsed.spreadsheets.map(s => [s.id, s.score]), [['801',81.2],['802',92.4]]);
  const second = countedGrade(parsed, '802');
  assert.equal(second.assignments.length, 2);
  assert.equal(second.assignments[0].excused, true);
  assert.equal(predictCourseScore(second, 'weight:25', 100), null);
  assert.equal(predictCourseScore(second, 'weight:30', 100).score, 93.9);
});

test('sprdheading opens an unpublished sheet without inheriting the preceding mark', () => {
  const parsed = parseGradebookSummary([
    '<stavg>\t801\tMain spreadsheet\t88',
    '<pubmark>\t1\t0\t2\t8\t0\t0\t25%\t80%\t...\tQuiz\t10',
    '<sprdheading>\tNext term',
    '<pubmark>\t2\t0\t2\t9\t0\t0\t30%\t90%\t...\tExam\t10'
  ].join('\n'));
  assert.deepEqual(parsed.spreadsheets.map(s => s.score), [88, null]);
  assert.equal(countedGrade(parsed, parsed.spreadsheets[1].id).assignments[0].category, 'Exam');
});

test('sortGrades orders numeric scores descending, ties alphabetically, and places unpublished scores last', () => {
  const sorted = sortGrades([
    { subject: 'Art', score: null },
    { subject: 'Physics', score: 88 },
    { subject: 'Biology', score: 88 },
    { subject: 'Chemistry', score: 95 },
    { subject: 'Advisor', score: null }
  ]);
  assert.deepEqual(sorted.map((g) => g.subject), ['Chemistry', 'Biology', 'Physics', 'Advisor', 'Art']);
});
