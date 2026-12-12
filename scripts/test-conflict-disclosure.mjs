import assert from 'node:assert/strict';
import { connectTestVault } from './obsidian-connection.mjs';
import { waitForAsync } from './wait-for-async.mjs';

const { browser, page } = await connectTestVault();
const id = 'disclosure-' + Date.now();
const project = id + '.md';
let original, copy;
try {
  original = await page.evaluate(async (id) => {
    const task = await app.plugins
      .getPlugin('thingsmd')
      .createTask({ title: id, when: 'today' }, id);
    return task.file.path;
  }, id);
  copy = original.replace(/\.md$/, ' (conflicted copy).md');
  const before = await page.evaluate(
    async ({ original, copy, project }) => {
      const text = await app.vault.adapter.read(original);
      await app.vault.create(copy, text + '\nOffline edits\n');
      await app.vault.create(project, '![[' + original + ']]');
      return [text, text + '\nOffline edits\n'];
    },
    { original, copy, project },
  );
  await waitForAsync(
    page,
    async (id) =>
      (await app.plugins.getPlugin('thingsmd').taskRecords()).some(
        (t) => t.meta.id === id && t.conflicts?.length,
      ),
    id,
  );
  for (const mode of ['today', 'source', 'preview']) {
    await page.evaluate(
      async ({ mode, project }) => {
        const plugin = app.plugins.getPlugin('thingsmd');
        if (mode === 'today') return plugin.openList(mode);
        const leaf = plugin.mainWorkspaceLeaf();
        await leaf.setViewState({
          type: 'markdown',
          state: { file: project, mode, source: false },
          active: true,
        });
        await app.workspace.revealLeaf(leaf);
      },
      { mode, project },
    );
    const details = page.locator('.workspace-leaf.mod-active .ot-task-conflict-details:visible');
    const summary = details.locator('summary');
    await summary.waitFor();
    assert.equal(await details.evaluate((el) => el.open), false);
    await summary.click();
    await details.getByRole('link', { name: copy, exact: true }).waitFor();
    await details.getByRole('button', { name: 'Collapse', exact: true }).click();
    assert.equal(await details.evaluate((el) => el.open), false);
    assert.ok(await summary.evaluate((el) => el === document.activeElement));
  }
  const after = await page.evaluate(
    (paths) => Promise.all(paths.map((path) => app.vault.adapter.read(path))),
    [original, copy],
  );
  assert.deepEqual(after, before);
  console.log(
    'PASS: conflict copies expand and collapse in Today, Live Preview and Reading; both files are preserved.',
  );
} finally {
  try {
    await page.evaluate(
      async (paths) => {
        await app.plugins.getPlugin('thingsmd').openList('today');
        for (const path of paths) {
          const file = path && app.vault.getAbstractFileByPath(path);
          if (file) await app.vault.delete(file);
        }
      },
      [project, copy, original],
    );
  } finally {
    await browser.close();
  }
}
