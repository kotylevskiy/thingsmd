const { test } = require('node:test');
const assert = require('node:assert/strict');
const { search } = require('../plugin/search/search-model.cjs');
const task = (id, meta = {}, body = '') => ({
  file: { path: '.thingsmd-storage/' + id + '.md' },
  meta: { id, type: 'thingsmd-task', title: id, ...meta },
  body,
});
const opts = { today: '2026-10-16', settings: { logbook: 'daily' } };
test('Quick find searches descriptions, checklists, and Logbook together and places Trash matches last', () => {
  const rows = [
    task('active', {}, 'secret'),
    task('check', { checklist: [{ text: 'secret' }] }),
    task('logged', { status: 'done', loggedAt: '2026-10-15' }, 'secret'),
    { ...task('deleted', { title: 'secret', deleted: true }), references: ['A.md', 'B.md'] },
  ];
  assert.deepEqual(
    search(rows, 'secret', opts).map((r) => r.id),
    ['active', 'check', 'logged', 'deleted'],
  );
});
test('title matches rank ahead of matches from descriptions or checklists', () => {
  const rows = [
    task('Agenda', {}, 'trip budget'),
    task('Review budget for trip'),
    task('Trip budget draft'),
    task('Trip budget'),
  ];
  assert.deepEqual(
    search(rows, ' trip budget ', opts).map((result) => result.title),
    ['Trip budget', 'Trip budget draft', 'Review budget for trip', 'Agenda'],
  );
});

test('Quick find includes project navigation and preserves each reference context', () => {
  const p = { file: { path: 'Trip.md' }, meta: { type: 'thingsmd-project', title: 'Trip' } };
  const t = task('Tickets');
  t.references = ['Trip.md', 'Other.md'];
  const rows = [p, t];
  assert.equal(search(rows, 'Trip', opts)[0].kind, 'project');
  assert.deepEqual(
    search(rows, 'Tickets', opts).map((r) => r.path),
    ['Trip.md', 'Other.md'],
  );
});
test('Quick find keeps legacy project aliases and deduplicates matching reference paths', () => {
  const rows = [
    { file: { path: 'A.md' }, meta: { type: 'thingsmd-project', title: 'Alpha', id: 'shared' } },
    { file: { path: 'B.md' }, meta: { type: 'thingsmd-project', title: 'Beta', id: 'shared' } },
    { ...task('Tickets', { project: 'shared' }), references: ['B.md'] },
  ];
  assert.deepEqual(
    search(rows, 'Tickets', opts).map(({ path }) => path),
    ['B.md', 'A.md'],
  );
  for (const title of ['Alpha', 'Beta']) assert.equal(search(rows, title, opts)[0].kind, 'project');
});
test('Quick find respects hidden Inbox/Trash and ranks exact titles first', () => {
  assert.ok(
    !search([task('deleted', { deleted: true })], '', {
      ...opts,
      settings: { captureDestination: 'daily-note', trashRetention: 'immediately' },
    }).some((r) => ['inbox', 'trash'].includes(r.page)),
  );
  assert.equal(search([task('train'), task('train tickets')], 'train', opts)[0].title, 'train');
});

test('disabled Waiting For disappears from search and waiting tasks use ordinary contexts', () => {
  const options = { ...opts, settings: { enableWaiting: false } };
  const rows = [
    task('Unfiled', { is_waiting: true }),
    task('Actionable', { when: 'anytime', is_waiting: true }),
  ];
  assert.equal(
    search(rows, '', options).some((result) => result.page === 'waiting'),
    false,
  );
  assert.equal(search(rows, 'Unfiled', options)[0].page, 'inbox');
  assert.equal(search(rows, 'Actionable', options)[0].page, 'anytime');
});

test('canceled tasks retain a distinct icon in Logbook search', () => {
  const rows = [
    task('canceled', { status: 'canceled', completed: '2026-10-01', loggedAt: '2026-10-01' }),
  ];
  assert.equal(search(rows, 'canceled', opts)[0].icon, 'square-x');
});
