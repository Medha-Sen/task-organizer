# Task Organizer

A calendar, timeline and checklist for planning work across several deadlines. It runs as a static site on GitHub Pages. **All task data is encrypted** (AES-256-GCM, key derived from a passphrase with PBKDF2). The page can be public, but only people who know the passphrase can read the tasks.

## Views
| View | Use it for |
|---|---|
| **Calendar** | Month grid. Each task or subtask is a coloured bar from its start date to its due date; ⚑ marks the due date. |
| **Week** | One column per day with that day's work and its share of hours. The badge turns red when a day is over your daily capacity. |
| **Timeline** | Gantt chart of all tasks; expand a task to see its subtasks. Diamonds mark key dates. |
| **Checklist** | Tasks grouped by category, with checkboxes, status pickers, "where it's at" notes, links and progress. |

Every task and subtask needs a **start date, a due date and a description of what needs to be done**. The hours allocated are optional. Change the status (Not started / In progress / Blocked / In review / Done) from the checklist or the editor; every change is logged in the task's *Updates & comments* feed.

Keyboard: `N` new task · `T` today · `←/→` previous/next · `1–5` switch view · `Esc` close.

## Saving & sharing
- **Owner:** Settings → GitHub sync → paste a fine-grained token (only this repository, *Contents: Read and write*). After that, changes save by themselves about 10 seconds after the last edit (or click **Save now**). Each save commits the encrypted `data/tasks.enc`; people viewing without a token see it once Pages updates, usually within a minute or two.
- **Collaborators:** open the Pages URL and enter the passphrase. Without a token it's view mode: edits and comments stay in their browser. To save comments they need a *classic* token with `repo` scope (fine-grained tokens only reach repositories you own).
- If someone else saved first, the app pauses automatic saving and asks whether to load their copy (keeping your comments) or overwrite it.

## Outlook
- **Export (calendar icon):** downloads an `.ics` file with a reminder on each deadline, optional "start" reminders and optional all-day work spans. Import it into Outlook: *Add calendar → Upload from file*. Import into a separate calendar (e.g. "PhD Tasks") so you can delete it and re-import after big changes.
- **Add to Outlook** (in the task editor): opens that deadline in Outlook on the web. Choose work/school or personal Outlook in Settings.

## Privacy notes
- The repository holds only the encrypted file. The plaintext seed (`seed/`) and `PASSPHRASE.local.txt` are git-ignored.
- Task names never appear in commit messages.
- `noindex` keeps the page out of search engines. The page itself (not the data) is public unless your GitHub plan supports private Pages.
- Choose a long passphrase and share it privately. You can change it in Settings → *Change passphrase* and then save.

## Local use
```powershell
node tools/serve.mjs 8080      # then open http://localhost:8080
```
Command-line encryption, e.g. to rebuild from the seed:
```powershell
$env:TASKS_PASSPHRASE = "<passphrase>"; node seed/build-seed.mjs; node tools/encrypt.mjs encrypt seed/tasks.seed.json data/tasks.enc
```
