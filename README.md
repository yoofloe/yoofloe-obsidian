# Yoofloe

Search, summarize, and edit notes with AI.

Ask a question about a project, trace an answer back to your notes, or turn a rough meeting transcript into a plan. Yoofloe works inside Obsidian on desktop and mobile. You choose which notes it can read, where it can write, and whether to review changes before they reach your vault.

AI features use your own OpenAI API key. Selected content goes directly to OpenAI, and API charges apply. You can search locally without an API key.

[User guide](docs/guide.md) · [Privacy and data flow](PRIVACY.md) · [Support](https://www.yoofloe.com)

## Try it with one note

Open a meeting note and run **Yoofloe: Open** from the command palette. You can also use the sparkle icon in the ribbon or open Yoofloe from the note menu. The title above the conversation shows which note is connected.

1. In **Settings**, choose a model, enter your OpenAI API key, and select **Save**. Saving stores the key locally. It does not send a paid test request.
2. Open **Access** and choose **Ask only**. Set **Notes AI can read** to **Current note** so your first question stays close to the document on screen.
3. Choose **Provided only** to work from the material you supply. With a long note, highlight the relevant passage and check the selection in the composer.
4. Use **Preview data** to inspect the initial input. Then send a question like this one.

> What did we decide in this meeting? List each commitment, its owner, and its deadline. Mark anything we left open.

The answer appears in chat. Check it against the original note. If a date or assignment looks doubtful, ask Yoofloe to quote the line that supports it. You can then copy the answer as Markdown or give Yoofloe permission to create a separate follow-up note.

For help writing a request, choose **How to ask**. Pick a review, edit, or creation template, then use **Use draft** to put it in the composer. You can change the wording and check the suggested permissions before you send it.

## Find answers across your vault

When a question spans several notes, open **Yoofloe: Open note tools** and choose **Search with sources**. Search runs locally. Review the matching passages, select up to six excerpts, and ask a question about them. The answer includes numbered sources that take you back to the relevant lines.

> Compare the dates in the project brief and the last two meeting notes. Which milestones changed? Show the source for each date.

For a broader search, choose **Note folder** or **Vault** as your read scope. Yoofloe can search filenames, inspect headings, and read relevant sections as it works. A folder scope includes its subfolders. You can exclude private folders in **Access**.

If a task depends on complete coverage, ask which notes and sections were checked. A search result can represent just one passage in a long document. For a detailed comparison, select the exact sections or attach the source files.

### Choose the sources for a question

**Provided only** keeps factual research within the material you supply and the notes you allow. It is useful for answering questions about internal documents, studying a chapter, or checking a draft against a reference. AI requests still go to OpenAI.

**Expanded** can bring in web research, data analysis, and image generation when the task calls for them. Ask for links if you need to verify a current fact, or ask Yoofloe to separate findings from your notes and findings from the web.

> Compare our draft checklist with the latest published requirements. Link each suggested addition to its source and flag any points that need human review.

## Write, connect, and organize

Use chat when you want to refine the result over several messages. For a focused action, open **Note tools** from the editor or the wand on the chat toolbar. The editor uses the active note or selection. The toolbar uses the note connected to the conversation. **Send once** starts one paid request using the input shown in the tool.

| Goal | What to try |
| --- | --- |
| Improve a draft | Shorten a passage, translate it, or turn it into a table. |
| Connect notes | Find related notes, compare similar passages, or build a linked index. |
| Plan follow-up work | Extract tasks, review unfinished work, or prepare a weekly report. |
| Study a topic | Make flashcards, a quiz, a glossary, or a concept map. |

### Edit a passage in context

Select a paragraph and describe what should change and what must stay intact. For a translation, name the target language and list any terms, identifiers, or measurements that must be preserved. For a rewrite, specify the audience and desired length.

> Rewrite this update for a project lead. Keep every date and quantity. Put decisions first, then risks and next steps. Leave the rest of the note unchanged.

Review the result before saving. **Recent drafts** can reopen up to four recent writing results for the same chat and note. They expire after 30 minutes or when the plugin unloads. Copy or save a draft you want to keep.

If you often use the same instructions, save them under **My commands**. You can also pin up to six built-in tools. Saved commands and pins stay on this device.

### Build a project index

Choose the project folder as your read scope and **New documents** as your write target. Pick a working folder for the index, then ask for a new note that links back to the originals.

> Create a project index grouped by decisions, open questions, and reference material. Use existing note titles as links. Flag possible duplicates for me to compare.

A linked index gives you a place to start without moving the underlying notes. If two documents overlap, compare them before deciding what to keep. For a later reorganization, review proposed titles, folder moves, tags, and link updates individually.

### Turn notes into study material

Select a passage and ask for questions at the level you want to practice. You can save the results as Markdown, create a text-only Canvas, or retry missed questions locally. For language study, ask for a short example in the target language and a separate explanation of the grammar.

> Make five questions from this passage. Give each answer a brief explanation and point to the sentence that supports it.

### Turn a week of notes into a report

Pick the notes you want to cover and choose a weekly report in **Note tools**. Periods use the last edit date on this device. Check the selection if you recently revised an older note or imported material from a different week.

> Group this week’s work by project. Link each completed item to its source, then list open decisions and the people waiting for an answer.

For a quick check between reports, you can inspect unfinished tasks or prepare a daily note locally. Save the report in a separate note if you want to compare it with next week’s progress.

## Decide what AI can change

Read access and write access are independent. If you want to gather information from a folder but only edit the note in front of you, set the read scope to **Note folder** and the write target to **Current note**.

| Write target | Where changes are allowed |
| --- | --- |
| Current note | Only the connected note. Creating other notes is blocked. |
| New documents | New notes in the output folder and revisions to notes created by the same task. |
| Note folder | Notes within the chosen folder and its subfolders. |
| Vault | Permitted notes across the vault, subject to exclusions. |

**Allowed actions** controls the kinds of operations Yoofloe can perform. **Ask only** keeps files unchanged. **Write and edit** allows changes within the write target. **Organize notes** also supports folder creation, moves, and proposals to send notes to the trash. **All actions** still respects your read and write boundaries.

Turn on **Settings → Access → Confirm changes before editing** to inspect proposed changes in chat. Check the target paths and compare the text. Approve the proposal, choose **Revise** to request a different approach, or choose **Skip & stop** to keep earlier work and end the task.

Note tools require separate approval before writing. Moving notes to the trash also requires a separate decision. If a note changes while you are reviewing it, request a fresh proposal so you can see the effect on the latest version.

### Switch notes without losing your conversation

Opening another note does not automatically redirect the chat. Select **Use opened note** to connect it to your next message. If the note is outside the current folder, review the access options before switching. Select the connected title to check the full path or investigate a **Read only** label.

You can also choose **Conversation actions → Choose note** or **Chat without a note**. A running or paused task keeps its original target. This lets you inspect a source while another note is being edited.

## Work with attachments

Use **+** to attach images, PDFs, Office documents, spreadsheets, or recorded audio. Review the selected files before sending. You can attach up to ten files with a combined size of 45 MiB. Individual file limits also apply.

- **Documents** — Compare a proposal with a checklist or extract action items from a report. A PDF can preserve charts and images that text extraction from an Office document may omit.
- **Spreadsheets** — Ask for calculations across the full workbook and specify the sheet, column names, units, and treatment of blank cells. Check which rows were included before relying on a total.
- **Audio** — Attach a recording and ask for a transcript, decisions, and unresolved questions. Transcription can incur a separate charge.
- **Images** — Attach a screenshot to explain a problem, or use Expanded mode to generate an illustration for a note.

Choose **Save attachment** to keep a generated image, chart, or document. Check the destination first. Saving a file manually does not expand the AI’s permission to edit other files.

## Manage requests and recover work

One task can involve several paid requests. For example, Yoofloe may search for a source, read it, and then draft an answer. Choose **1 request**, **Custom…**, or **No limit** before starting. New settings default to **No limit**. Request counts and thinking depth affect usage, but neither sets a fixed spending cap.

The activity view separates model calls, tool actions, and completed note changes. If a task reaches its request limit, review what has already been saved. Increase the total limit and choose **Continue** to resume, or **Finish here** to keep the completed work.

**Stop** prevents further requests and file actions. A request that has already reached OpenAI may still incur charges. If you are unsure whether a change was saved, check the activity log and the affected note before sending the same instructions again.

### Change direction during a task

Use **Steer the current task** when a new instruction changes the work in progress. For instance, if you realize that two departments use different date formats, ask Yoofloe to preserve the original dates until you can check them. A steer can take effect at the next safe step. It cannot undo completed edits.

Use **Queue after this task** for a separate follow-up, such as turning the finished summary into a checklist. Each queued message keeps its own reference and attachments. Pause the queue if you want to inspect the first result before the next request starts.

### Review or undo edits

Use **Revert changes from this task** to restore eligible files. Yoofloe checks the saved version first and preserves newer edits when it cannot safely restore the earlier text. Review the changed-file list if a restore is incomplete. Original note backups are stored under `Yoofloe AI/Backups/`.

For an interrupted task, open **Settings → Diagnostics → Recent issues** or choose **Copy logs** from the task. The report shows the last confirmed step, saved changes, and available recovery actions. Remove any private information before sharing a report.

## Use Yoofloe across devices

Conversations stay on the current device by default. Choose **Sync with this vault** for a conversation to share completed messages through your vault. Include the shared conversation folder in sync. Drafts, attachments, and outstanding approvals remain on the device where you started.

On Android, **Recover interrupted responses** lets you check an accepted response after a connection interruption. This option uses temporary storage at OpenAI. **Continue when switching apps** can resume eligible work while Obsidian is still running. See the [Android recovery guide](docs/guide.md#waiting-for-a-background-response) for the differences between checking a response and sending a new request.

## Optional email import

Convert a saved `.eml` file to a Markdown note locally, including supported attachments and Excel tables. Choose **Convert email to Markdown** for a single message or **Automatic email notes** for a folder. No AI key is required for conversion. [Email and spreadsheet guide](docs/guide.md#read-saved-emails-across-devices)

## Privacy and setup

Yoofloe runs on desktop and mobile with Obsidian 1.11.5 or later. AI features send your prompts, permitted note excerpts, and selected attachments directly to OpenAI using your key. API billing is separate from a ChatGPT subscription. Preview the initial input and check your access settings before working with private material.

[Full user guide](docs/guide.md) · [Privacy and data flow](PRIVACY.md) · [OpenAI pricing](https://developers.openai.com/api/docs/pricing) · [Support](https://github.com/yoofloe/yoofloe-obsidian/issues)
