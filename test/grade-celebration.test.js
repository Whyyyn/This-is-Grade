import test from 'node:test';
import assert from 'node:assert/strict';
import { allNewGradesPerfect, isPerfectNewGrade } from '../public/grade-celebration.js';

const grade = (scorePercent) => ({ type: 'new-assignment', newItem: { scorePercent } });
const deleted = { type: 'deleted-assignment', oldItem: { scorePercent: 100 } };

test('only exact new perfect grades get individual badges', () => {
  const changes = [grade(100), grade(99.999), grade(101), deleted, grade(100)];
  assert.deepEqual(changes.map(isPerfectNewGrade), [true, false, false, false, true]);
});

test('reveal-all requires a nonempty list of exclusively perfect new grades', () => {
  assert.equal(allNewGradesPerfect([]), false);
  assert.equal(allNewGradesPerfect([grade(100)]), true);
  assert.equal(allNewGradesPerfect([grade(100), grade(100)]), true);
  for (const other of [grade(85), grade(99.999), grade(null), deleted]) {
    assert.equal(allNewGradesPerfect([grade(100), other]), false);
  }
});
