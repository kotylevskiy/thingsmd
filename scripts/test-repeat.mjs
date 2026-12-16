import { editTaskNotes } from './edit-task-notes.mjs';
import { waitForAsync } from './wait-for-async.mjs';
import assert from 'node:assert/strict';
import { connectTestVault } from './obsidian-connection.mjs';
const { browser, page } = await connectTestVault();
page.setDefaultTimeout(10000);
const title = `Repeat ${Date.now()}`,
  note = title + '.md';
let id;
const active = page.locator('.workspace-leaf.mod-active');
const records = () =>
  page.evaluate(
    async (title) =>
      (await app.plugins.getPlugin('thingsmd').taskRecords()).filter((t) => t.meta.title === title),
    title,
  );
try {
  id = await page.evaluate(
    async ({ title, note }) => {
      const p = app.plugins.getPlugin('thingsmd');
      const t = await p.createTask(
        { title, project: note, checklist: [{ text: 'A step', done: true }] },
        undefined,
        'Template notes',
      );
      await app.vault.create(note, `Before\n\n![[${t.file.path.slice(0, -3)}]]\n\nAfter\n`);
      await p.openList('anytime');
      return t.meta.id;
    },
    { title, note },
  );
  const template = () => active.locator(`.ot-task[data-task-id="${id}"]`);
  await template().dblclick();
  await active.getByRole('button', { name: 'Repeat', exact: true }).click();
  const modal = page.locator('.ot-repeat-modal');
  await modal.waitFor();
  await modal.getByLabel('Repeat unit', { exact: true }).selectOption('day');
  await modal.getByLabel('Next repeat date', { exact: true }).click();
  await modal.getByRole('textbox', { name: 'Date', exact: true }).fill('2099-01-15');
  await modal.getByRole('textbox', { name: 'Date', exact: true }).press('Enter');
  await modal.getByLabel('Add deadlines', { exact: true }).check();
  await modal.getByLabel('Days earlier', { exact: true }).fill('5');
  await modal.getByLabel('Repeat ends', { exact: true }).selectOption('date');
  await modal.getByLabel('Repeat end date', { exact: true }).click();
  await modal.getByRole('textbox', { name: 'Date', exact: true }).fill('2099-01-17');
  await modal.getByRole('textbox', { name: 'Date', exact: true }).press('Enter');
  await page.screenshot({ path: 'artifacts/repeat-dialog.png' });
  await modal.getByRole('button', { name: 'OK', exact: true }).click();
  await modal.waitFor({ state: 'hidden' });
  await page.locator('.ot-list-link[data-list="upcoming"]').click();
  await template().waitFor();
  assert.equal(await template().locator('.ot-repeat-indicator.is-template').count(), 1);
  await template().click({ button: 'right' });
  await page.locator('.menu').getByText('When…', { exact: true }).waitFor();
  assert.equal(await page.locator('.menu').getByText('Deadline…', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(
    await template().evaluate((row) => {
      const repeat = row.querySelector('.ot-repeat-indicator');
      return (
        repeat.previousElementSibling.matches('.ot-task-details') &&
        !!repeat.previousElementSibling.querySelector('.ot-note-icon') &&
        !!repeat.previousElementSibling.querySelector('.ot-checklist-indicator') &&
        repeat.getBoundingClientRect().left >=
          row.querySelector('.ot-row-indicators').getBoundingClientRect().right
      );
    }),
    true,
    'Repeat follows notes/checklist in the DOM and appears after date metadata at the trailing edge',
  );
  await template().getByRole('checkbox').check();
  await waitForAsync(
    page,
    async (id) =>
      (await app.plugins.getPlugin('thingsmd').taskRecords()).some(
        (t) => t.meta.id === id && t.meta.repeat.next === '2099-01-16',
      ),
    id,
  );
  let all = await records(),
    t = all.find((t) => t.meta.id === id),
    copy = all.find((t) => t.meta.repeatSource === id);
  assert.equal(t.meta.status, 'todo');
  assert.equal(t.meta.repeat.next, '2099-01-16');
  assert.equal(copy.meta.deadline, '2099-01-15');
  assert.equal(copy.meta.when, '2099-01-10');
  assert.equal(copy.meta.checklist[0].done, false);
  assert.match(
    await page.evaluate((note) => app.vault.adapter.read(note), note),
    new RegExp(copy.meta.id),
  );
  await page.evaluate((id) => app.plugins.getPlugin('thingsmd').showRepeatingTask(id), id);
  assert.equal(await active.getByLabel('Checklist item 1', { exact: true }).isDisabled(), true);
  await editTaskNotes(page, 'Future copies use these notes');
  await active.getByRole('button', { name: 'Repeating rule', exact: true }).click();
  await page.getByText('Pause', { exact: true }).click();
  await waitForAsync(
    page,
    async (id) =>
      (await app.plugins.getPlugin('thingsmd').taskRecords()).find((t) => t.meta.id === id)?.meta
        .repeat.paused,
    id,
  );
  await template().dblclick();
  await active.getByRole('button', { name: 'Repeating rule', exact: true }).click();
  await page.getByText('Resume', { exact: true }).click();
  await waitForAsync(
    page,
    async (id) =>
      !(await app.plugins.getPlugin('thingsmd').taskRecords()).find((t) => t.meta.id === id)?.meta
        .repeat.paused,
    id,
  );
  await template().dblclick();
  await active.getByRole('button', { name: 'Repeating rule', exact: true }).click();
  await page.getByText('Create Next Copy', { exact: true }).click();
  await active
    .getByRole('button', { name: 'This is a copy of a repeating to-do', exact: true })
    .waitFor();
  assert.deepEqual(
    await page.evaluate(() => [
      app.commands.commands['thingsmd:repeat-task'].checkCallback(true),
      app.commands.commands['thingsmd:show-repeat-template'].checkCallback(true),
    ]),
    [false, true],
  );
  await active
    .locator('.ot-task-notes-preview')
    .getByText('Future copies use these notes', { exact: true })
    .waitFor();
  await active
    .getByRole('button', { name: 'This is a copy of a repeating to-do', exact: true })
    .click();
  await active.getByRole('button', { name: 'Repeating rule', exact: true }).waitFor();
  await active.locator('.ot-title-input').press('Enter');
  await active.locator('.ot-title-input').waitFor({ state: 'hidden' });
  // Fixed-schedule rescheduling presents the ThingsMD exception/rule decision.
  await template().dblclick();
  await active.locator('.is-expanded').getByRole('button', { name: 'When', exact: true }).click();
  await active.getByLabel('When date', { exact: true }).fill('2099-02-10');
  await active.getByLabel('When date', { exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Make Exception', exact: true }).click();
  await waitForAsync(
    page,
    async (id) =>
      (await app.plugins.getPlugin('thingsmd').taskRecords()).some(
        (t) => t.meta.repeatSource === id && t.meta.when === '2099-02-10',
      ),
    id,
  );
  await page.evaluate(async () => {
    const v = app.workspace.activeLeaf.view;
    if (v.taskDraft) await v.finishTask();
  });
  all = await records();
  assert.equal(all.filter((t) => t.meta.repeatSource === id).length, 3);
  assert.equal(all.find((t) => t.meta.id === id).meta.repeat.next, null);
  await page.evaluate(async () => {
    const id = 'thingsmd';
    await app.plugins.disablePlugin(id);
    await app.plugins.enablePlugin(id);
  });
  assert.equal((await records()).filter((t) => t.meta.repeatSource === id).length, 3);
  // Completion-based occurrences are projected on load and saved on first edit.
  const completion = await page.evaluate(
    async ({ title, note }) => {
      const p = app.plugins.getPlugin('thingsmd');
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en', {
          timeZone: p.settings.timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        })
          .formatToParts(new Date())
          .map(({ type, value }) => [type, value]),
      );
      const key = `${parts.year}-${parts.month}-${parts.day}`;
      const task = await p.createTask(
        { title: title + ' completion', project: note },
        undefined,
        'Completion template notes',
      );
      await app.vault.process(
        app.vault.getAbstractFileByPath(note),
        (text) => text + `\n![[${task.file.path.slice(0, -3)}]]\n`,
      );
      const leaf = app.plugins.getPlugin('thingsmd').mainWorkspaceLeaf();
      await leaf.setViewState({
        type: 'markdown',
        state: { file: note, mode: 'source', source: false },
        active: true,
      });
      await p.repeating.configure(task, {
        mode: 'completion',
        unit: 'week',
        interval: 1,
        anchor: key,
        next: key,
        on: [],
        end: null,
        deadline: false,
        leadDays: 0,
      });
      const copy = (await p.taskRecords()).find((t) => t.meta.repeatSource === task.meta.id);
      return { id: task.meta.id, copy: copy.meta.id };
    },
    { title, note },
  );
  // Reading a calculated copy must leave both the task folder and the containing note alone.
  const activeCopy = active.locator(`.ot-task[data-task-id="${completion.copy}"]`);
  const exists = () =>
    page.evaluate(async (id) => {
      const p = app.plugins.getPlugin('thingsmd');
      return app.vault.adapter.exists(p.settings.tasksFolder + '/' + id + '.md');
    }, completion.copy);
  const readSources = () =>
    page.evaluate(
      async ({ id, note }) => {
        const p = app.plugins.getPlugin('thingsmd');
        return Promise.all([
          p.readTask(p.settings.tasksFolder + '/' + id + '.md'),
          app.vault.adapter.read(note),
        ]);
      },
      { ...completion, note },
    );
  // Seed the Markdown layout written by 0.8.5 directly. An upgrade must accept
  // the saved copy even when the synced template still points at its date.
  const legacy = await page.evaluate(
    async ({ title, note }) => {
      const p = app.plugins.getPlugin('thingsmd');
      const paths = [];
      const series = [];
      for (const mode of ['regular', 'completion']) {
        const id = crypto.randomUUID(),
          epoch = crypto.randomUUID();
        const copy = `repeat-${id}-${epoch}-2020-06-01`;
        const templatePath = `${p.settings.tasksFolder}/${id}.md`;
        const copyPath = `${p.settings.tasksFolder}/${copy}.md`;
        const cursor =
          mode === 'regular' ? '  next: 2020-06-01' : `  next: null\n  waitingFor: ${copy}`;
        const header = `---\ntype: thingsmd-task\ntitle: ${title} legacy ${mode}\n`;
        await app.vault.create(
          templatePath,
          header +
            `id: ${id}\nstatus: todo\nrepeat:\n  mode: ${mode}\n  epoch: ${epoch}\n  unit: week\n  interval: 1\n  anchor: 2020-06-01\n${cursor}\n  lastCopy: ${copy}\n  end: 2020-06-08\n  on:\n    - weekday: 1\n  deadline: false\n  leadDays: 0\n---\n`,
        );
        await app.vault.create(
          copyPath,
          header +
            `id: ${copy}\nrepeatSource: ${id}\nrepeatEpoch: ${epoch}\nrepeatDate: 2020-06-01\nwhen: 2020-06-03\nstatus: done\ncompleted: 2020-06-01T12:35:58.552Z\nloggedAt: 2020-06-02T00:00:00.000Z\n---\nSaved occurrence notes.\n`,
        );
        await app.vault.append(
          app.vault.getAbstractFileByPath(note),
          `\n![[${copyPath.slice(0, -3)}]]\n`,
        );
        series.push(id);
        paths.push(templatePath, copyPath);
      }
      return {
        series,
        paths,
        before: await Promise.all(paths.map((path) => app.vault.adapter.read(path))),
      };
    },
    { title, note },
  );
  const beforeReload = await readSources();
  await page.evaluate(async () => {
    await app.plugins.disablePlugin('thingsmd');
    await app.plugins.enablePlugin('thingsmd');
  });
  assert.deepEqual(await readSources(), beforeReload);
  const upgraded = await page.evaluate(async ({ series, paths }) => {
    const p = app.plugins.getPlugin('thingsmd');
    const tasks = await p.taskRecords();
    return {
      files: await Promise.all(paths.map((path) => app.vault.adapter.read(path))),
      copies: series.map((id) =>
        tasks
          .filter((t) => t.meta.repeatSource === id)
          .map((t) => [t.meta.repeatDate, t.meta.status, !!t.file.virtual])
          .sort(),
      ),
    };
  }, legacy);
  assert.deepEqual(upgraded.files, legacy.before);
  for (const copies of upgraded.copies)
    assert.deepEqual(copies, [
      ['2020-06-01', 'done', false],
      ['2020-06-08', 'todo', true],
    ]);

  assert.equal(await exists(), false);
  await page.evaluate(
    async ({ id, copy, note }) => {
      const text = await app.vault.adapter.read(note);
      if (!text.includes(id) || text.includes(copy)) throw Error('Unexpected repeat placement');
      const p = app.plugins.getPlugin('thingsmd');
      await p.openList('today');
    },
    { ...completion, note },
  );
  await activeCopy.waitFor();
  await activeCopy.dblclick();
  await activeCopy.locator('.ot-title-input').press('Enter');
  assert.equal(await exists(), false);
  await activeCopy.getByRole('checkbox').check();
  await waitForAsync(
    page,
    async (id) => {
      const p = app.plugins.getPlugin('thingsmd');
      return (await p.storedTaskRecords()).some(
        (t) => t.meta.id === id && t.meta.status === 'done',
      );
    },
    completion.copy,
  );
  let c = await page.evaluate(
    async (id) =>
      (await app.plugins.getPlugin('thingsmd').taskRecords()).find((t) => t.meta.id === id),
    completion.id,
  );
  assert.ok(c.meta.repeat.next);
  assert.equal(c.meta.repeat.waitingFor, null);
  await page.evaluate(async (id) => {
    const p = app.plugins.getPlugin('thingsmd');
    const copy = (await p.taskRecords()).find((t) => t.meta.id === id);
    await p.patchTask(copy, { status: 'todo' });
  }, completion.copy);
  c = await page.evaluate(
    async (id) =>
      (await app.plugins.getPlugin('thingsmd').taskRecords()).find((t) => t.meta.id === id),
    completion.id,
  );
  assert.equal(c.meta.repeat.next, null);
  assert.equal(c.meta.repeat.waitingFor, completion.copy);
  // A legacy template can point directly at an unfinished copy in Trash.
  // The next occurrence must still reach Today without restoring that copy.
  const successor = await page.evaluate(async (id) => {
    const p = app.plugins.getPlugin('thingsmd');
    const tasks = await p.taskRecords();
    const copy = tasks.find((t) => t.meta.repeatSource === id && !t.file.virtual);
    await p.patchTask(copy, {
      status: 'todo',
      deleted: true,
      deletedAt: '2020-06-01T12:00:00Z',
    });
    const next = (await p.taskRecords()).find((t) => t.meta.repeatSource === id && t.file.virtual);
    await p.openList('today');
    return next?.meta.id;
  }, legacy.series[1]);
  assert.ok(successor?.endsWith('-2020-06-08'));
  await active.locator(`.ot-task[data-task-id="${successor}"]`).waitFor();
  console.log(
    'PASS: rule dialog, deadline offsets, early completion, template/checklist separation, pause/resume, next copy, copy-to-template navigation, exception rescheduling, end date, and reload idempotency.',
  );
} finally {
  await page.evaluate(
    async ({ title, note }) => {
      const p = app.plugins.getPlugin('thingsmd');
      await p.openList('inbox');
      for (const leaf of app.workspace.getLeavesOfType('markdown'))
        if (leaf.view.file?.path === note) leaf.detach();
      const f = app.vault.getAbstractFileByPath(note);
      if (f) await app.vault.delete(f);
      for (const t of await p.storedTaskRecords())
        if (t.meta.title.startsWith(title)) await p.deleteTask(t.file);
    },
    { title, note },
  );
  await browser.close();
}
