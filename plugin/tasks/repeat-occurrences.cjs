const { availableDate, nextDate, validate } = require('./repeat-model.cjs');
const { isFinished } = require('./task-status.cjs');
const { dayKey, startOfDay, validTimeZone } = require('../shared/vault-time.cjs');
const { validDate } = require('../shared/local-date.cjs');
const { applySchedulePolicy } = require('./task-schedule.cjs');

const validId = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value);

// Trashing an open copy skips it. Trashing a finished copy later must not
// move the series away from its original completion day.
function advanceWaiting(rule, meta, timeZone) {
  const skipped = meta?.deleted && !isFinished(meta);
  const value = skipped ? meta.deletedAt : isFinished(meta) && meta.completed;
  if (!value) return rule;
  const stamp = new Date(value);
  if (!Number.isFinite(+stamp)) return rule;
  const day = dayKey(stamp, timeZone);
  // An early skip must not reuse the deleted occurrence's date-based ID.
  const after = skipped && meta.repeatDate > day ? meta.repeatDate : day;
  return { ...rule, waitingFor: null, next: nextDate(rule, after) };
}

function occurrence(template, rule, timeZone) {
  const nominal = rule.next;
  const id = `repeat-${template.meta.id}-${rule.epoch}-${nominal}`;
  const meta = { ...template.meta };
  for (const key of [
    'repeat',
    'repeatHistory',
    'deleted',
    'deletedAt',
    'deletedFrom',
    'completed',
    'loggedAt',
  ])
    delete meta[key];
  const when = availableDate(rule);
  Object.assign(meta, {
    id,
    status: 'todo',
    created: startOfDay(when, timeZone),
    when,
    deadline: rule.deadline ? nominal : null,
    repeatSource: template.meta.id,
    repeatEpoch: rule.epoch,
    repeatDate: nominal,
    order: (Number(meta.order) || 0) - 0.001,
    checklist: (meta.checklist || []).map((item) => ({ ...item, done: false })),
  });
  const path = template.file.path.replace(/[^/]+$/, id + '.md');
  return {
    file: { path, basename: id, virtual: true },
    meta: applySchedulePolicy({}, meta, when, { creating: true }),
    body: template.body,
  };
}

// Start at the persisted cursor: older releases have already materialized
// everything before it. A real occurrence always wins, including Trash.
function projectOccurrences(records, today, timeZone) {
  const byId = new Map(records.map((task) => [task.meta.id, task]));
  // Once a successor has been acted on, reopening an older completion cannot
  // detach that successor from its series. A saved successor can also sync first.
  const latestSaved = new Map();
  for (const { meta } of records) {
    if (!meta.repeatSource || !validDate(meta.repeatDate)) continue;
    const key = JSON.stringify([meta.repeatSource, meta.repeatEpoch]);
    if (!latestSaved.has(key) || latestSaved.get(key).repeatDate < meta.repeatDate)
      latestSaved.set(key, meta);
  }
  const copies = [];
  function add(copy) {
    const existing = byId.get(copy.meta.id);
    if (existing) return existing;
    copies.push(copy);
    byId.set(copy.meta.id, copy);
    return copy;
  }
  const templates = records.map((task) => {
    if (!validId(task.meta.id)) return task;
    for (const past of Array.isArray(task.meta.repeatHistory) ? task.meta.repeatHistory : []) {
      if (
        !past?.rule ||
        past.meta?.id !== task.meta.id ||
        !Array.isArray(past.dates) ||
        !validId(past.rule.epoch) ||
        (past.timeZone != null && !validTimeZone(past.timeZone))
      )
        continue;
      for (const date of past.dates) {
        if (!validDate(date)) continue;
        add(
          occurrence(
            { file: task.file, meta: past.meta, body: past.body },
            { ...past.rule, next: date },
            past.timeZone,
          ),
        );
      }
    }
    if (!task.meta.repeat || task.meta.deleted) return task;
    let rule = task.meta.repeat;
    try {
      validate(rule);
    } catch {
      return task;
    }
    if (rule.paused || !validId(rule.epoch)) return task;
    const dates = [];
    const visited = new Set();
    const previous = byId.get(rule.waitingFor || rule.lastCopy);
    const latest = latestSaved.get(JSON.stringify([task.meta.id, rule.epoch]));
    if (
      rule.mode === 'completion' &&
      latest &&
      ((rule.next && latest.repeatDate > rule.next) ||
        (rule.waitingFor && latest.repeatDate > previous?.meta.repeatDate))
    ) {
      rule = { ...rule, next: null, lastCopy: latest.id, waitingFor: latest.id };
    }
    if (
      rule.mode === 'completion' &&
      previous &&
      !previous.meta.deleted &&
      !isFinished(previous.meta) &&
      rule.next
    )
      rule = { ...rule, waitingFor: previous.meta.id, next: null };
    while (true) {
      if (rule.waitingFor) {
        rule = advanceWaiting(rule, byId.get(rule.waitingFor)?.meta, timeZone);
        if (rule.waitingFor) break;
      }
      if (!rule.next || availableDate(rule) > today) break;
      if (visited.has(rule.next)) break;
      visited.add(rule.next);
      const id = `repeat-${task.meta.id}-${rule.epoch}-${rule.next}`;
      const copy = byId.get(id) || add(occurrence(task, rule, timeZone));
      if (copy.file.virtual) dates.push(rule.next);
      const fixed = rule.mode === 'regular';
      rule = {
        ...rule,
        lastCopy: copy.meta.id,
        waitingFor: fixed ? null : copy.meta.id,
        next: fixed ? nextDate(rule, rule.next) : null,
      };
    }
    if (rule === task.meta.repeat) return task;
    return {
      ...task,
      meta: { ...task.meta, repeat: rule, when: availableDate(rule) },
      pendingDates: dates,
    };
  });
  return templates.concat(copies);
}

// A user editing a series can change its cursor, title, or notes. Keep the
// already-due untouched dates with their old template in that same edit.
function preservePending(raw, projected, next, timeZone) {
  if (!projected.pendingDates?.length) return next;
  const { repeat: rule, repeatHistory = [], ...meta } = raw.meta;
  return {
    ...next,
    meta: {
      ...next.meta,
      repeatHistory: [
        ...(next.meta.repeatHistory ?? repeatHistory),
        { dates: projected.pendingDates, rule, meta, body: raw.body, timeZone },
      ],
    },
  };
}
module.exports = { occurrence, projectOccurrences, preservePending, advanceWaiting };
