const { isFinished } = require('./task-status.cjs');
const { dayKey, addDays, validDate } = require('../shared/local-date.cjs');
const { nextDate, availableDate, validate, patternOnDate } = require('./repeat-model.cjs');
const { WriteQueue } = require('../shared/write-queue.cjs');
const { referenceRanges } = require('../notes/task-references.cjs');
const { noteAccess } = require('../shared/note-access.cjs');
const { occurrence, projectOccurrences } = require('./repeat-occurrences.cjs');
const { dayKey: vaultDay } = require('../shared/vault-time.cjs');

// One local writer; deterministic copy IDs make interrupted generation retryable.
module.exports = function installRepeating(plugin) {
  const writes = new WriteQueue();
  const notes = noteAccess(plugin.app);
  let disposed = false;
  plugin.register?.(() => {
    disposed = true;
  });
  const serial = (fn) =>
    writes.run('repeat', () => {
      if (!disposed) return fn();
    });
  const find = async (id) => (await plugin.taskRecords()).find((t) => t.meta.id === id);
  const calendarDay = (now = new Date()) => vaultDay(now, plugin.settings?.timeZone);
  const writeRule = async (task, rule) => {
    await plugin.update(task.file, (current) => {
      if (JSON.stringify(current.meta.repeat) !== JSON.stringify(task.meta.repeat))
        throw new Error('The repeating rule changed elsewhere. Reopen it and try again.');
      return {
        ...current,
        meta: {
          ...current.meta,
          repeat: rule,
          when: availableDate(rule),
          deadline: null,
          status: 'todo',
          completed: null,
        },
      };
    });
    return find(task.meta.id);
  };
  const placeCopy = async (template, copy) => {
    // Insert beside the template in every containing note, preserving normal prose.
    for (const file of plugin.app.vault.getMarkdownFiles()) {
      const apply = (text) => {
        if (referenceRanges(text, copy.file.path).length) return text;
        const refs = referenceRanges(text, template.file.path);
        if (!refs.length) return text;
        const newline = text.includes('\r\n') ? '\r\n' : '\n';
        for (const r of refs.reverse())
          text =
            text.slice(0, r.from) +
            `![[${copy.file.path.slice(0, -3)}]]` +
            newline +
            text.slice(r.from);
        return text;
      };
      const before = await notes.read(file);
      await notes.write(file, before, apply(before), { save: true });
    }
  };
  const generate = async (
    task,
    { complete = false, status = 'done', exception = null, now = new Date() } = {},
  ) => {
    const rule = task.meta.repeat;
    if (!rule?.next) throw new Error('This rule is waiting for its current copy or has ended.');
    const nominal = rule.next,
      id = `repeat-${task.meta.id}-${rule.epoch}-${nominal}`;
    let copy = await find(id);
    if (!copy) {
      const fields = occurrence(task, rule, plugin.settings?.timeZone).meta;
      fields.created = now.toISOString();
      fields.when = exception || fields.when;
      fields.status = complete ? status : 'todo';
      if (complete) fields.completed = now.toISOString();
      copy = await plugin.createTask(fields, id, task.body);
    }
    if (complete && !isFinished(copy.meta)) {
      await plugin.update(copy.file, (current) => ({
        ...current,
        meta: { ...current.meta, status, completed: now.toISOString() },
      }));
      copy = await find(copy.meta.id);
    }
    await placeCopy(task, copy);
    const next = {
      ...rule,
      lastCopy: copy.meta.id,
      waitingFor: rule.mode === 'completion' ? copy.meta.id : null,
      next: rule.mode === 'regular' ? nextDate(rule, nominal) : null,
    };
    await writeRule(task, next);
    return copy;
  };
  let cached;
  const project = (records, now = new Date()) => {
    const day = calendarDay(now);
    const zone = plugin.settings?.timeZone;
    if (cached?.records === records && cached.day === day && cached.zone === zone)
      return cached.result;
    const result = projectOccurrences(records, day, zone);
    cached = { records, day, zone, result };
    return result;
  };
  const api = (plugin.repeating = {
    project,
    configure: (task, config) =>
      serial(async () => {
        const current = await find(task.meta.id);
        if (!current || current.meta.repeatSource)
          throw new Error('Edit the repeating template instead of its copy.');
        if (JSON.stringify(task.meta.repeat) !== JSON.stringify(current.meta.repeat))
          throw new Error('This rule changed elsewhere. Reopen it.');
        let rule = {
          ...config,
          epoch: current.meta.repeat?.epoch || crypto.randomUUID(),
          waitingFor: null,
          lastCopy: current.meta.repeat?.lastCopy || null,
          paused: false,
        };
        validate(rule);
        rule.next = rule.mode === 'regular' ? nextDate(rule, rule.anchor, true) : rule.anchor;
        if (rule.mode === 'completion' && rule.lastCopy) {
          const previous = await find(rule.lastCopy);
          if (previous && !previous.meta.deleted && !isFinished(previous.meta)) {
            rule.waitingFor = previous.meta.id;
            rule.next = null;
          }
        }
        await writeRule(current, rule);
      }),
    createNext: (id, complete = false, expectedNext, status = 'done') =>
      serial(async () => {
        const task = await find(id);
        if (expectedNext !== undefined && task?.meta.repeat?.next !== expectedNext)
          throw new Error('This occurrence has already advanced.');
        const copy = await generate(task, { complete, status });
        return copy;
      }),
    pause: (id, paused) =>
      serial(async () => {
        const task = await find(id),
          rule = { ...task.meta.repeat, paused };
        if (!paused && rule.next && availableDate(rule) < calendarDay())
          rule.next =
            rule.mode === 'regular'
              ? nextDate(rule, addDays(calendarDay(), rule.deadline ? rule.leadDays : 0), true)
              : calendarDay();
        await writeRule(task, rule);
      }),
    stop: (id) =>
      serial(async () => {
        const task = await find(id);
        await plugin.update(task.file, (current) => ({
          ...current,
          meta: {
            ...current.meta,
            repeat: null,
            when: availableDate(current.meta.repeat) || 'anytime',
            deadline: current.meta.repeat.deadline ? current.meta.repeat.next : null,
          },
        }));
      }),
    shiftRule: (id, when) =>
      serial(async () => {
        const task = await find(id);
        if (!task?.meta.repeat) throw new Error('The repeating template is unavailable.');
        const rule = task.meta.repeat,
          key = when === 'today' ? dayKey(new Date()) : when;
        if (!validDate(key)) throw new Error('Choose a date for a repeating task.');
        const nominal = addDays(key, rule.deadline ? rule.leadDays : 0);
        const changed = {
          ...rule,
          anchor: nominal,
          on: patternOnDate(rule.unit, nominal),
        };
        changed.next = nextDate(changed, nominal);
        await writeRule(task, changed);
      }),
    reschedule: (id, when, updateRule) =>
      serial(async () => {
        const task = await find(id),
          rule = task.meta.repeat;
        if (!rule?.next) throw new Error('This repeating task has no scheduled next copy.');
        const key = when === 'today' ? dayKey(new Date()) : when;
        if (!validDate(key)) throw new Error('Choose a date for a repeating task.');
        if (rule.mode === 'regular' && !updateRule) {
          await generate(task, { exception: key });
          return;
        }
        const nominal = addDays(key, rule.deadline ? rule.leadDays : 0);
        const next = { ...rule, next: nominal };
        if (updateRule) {
          next.anchor = nominal;
          next.on = patternOnDate(rule.unit, nominal);
        }
        validate(next);
        await writeRule(task, next);
      }),
  });
  return api;
};
