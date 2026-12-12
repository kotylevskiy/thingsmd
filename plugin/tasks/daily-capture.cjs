const { normalizePath, moment, Modal, Setting } = require('obsidian');

const { inList } = require('./model.cjs');
const { today } = require('../shared/local-date.cjs');

function requireDailyNotes(app) {
  const core = app.internalPlugins?.getPluginById('daily-notes');
  if (
    !core?.enabled ||
    !core.instance ||
    typeof app.commands?.commands?.['daily-notes']?.callback !== 'function'
  )
    throw new Error('Enable Obsidian’s Daily notes core plugin to capture into a daily note.');
  return core.instance;
}

class InboxFallbackDialog extends Modal {
  constructor(plugin, task) {
    super(plugin.app);
    const settings = plugin.settings;
    this.inInbox = inList(
      task,
      'inbox',
      today(),
      settings.logbook,
      settings.captureDestination,
      settings.enableWaiting,
      settings.timeZone,
    );
    this.dismissed = new Promise((resolve) => {
      this.resolve = resolve;
    });
  }
  onOpen() {
    this.setTitle('Daily notes core plugin is turned off');
    this.contentEl.createEl('p', {
      text: 'ThingsMD was set to save tasks to your daily note, but Obsidian’s Daily notes core plugin was turned off when you saved this task.',
    });
    this.contentEl.createEl('p', {
      text: this.inInbox
        ? 'You can find your task in Inbox. ThingsMD has also changed your default capture destination to Inbox.'
        : 'Your task was saved with its original settings. Inbox is now your default capture destination.',
    });
    new Setting(this.contentEl).addButton((button) =>
      button
        .setButtonText('OK')
        .setCta()
        .onClick(() => this.close()),
    );
  }
  onClose() {
    this.resolve();
  }
}

// Isolate the core-plugin/command integration: Obsidian has no public daily-note
// creation API. Let the core plugin apply its configured date, folder, and template.
module.exports = function installDailyCapture(plugin) {
  plugin.captureDestination = async (fields, { background = false } = {}) => {
    if (fields.project || plugin.settings.captureDestination !== 'daily-note')
      return { destination: fields.project || null };
    if (!plugin.app.internalPlugins?.getPluginById('daily-notes')?.enabled)
      return { destination: null, inboxFallback: true };
    const app = plugin.app;
    const daily = requireDailyNotes(app);
    const now = moment();
    const path = daily.getDailyNotePathBeforeAppLoads
      ? await daily.getDailyNotePathBeforeAppLoads(now)
      : normalizePath(
          (daily.options?.folder || app.fileManager.getNewFileParent('').path || '') +
            '/' +
            now.format(daily.options?.format || 'YYYY-MM-DD') +
            '.md',
        );
    if (!path)
      throw new Error('Check the Daily notes folder and date format in Obsidian settings.');
    let file =
      app.vault.getAbstractFileByPathInsensitive?.(path) || app.vault.getAbstractFileByPath(path);
    if (!file) {
      if (background && typeof daily.getDailyNote === 'function') await daily.getDailyNote(now);
      else await app.commands.commands['daily-notes'].callback();
      file =
        app.vault.getAbstractFileByPathInsensitive?.(path) || app.vault.getAbstractFileByPath(path);
    }
    if (file?.extension !== 'md')
      throw new Error(
        'Obsidian could not create today’s daily note. Check its folder and template settings, then retry.',
      );
    return { destination: file.path };
  };
  plugin.showInboxFallback = (task) => plugin.openDialog(InboxFallbackDialog, task).dismissed;
};
module.exports.requireDailyNotes = requireDailyNotes;
