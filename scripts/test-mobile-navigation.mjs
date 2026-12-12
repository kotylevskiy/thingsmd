import assert from 'node:assert/strict';
import { browserFixture } from './browser-fixture.mjs';
import { connectTestVault } from './obsidian-connection.mjs';
import { waitForAsync } from './wait-for-async.mjs';

const fixture = process.argv.includes('--fixture');
const browserType =
  process.argv.includes('--webkit') || process.env.THINGSMD_TEST_BROWSER === 'webkit'
    ? (await import(process.env.THINGSMD_PLAYWRIGHT_MODULE || 'playwright-core')).webkit
    : undefined;
const { browser, page } = fixture
  ? await browserFixture({ browserType, pageOptions: { hasTouch: true } })
  : await connectTestVault();
page.setDefaultTimeout(10000);
const prefix = `Mobile navigation ${Date.now()}`;
const nav = page.locator('.mobile-navbar');
const create = nav.locator('.mobile-navbar-action-new-tab');
const search = nav.locator('.mobile-navbar-action-quick-switcher');
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
let wasMobile, touch, newTabTaskPath;
const ready = () =>
  page.waitForFunction(
    () => window.app?.workspace?.layoutReady && app.plugins?.getPlugin('thingsmd')?._loaded,
  );
async function mobile(value) {
  if ((await page.evaluate(() => !!localStorage.getItem('EmulateMobile'))) === value) return;
  const origin = await page.evaluate(() => performance.timeOrigin);
  await page.evaluate((value) => app.emulateMobile(value), value);
  await page.waitForFunction((origin) => performance.timeOrigin !== origin, origin);
  await ready();
}
async function tap(control) {
  await page.waitForFunction(
    (selector) => {
      const element = document.querySelector(selector);
      if (!element) return false;
      const box = element.getBoundingClientRect();
      return element.contains(
        document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
      );
    },
    await control.evaluate((element) => '.' + [...element.classList].join('.')),
  );
  const box = await control.boundingBox();
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
try {
  await page.setViewportSize({ width: 390, height: 844 });
  if (fixture) {
    await page.evaluate(() => {
      window.loadPluginModule('obsidian').Platform.isMobile = true;
      const containerEl = document.body.createDiv();
      containerEl.createDiv('empty-state-action-list').createEl('button', {
        cls: 'empty-state-action',
        text: 'New note',
      });
      const leaf = {
        view: { containerEl, getViewType: () => 'empty' },
        setViewState: async (state) => {
          if (!window.firstOpenAttempted) {
            window.firstOpenAttempted = true;
            throw new Error('Fixture: cannot open task note');
          }
          window.newTaskState = state;
        },
      };
      const workspace = {
        activeLeaf: leaf,
        getLeavesOfType: () => [leaf],
        onLayoutReady: (callback) => {
          callback();
          callback();
        },
        on: () => ({}),
      };
      const plugin = {
        app: { workspace },
        registerEvent: () => {},
        register: (callback) => {
          window.removeTaskAction = callback;
        },
        captureDestination: async () => ({ destination: 'Daily.md' }),
        transferTask: async ({ id, destination }) => {
          window.placements = [...(window.placements || []), [id, destination]];
        },
        createTask: async () => {
          window.newTaskCreations = (window.newTaskCreations || 0) + 1;
          await new Promise((resolve) => {
            window.finishTaskCreation = resolve;
          });
          return { file: { path: 'ThingsMD/fixture.md' }, meta: { id: 'fixture' } };
        },
      };
      window.loadPluginModule('./new-tab.cjs')(plugin);
    });
    const action = page.getByRole('button', { name: 'New task', exact: true });
    assert.equal(await action.count(), 1, 'Repeated mounting adds one action');
    await action.tap();
    assert.equal(await action.isDisabled(), true);
    await action.evaluate((button) => button.click());
    await page.evaluate(() => window.finishTaskCreation());
    await page.waitForFunction(() => window.notices.includes('Fixture: cannot open task note'));
    assert.equal(await action.isEnabled(), true);
    await action.press('Enter');

    assert.equal(await page.evaluate(() => window.newTaskCreations), 1);
    assert.deepEqual(await page.evaluate(() => window.placements), [['fixture', 'Daily.md']]);
    assert.deepEqual(await page.evaluate(() => window.newTaskState), {
      type: 'markdown',
      state: { file: 'ThingsMD/fixture.md', mode: 'source', source: false },
      active: true,
    });
    await page.evaluate(() => window.removeTaskAction());
    assert.equal(await action.count(), 0);
  } else {
    wasMobile = await page.evaluate(() => !!localStorage.getItem('EmulateMobile'));
    await mobile(true);
    await page.evaluate(() => app.workspace.leftSplit.collapse());
    touch = await page.context().newCDPSession(page);
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await tap(search);
    await page.locator('.prompt-input').waitFor();
    assert.equal(await page.locator('.ot-search-modal').count(), 0);
    await page.keyboard.press('Escape');
    await tap(create);
    const newTab = page.locator('.workspace-leaf.mod-active .empty-state-action-list');
    await newTab.getByRole('button', { name: 'New note', exact: true }).waitFor();
    const taskButton = newTab.getByRole('button', { name: 'New task', exact: true });
    await taskButton.waitFor();
    await page.screenshot({ path: 'artifacts/mobile-new-tab-task.png' });
    const tabId = await page.evaluate(() => app.workspace.activeLeaf.id);
    await tap(taskButton);
    const title = page.locator(
      '.workspace-leaf.mod-active .inline-title.ot-task-note-title:visible',
    );
    await title.waitFor();
    newTabTaskPath = await page.evaluate(() => app.workspace.activeLeaf.view.file.path);
    assert.equal(await page.evaluate(() => app.workspace.activeLeaf.id), tabId);
    assert.equal(await title.innerText(), '');
    await title.fill(prefix + ' full view');
    await title.press('Enter');
    await waitForAsync(
      page,
      async ({ path, prefix }) =>
        (await app.plugins.getPlugin('thingsmd').taskRecords()).some(
          (t) => t.file.path === path && t.meta.title === prefix + ' full view',
        ),
      { path: newTabTaskPath, prefix },
    );
    const editor = page.locator('.workspace-leaf.mod-active .cm-content:visible');
    await editor.focus();
    await page.keyboard.press('Meta+End');
    await page.keyboard.insertText('Mobile task description');
    await page.evaluate(() => app.workspace.activeLeaf.view.save());
    await waitForAsync(
      page,
      async (path) =>
        (await app.plugins.getPlugin('thingsmd').taskRecords()).some(
          (t) => t.file.path === path && t.body.includes('Mobile task description'),
        ),
      newTabTaskPath,
    );
    await page.evaluate(() => app.plugins.getPlugin('thingsmd').openList('inbox'));
    await page.getByRole('option', { name: prefix + ' full view', exact: true }).waitFor();
    await page.evaluate(
      async ({ tabId, path }) => {
        app.workspace.getLeafById(tabId).detach();
        await app.plugins.getPlugin('thingsmd').deleteTask(path);
      },
      { tabId, path: newTabTaskPath },
    );
    // Start without today's note, then capture again into the same templated note.
    const original = await page.evaluate(async (folder) => {
      const plugin = app.plugins.getPlugin('thingsmd');
      const daily = app.internalPlugins.getPluginById('daily-notes').instance;
      const before = {
        options: { ...daily.options },
        destination: plugin.settings.captureDestination,
      };
      await app.vault.createFolder(folder);
      await app.vault.create(folder + '/Template.md', '# Daily plan\n\nExisting text.\n');
      daily.options = {
        ...daily.options,
        folder,
        format: 'YYYY-MM-DD',
        template: folder + '/Template.md',
      };
      await plugin.updateSettings({ captureDestination: 'daily-note' });
      return before;
    }, prefix);
    const created = [];
    try {
      for (let i = 0; i < 2; i++) {
        await tap(create);
        await taskButton.waitFor();
        const leaf = await page.evaluate(() => app.workspace.activeLeaf.id);
        await tap(taskButton);
        await title.waitFor();
        const task = await page.evaluate(() => ({
          path: app.workspace.activeLeaf.view.file.path,
          leaf: app.workspace.activeLeaf.id,
        }));
        created.push(task.path);
        assert.equal(task.leaf, leaf);
        await title.fill(prefix + ' daily ' + i);
        await title.press('Enter');
        await waitForAsync(
          page,
          async ({ path, folder }) => {
            const p = app.plugins.getPlugin('thingsmd');
            const task = (await p.taskRecords()).find((t) => t.file.path === path);
            if (!task?.meta.project?.startsWith(folder + '/')) return false;
            const text = await app.vault.adapter.read(task.meta.project);
            return text.includes('Existing text.') && text.split(path.slice(0, -3)).length === 2;
          },
          { path: task.path, folder: prefix },
        );
        await page.evaluate((id) => app.workspace.getLeafById(id).detach(), leaf);
      }
      const files = await page.evaluate(
        (folder) =>
          app.vault
            .getMarkdownFiles()
            .filter((f) => f.parent.path === folder)
            .map((f) => f.path),
        prefix,
      );
      assert.equal(files.length, 2, 'One daily note and one template');
      // Desktop mobile emulation lacks the native quick-actions bridge used during unload.
      const dailyEnabled = await page.evaluate(() => {
        const core = app.internalPlugins.getPluginById('daily-notes');
        const previous = core.enabled;
        core.enabled = false;
        return previous;
      });
      try {
        await tap(create);
        await tap(taskButton);
        await tap(
          page
            .locator('.modal')
            .filter({ hasText: 'Daily notes core plugin is turned off' })
            .getByRole('button', { name: 'OK' }),
        );
        await title.waitFor();
        const task = await page.evaluate(async () => ({
          path: app.workspace.activeLeaf.view.file.path,
          destination: (await app.plugins.getPlugin('thingsmd').loadData()).captureDestination,
          leaf: app.workspace.activeLeaf.id,
        }));
        created.push(task.path);
        assert.equal(task.destination, 'inbox');
        await title.fill(prefix + ' fallback');
        await title.press('Enter');
        await page.evaluate(() => app.plugins.getPlugin('thingsmd').openList('inbox'));
        await page.getByRole('option', { name: prefix + ' fallback', exact: true }).waitFor();
        await page.evaluate((id) => app.workspace.getLeafById(id)?.detach(), task.leaf);
      } finally {
        await page.evaluate(
          (value) => (app.internalPlugins.getPluginById('daily-notes').enabled = value),
          dailyEnabled,
        );
      }
    } finally {
      await page.evaluate(
        async ({ before, paths, folder }) => {
          const p = app.plugins.getPlugin('thingsmd');
          app.internalPlugins.getPluginById('daily-notes').instance.options = before.options;
          await p.updateSettings({ captureDestination: before.destination });
          for (const path of paths) await p.deleteTask(path);
          const f = app.vault.getAbstractFileByPath(folder);
          if (f) await app.vault.delete(f, true);
        },
        { before: original, paths: created, folder: prefix },
      );
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    'PASS mobile new-tab task action' +
      (fixture ? ' in browser fixture' : ' and native toolbar in Obsidian mobile emulation'),
  );
} finally {
  if (!fixture) {
    if (newTabTaskPath)
      await page.evaluate(async (path) => {
        if (app.vault.getAbstractFileByPath(path))
          await app.plugins.getPlugin('thingsmd').deleteTask(path);
      }, newTabTaskPath);
    await touch?.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await touch?.detach();
    if (wasMobile !== undefined) await mobile(wasMobile);
  }
  await browser.close();
}
