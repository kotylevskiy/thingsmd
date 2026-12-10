import assert from 'node:assert/strict';
import { connectTestVault, settingsPage as findSettingsPage } from './obsidian-connection.mjs';
const { browser, page } = await connectTestVault({ settings: { enableWaiting: true } });
page.setDefaultTimeout(10000);
let state;
const active = page.locator('.workspace-leaf.mod-active');
try {
  state = await page.evaluate(async () => {
    const p = app.plugins.getPlugin('thingsmd'),
      settings = { ...p.settings };
    const tasks = [];
    for (const fields of [
      { title: 'Approval from Alex', when: 'today', is_waiting: true },
      { title: 'Package delivery', is_waiting: true },
      { title: 'Read the proposal', when: 'today' },
      { title: 'Review tomorrow’s plan', when: 'evening' },
    ])
      tasks.push(await p.createTask(fields));
    const path = 'Waiting test ' + Date.now() + '.md';
    await app.vault.create(path, tasks.map((t) => '![[' + t.file.path + ']]').join('\n'));
    await p.updateSettings({ showWaitingInToday: true });
    await p.openList('today');
    return {
      tasks,
      path,
      settings,
      w: innerWidth,
      h: innerHeight,
      collapsed: app.workspace.leftSplit.collapsed,
    };
  });
  const row = (i) => active.locator(`.ot-task[data-task-id="${state.tasks[i].meta.id}"]`);
  await active.locator('.ot-waiting-section').waitFor();
  assert.equal(await active.locator('.ot-waiting-section').locator('.ot-task').count(), 1);
  assert.ok(await row(0).locator('.ot-task-title ~ .ot-waiting-marker').count());
  assert.ok(
    await active
      .locator('.ot-waiting-section')
      .evaluate((el) => el.previousElementSibling.classList.contains('ot-evening-section')),
  );
  for (const mobile of [false, true]) {
    await page.setViewportSize({ width: mobile ? 390 : 1280, height: 900 });
    await page.evaluate(
      (m) => (m ? app.workspace.leftSplit.collapse() : app.workspace.leftSplit.expand()),
      mobile,
    );
    await page.waitForTimeout(250);
    await page.screenshot({ path: `artifacts/waiting-today-${mobile ? 'mobile' : 'desktop'}.png` });
  }
  await page.evaluate(() =>
    app.plugins.getPlugin('thingsmd').updateSettings({ showWaitingInToday: false }),
  );
  await active.locator('.ot-waiting-section').waitFor({ state: 'detached' });
  await row(0).waitFor();
  const recurring = await page.evaluate(async (path) => {
    const p = app.plugins.getPlugin('thingsmd');
    const template = await p.createTask({
      title: 'Recurring waiting fixture',
      project: path,
      is_waiting: true,
    });
    await app.vault.append(app.vault.getAbstractFileByPath(path), `\n![[${template.file.path}]]\n`);
    const now = new Date();
    const day = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
    await p.repeating.configure(template, {
      mode: 'completion',
      unit: 'day',
      interval: 1,
      anchor: day,
      next: day,
      on: [],
      end: null,
      deadline: false,
      leadDays: 0,
    });
    const copy = (await p.taskRecords()).find(
      (task) => task.meta.repeatSource === template.meta.id,
    );
    if (!copy?.file.virtual) throw Error('Expected an untouched waiting occurrence');
    return [template, copy];
  }, state.path);
  state.tasks.push(...recurring);
  await page.evaluate(() => app.plugins.getPlugin('thingsmd').openList('repeating'));
  await row(4).waitFor();
  await row(5).waitFor();
  await page.evaluate(() => app.plugins.getPlugin('thingsmd').openList('waiting'));
  await row(5).waitFor();
  assert.equal(
    await row(4).count(),
    0,
    'Waiting For excludes the template while retaining its copy',
  );
  await row(1).waitFor();
  assert.equal(await row(1).locator('.ot-waiting-marker').count(), 0);
  await page.screenshot({ path: 'artifacts/waiting-list-mobile.png' });
  await row(1).click({ button: 'right' });
  await page.locator('.menu').getByText('Stop Waiting', { exact: true }).click();
  await row(1).waitFor({ state: 'detached' });
  await page.evaluate(() => app.plugins.getPlugin('thingsmd').openList('anytime'));
  await row(1).waitFor();
  await row(1).click({ button: 'right' });
  await page.locator('.menu').getByText('Mark as Waiting', { exact: true }).click();
  await row(1).waitFor({ state: 'detached' });
  await page.evaluate(async (id) => {
    const p = app.plugins.getPlugin('thingsmd');
    await p.transferTask({ id, list: 'waiting' });
    await p.openList('waiting');
  }, state.tasks[2].meta.id);
  await row(2).waitFor();
  const meta = await page.evaluate(
    async (id) =>
      (await app.plugins.getPlugin('thingsmd').taskRecords()).find((t) => t.meta.id === id).meta,
    state.tasks[2].meta.id,
  );
  assert.equal(meta.when, 'today');
  assert.equal(meta.is_waiting, true);
  // Viewing a waiting occurrence never creates a file or an implicit embed.
  // Exercise the existing Markdown card once the user explicitly places it.
  await page.evaluate(
    async ({ copy, path }) => {
      const p = app.plugins.getPlugin('thingsmd');
      if (await app.vault.adapter.exists(copy.file.path))
        throw Error('Viewing the copy wrote a file');
      await p.transferTask({ id: copy.meta.id, destination: path });
    },
    { copy: recurring[1], path: state.path },
  );
  for (const mode of ['source', 'preview']) {
    await page.evaluate(
      async ({ path, mode }) => {
        const leaf = app.plugins.getPlugin('thingsmd').mainWorkspaceLeaf();
        await leaf.openFile(app.vault.getAbstractFileByPath(path));
        await leaf.setViewState({
          type: 'markdown',
          state: { file: path, mode, source: false },
          active: true,
        });
      },
      { path: state.path, mode },
    );
    await row(0).filter({ visible: true }).locator('.ot-task-title ~ .ot-waiting-marker').waitFor();
    await row(4).filter({ visible: true }).waitFor();
    await row(5).filter({ visible: true }).waitFor();
    await page.screenshot({ path: `artifacts/waiting-${mode}.png` });
  }
  await page.evaluate(() => app.plugins.getPlugin('thingsmd').openList('waiting'));
  await active.getByRole('button', { name: '+ New task', exact: true }).first().click();
  const capture = page.locator('.ot-capture-modal');
  assert.equal(await capture.locator('.ot-waiting-marker').count(), 0);
  assert.equal(
    await capture
      .getByRole('button', { name: 'Waiting For', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  );
  await capture.getByRole('textbox', { name: 'Task title' }).fill('Waiting capture fixture');
  await capture.getByRole('textbox', { name: 'Task title' }).press('Enter');
  await capture.waitFor({ state: 'hidden' });
  const created = await page.evaluate(async () =>
    (await app.plugins.getPlugin('thingsmd').taskRecords()).find(
      (t) => t.meta.title === 'Waiting capture fixture',
    ),
  );
  state.tasks.push(created);
  assert.equal(created.meta.is_waiting, true);
  await page.evaluate(() => {
    app.setting.open();
    app.setting.openTabById('thingsmd');
  });
  const settingsPage = await findSettingsPage(page);
  await settingsPage.getByLabel('Group waiting tasks in Today', { exact: true }).click();
  await page.waitForFunction(
    () => app.plugins.getPlugin('thingsmd').settings.showWaitingInToday === true,
  );
  await settingsPage.screenshot({ path: 'artifacts/waiting-settings.png' });
  await page.evaluate(async () => {
    app.setting.close();
    const id = 'thingsmd';
    await app.plugins.disablePlugin(id);
    await app.plugins.enablePlugin(id);
    await app.plugins.getPlugin(id).openList('waiting');
  });
  assert.equal(
    await page.evaluate(() => app.plugins.getPlugin('thingsmd').settings.showWaitingInToday),
    true,
  );
  await active.getByText('Waiting capture fixture', { exact: true }).waitFor();
  console.log(
    'PASS waiting: Today grouping/order and setting off, dedicated list, context toggle, transfer preserves date, accent waiting badge trails the title in lists and both note modes, and is omitted in Waiting For.',
  );
} finally {
  await page.evaluate(async (s) => {
    app.setting.close();
    const p = app.plugins.getPlugin('thingsmd');
    if (s) {
      const f = app.vault.getAbstractFileByPath(s.path);
      if (f) await app.vault.delete(f);
      for (const t of s.tasks)
        if (await app.vault.adapter.exists(t.file.path)) await p.deleteTask(t.file.path);
      await p.updateSettings(s.settings);
      if (!s.collapsed) app.workspace.leftSplit.expand();
    }
    await p.openList('today');
  }, state);
  if (state) await page.setViewportSize({ width: state.w, height: state.h });
  await browser.close();
}
