---
description: Run /auto-task [M] for Elsync — drain Drive inbox and GitHub ready Issues, then wait up to M idle minutes (default 30) with the script-side wait in queue-next.py; each ticket via start-ticket.
---

# `/auto-task [M]`

1. Clean working tree; `git pull --ff-only`.
2. Follow the global skill `run-task` (`~/.agents/skills/run-task/SKILL.md`) in auto mode with idle timeout `M` (default `30`).
3. Each ticket: `.agents/skills/start-ticket/SKILL.md`.
