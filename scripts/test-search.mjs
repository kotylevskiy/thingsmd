import assert from 'node:assert/strict';
import { connectTestVault } from './obsidian-connection.mjs';
const { browser, page } = await connectTestVault();
page.setDefaultTimeout(10000);
const prefix = 'QuickFind ' + Date.now();
let state;
const modal = () => page.locator('.ot-search-modal');
const input = () => modal().getByRole('combobox');
const result = (text) => modal().getByRole('option').filter({ hasText: text });
try {
  state = await page.evaluate(async (prefix) => {
    const p = app.plugins.getPlugin('thingsmd');
    const tasks = [];
    for (const fields of [
      { title: prefix + ' Tickets' },
      { title: prefix + ' Inbox', order: 1000000 },
      { title: prefix + ' Logged', status: 'done', loggedAt: '2020-01-01' },
      { title: prefix + ' Deleted', deleted: true },
    ])
      tasks.push(await p.createTask(fields));
    for (let i = 0; i < 40; i++)
      tasks.push(await p.createTask({ title: `Scroll fixture ${i}`, order: i }));
    await p.patchTask(
      tasks[0],
      { checklist: [{ text: prefix + ' checklist', done: false }] },
      prefix + ' secret',
    );
    const path = prefix + '.md';
    await app.vault.create(path, '# Trip\n![[' + tasks[0].file.path + ']]');
    await p.openList('today');
    return {
      tasks,
      path,
      width: innerWidth,
      height: innerHeight,
      collapsed: app.workspace.leftSplit.collapsed,
    };
  }, prefix);
  const initialNavigation = await page.evaluate(async () => {
    const plugin = app.plugins.getPlugin('thingsmd');
    const original = plugin.records;
    let release;
    plugin.records = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    try {
      await plugin.openSearch();
      const command = app.commands.listCommands().find((item) => item.id === 'thingsmd:quick-find');
      const modal = plugin.searchModal;
      modal.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      return { count: modal.results.length, selected: modal.index, name: command.name };
    } finally {
      plugin.records = original;
      plugin.searchModal?.close();
      release?.([]);
    }
  });
  assert.equal(initialNavigation.name, 'ThingsMD: Quick find');
  assert.ok(initialNavigation.count > 1);
  assert.equal(initialNavigation.selected, 1, 'Arrow navigation works while the index is loading');
  await page.locator('[aria-label="Quick find tasks"]').click();
  await input().fill(prefix);
  await result(prefix + ' Tickets').waitFor();
  await result(prefix + ' Logged').waitFor();
  assert.equal(
    await modal().getByRole('option').last().locator('.ot-search-title').textContent(),
    prefix + ' Deleted',
  );
  await result(prefix + ' Deleted')
    .getByText('Trash', { exact: true })
    .waitFor();
  await result(prefix + ' Tickets')
    .filter({ hasText: prefix + '.md'.replace('.md', '') + ' · Anytime' })
    .waitFor();
  await page.screenshot({ path: 'artifacts/search-desktop.png' });
  await input().fill(prefix + ' checklist');
  await result(prefix + ' Tickets').waitFor();
  await input().fill(prefix + ' secret');
  await result(prefix + ' Tickets').waitFor();
  assert.equal(await modal().locator('.ot-search-status').textContent(), '1 result');
  await result(prefix + ' Tickets').click();
  await modal().waitFor({ state: 'hidden' });
  const projectRow = page.locator('.workspace-leaf.mod-active .ot-task:focus');
  assert.equal(await projectRow.getAttribute('data-task-id'), state.tasks[0].meta.id);
  assert.equal(await projectRow.locator('.ot-title-input').count(), 0);
  assert.equal(await page.evaluate(() => app.workspace.activeLeaf.view.file?.path), state.path);
  await page.evaluate(() => app.plugins.getPlugin('thingsmd').openSearch());
  await input().fill(prefix + ' Inbox');
  await result(prefix + ' Inbox').waitFor();
  await input().press('Enter');
  await modal().waitFor({ state: 'hidden' });
  const inboxRow = page.locator(
    `.workspace-leaf.mod-active [data-task-id="${state.tasks[1].meta.id}"]`,
  );
  const highlighted = await inboxRow.evaluate(async (row) => {
    const line = row.querySelector('.ot-task-line');
    const animation = line.getAnimations()[0];
    const main = row.closest('.ot-main');
    const rect = line.getBoundingClientRect();
    const bounds = main.getBoundingClientRect();
    const visible = rect.top >= bounds.top && rect.bottom <= bounds.bottom;
    const scrolled = main.scrollTop > 0;
    const focused = row === document.activeElement;
    await animation.finished;
    const current = document.activeElement;
    return (
      visible &&
      focused &&
      current.matches('.ot-task.is-selected[aria-selected="true"][aria-expanded="false"]') &&
      current.dataset.taskId === row.dataset.taskId &&
      scrolled &&
      line.getAnimations().length === 0
    );
  });
  assert.ok(
    highlighted,
    'Search scrolls to and focuses the task; its hint expires while selection stays',
  );
  await page.evaluate(() => app.workspace.activeLeaf.view.render());
  assert.ok(await inboxRow.evaluate((row) => row === document.activeElement));
  await page.keyboard.press('Enter');
  assert.equal(await inboxRow.locator('.ot-title-input').inputValue(), prefix + ' Inbox');
  await inboxRow.locator('.ot-title-input').press('Enter');
  await page.evaluate(() => app.plugins.getPlugin('thingsmd').openSearch());
  await input().fill(prefix + ' Logged');
  await result(prefix + ' Logged').click();
  await page
    .locator('.workspace-leaf.mod-active .ot-list-heading h1')
    .filter({ hasText: 'Logbook' })
    .waitFor();
  await modal().waitFor({ state: 'hidden' });
  const loggedRow = page.locator('.workspace-leaf.mod-active .ot-archive-task.is-selected:focus');
  assert.equal(await loggedRow.getAttribute('data-task-id'), state.tasks[2].meta.id);
  assert.equal(await loggedRow.getAttribute('aria-expanded'), 'false');
  await page.evaluate(() => app.plugins.getPlugin('thingsmd').openSearch());
  await input().fill(prefix + ' Deleted');
  await result(prefix + ' Deleted').click();
  await modal().waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => app.workspace.activeLeaf.view.page), 'trash');
  assert.equal(
    await page
      .locator('.workspace-leaf.mod-active .ot-task.is-selected:focus')
      .getAttribute('data-task-id'),
    state.tasks[3].meta.id,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => app.workspace.leftSplit.collapse());
  await page.evaluate(() => app.plugins.getPlugin('thingsmd').openSearch());
  await input().fill(prefix);
  await result(prefix + ' Tickets').waitFor();
  await page.screenshot({ path: 'artifacts/search-mobile.png' });
  assert.ok(await modal().evaluate((el) => el.getBoundingClientRect().right <= innerWidth));
  await page.keyboard.press('Escape');
  assert.equal(await modal().count(), 0);
  await page.evaluate(() => {
    const p = app.plugins.getPlugin('thingsmd');
    return p.openList('today');
  });
  await page.locator('.workspace-leaf.mod-active .ot-main').evaluate((el) => {
    el.tabIndex = -1;
    el.focus();
  });
  await page.evaluate(() => app.commands.executeCommandById('thingsmd:quick-find'));
  await input().waitFor();
  await input().fill('Today');
  await input().press('ArrowDown');
  await input().press('ArrowUp');
  await input().press('Enter');
  await modal().waitFor({ state: 'hidden' });
  await page.locator('.workspace-leaf.mod-active .ot-main').evaluate((el) => {
    el.tabIndex = -1;
    el.focus();
  });
  await page.evaluate(() => app.commands.executeCommandById('thingsmd:quick-find'));
  await input().waitFor();
  await input().fill('z');
  await input().fill(prefix + ' Inbox');
  await result(prefix + ' Inbox').waitFor();
  await page.evaluate(
    async ({ task, prefix }) => {
      const p = app.plugins.getPlugin('thingsmd');
      const t = (await p.taskRecords()).find((t) => t.meta.id === task.meta.id);
      await p.patchTask(t, { title: prefix + ' Renamed' });
    },
    { task: state.tasks[1], prefix },
  );
  await result(prefix + ' Inbox').waitFor({ state: 'detached' });
  await input().fill(prefix + ' Renamed');
  await result(prefix + ' Renamed').waitFor();
  const theme = await page.evaluate(() => document.body.className);
  await page.evaluate(() => {
    document.body.classList.remove('theme-light');
    document.body.classList.add('theme-dark');
  });
  await page.screenshot({ path: 'artifacts/search-dark.png' });
  await page.evaluate((theme) => (document.body.className = theme), theme);
  await page.keyboard.press('Escape');
  const reopened = await page.evaluate(async () => {
    const p = app.plugins.getPlugin('thingsmd');
    const reveal = p.revealSearchResult;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    p.revealSearchResult = async (result) => {
      await reveal(result);
      await gate;
    };
    try {
      await p.openSearch();
      const old = p.searchModal;
      const selecting = old.choose({ kind: 'list', page: 'today' });
      const opening = p.openSearch();
      release();
      await selecting;
      await opening;
      const result = p.searchModal !== old && !!p.searchModal;
      p.searchModal?.close();
      return result;
    } finally {
      p.revealSearchResult = reveal;
    }
  });
  assert.equal(reopened, true, 'Reopening during navigation creates a fresh search dialog');
  console.log(
    'PASS search: single-stage search, project task opening, Inbox editing, Logbook navigation, desktop/mobile layout and Escape.',
  );
} finally {
  await page.evaluate(async (state) => {
    const p = app.plugins.getPlugin('thingsmd');
    p.searchModal?.close();
    const v = app.workspace.activeLeaf?.view;
    if (v?.taskDraft) await v.finishTask();
    if (state) {
      const f = app.vault.getAbstractFileByPath(state.path);
      if (f) await app.vault.delete(f);
      for (const t of state.tasks) await p.deleteTask(t.file.path);
    }
    await p.openList('today');
    if (state && !state.collapsed) app.workspace.leftSplit.expand();
  }, state);
  if (state) await page.setViewportSize({ width: state.width, height: state.height });
  await browser.close();
}
