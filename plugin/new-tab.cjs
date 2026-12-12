const { Notice, setIcon } = require('obsidian');

module.exports = function installNewTab(plugin) {
  const { workspace } = plugin.app;
  const selector = '.ot-new-tab-task';
  const mount = () => {
    for (const leaf of workspace.getLeavesOfType('empty')) {
      const list = leaf.view.containerEl.querySelector('.empty-state-action-list');
      const first = list?.querySelector('.empty-state-action');
      if (!first || list.querySelector(selector)) continue;
      const button = list.createEl('button', {
        cls: 'text-icon-button tappable mod-pill empty-state-action ot-new-tab-task',
        attr: { type: 'button' },
      });
      setIcon(button.createSpan('text-button-icon'), 'square-check');
      button.createSpan({ cls: 'text-button-label', text: 'New task' });
      first.after(button);
      let task,
        destination,
        inboxFallback,
        placed = false;
      button.onclick = async () => {
        if (button.disabled) return;
        button.disabled = true;
        try {
          if (!task) {
            ({ destination, inboxFallback } = await plugin.captureDestination(
              {},
              { background: true },
            ));
            task = await plugin.createTask(destination ? { project: destination } : {});
          }
          if (destination && !placed) {
            await plugin.transferTask({ id: task.meta.id, destination });
            placed = true;
          }
          if (inboxFallback) {
            await plugin.updateSettings({ captureDestination: 'inbox' });
            inboxFallback = false;
            await plugin.showInboxFallback(task);
          }
          // Older Daily notes versions can open the new daily note in this tab.
          if (!button.isConnected && (!destination || leaf.view.file?.path !== destination)) return;
          await leaf.setViewState({
            type: 'markdown',
            state: { file: task.file.path, mode: 'source', source: false },
            active: workspace.activeLeaf === leaf,
          });
        } catch (error) {
          new Notice(error.message);
        } finally {
          button.disabled = false;
        }
      };
    }
  };
  workspace.onLayoutReady(mount);
  for (const event of ['active-leaf-change', 'layout-change'])
    plugin.registerEvent(workspace.on(event, mount));
  plugin.register(() => {
    for (const leaf of workspace.getLeavesOfType('empty'))
      leaf.view.containerEl.querySelector(selector)?.remove();
  });
};
