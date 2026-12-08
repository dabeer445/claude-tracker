# Workstream tracker for Claude Code

Keeps each Claude Code session on its piece of work. It puts the workstream's goal and current
task into every session's system prompt, gives the agent a `tracker` tool for tasks, side quests,
decisions and test requests, and adds a pane where you answer decisions and mark tests passed or
failed. Data stays on your machine, one JSON file per workstream in `~/.claude/tracker/streams/`.

Made by Dabeer Farooqi.

## Install

Needs Node 18 or later.

1. Clone it to `~/.claude/tracker` (that exact path, the plugin looks for `tracker.js` there):
   ```
   git clone https://github.com/dabeer445/claude-tracker.git ~/.claude/tracker
   ```
2. In Claude Code:
   ```
   /plugin marketplace add ~/.claude/tracker
   /plugin install workstream-tracker@dabeer-local
   ```
3. Restart Claude Code, or run `/reload-plugins`.

To update: `git -C ~/.claude/tracker pull`, then `/reload-plugins`.

The agent calls you by the first name in `git config --global user.name`. To use another name,
set `TRACKER_USER` in your shell or in the `env` block of `~/.claude/settings.json`.

## Use

Ask a session to start a workstream ("track this in the tracker") or let it start one when it
plans tasks. `node ~/.claude/tracker/tracker.js` lists every command.

## Web page (optional)

`node ~/.claude/tracker/server.js` serves an overview of every workstream at
http://localhost:4999. With `TRACKER_NOTIFY=1` on macOS and `terminal-notifier` installed
(`brew install terminal-notifier`), it also reminds you about decisions and tests waiting on you.

## License

MIT, see [LICENSE](LICENSE). Copyright (c) 2026 Dabeer Farooqi.
