# Yoofloe user guide

Requires Obsidian **1.11.5+** on desktop or mobile. Open **Yoofloe: Open** from the command palette.

## Start

1. Install **Yoofloe**, plugin ID `yoofloe`, and open its sparkle workspace.
2. Open settings, choose a model, enter **your own OpenAI key**, and choose **Save** once.
   The same button stores model/thinking settings and the new key together. An empty key field keeps the existing key.
   The UI confirms local storage; it does not make a paid key-validation call.
3. Describe the task. Attach the current note or use **+** to add images, documents and audio.
   **Expanded** is the default; choose **Provided only** when factual evidence must stay within supplied material.
4. Check **Allowed actions**, **Notes AI can read**, **Write target**, the working/output folder,
   model, thinking depth and maximum requests. **Preview data** previews the initial input locally.
5. **Send** starts the task and authorizes its permitted reads and changes. The same fixed-size button becomes **Stop** during work.
   In **Ask**, press **Ctrl+Enter** to send (**⌘+Enter** on Mac) or **Enter** for a new line. The input starts at two lines, grows to three, then scrolls.
   A task can make several paid API requests. Choose **1 request**, **Custom…**, or **No limit**.
   **No limit** is the new default; explicitly saved limits remain available as Custom. No-limit mode continues until completion, Stop or a technical stopping condition;
   API charges can accumulate. It does not remove provider context/rate/credit limits. There are no automatic retries.

At a finite boundary the task pauses. Increase the **total** limit or choose no count limit, then **Continue** using
the same model, original scopes, tool results and cumulative usage. Completed writes are not replayed. **Finish here**
ends continuation without sending another request. Continuation is available while the current vault session stays open;
closing/restarting the app keeps saved answers and completed changes but does not automatically resume requests.
If an OpenAI host lookup failure pauses the task, restore the connection and choose **Send new request** in that vault session.
On Android, long OpenAI replies use an HTTP stream. The plugin waits for the final response before executing any returned note edits.
On supported Android WebViews, Yoofloe reads the final event directly from OpenAI as it arrives.
The screen can stay awake during preparation, input checks and generation. If Obsidian is hidden before generation, the task pauses.
Continue reuses a verified input count when the prepared request is identical.
If the Android transport fails before returning a usable response, keep Obsidian visible and choose **Send new request** to resume from the last confirmed step in the same vault session.
The earlier request still counts toward the total and may incur charges. With a finite hosted-tool limit, an unconfirmed request that included hosted tools pauses those tools for the task.

Android users can opt in to **Settings → Privacy → Recover interrupted responses** on this device. OpenAI temporarily stores request and response data for retrieval. Once OpenAI returns a response ID, **Check response** retrieves that same response, even at the task’s request limit. This manual check can handle permitted actions from the result. It pauses before a further paid request. Automatic continuation after switching apps still follows your existing choice and limits. The device saves the ID in its encrypted conversation state. After reopening Obsidian, **Retrieve saved response** checks the result for the original message. File actions from a closed session require a new task. [OpenAI background mode](https://developers.openai.com/api/docs/guides/background)
With response recovery enabled, Android users can also enable **Continue when switching apps** for new tasks. Approved model requests and note actions can continue while Obsidian is still running. After returning to the same vault session, the plugin can automatically continue a safe unsent step or look up an accepted response by ID. Model requests still count toward the task's limit. An uncertain submission or an OpenAI server error needs your review.

### Waiting for a background response

The status bar shows the last verified OpenAI state, time since acceptance and the number of successful status checks. **Queued** means the request is waiting at OpenAI. **In progress** means processing has begun. Several HTTP 200 status checks can belong to a single model request. The answer appears when the final response is available.

- **Check later** pauses checks on this device. The request can still run at OpenAI and incur charges. Returning to the app does not undo a manual pause.
- **Check response** resumes checking the same response. Do this before the saved response expires. If the result contains permitted note actions, the usual permissions and edit review settings apply.
- **Stop** while waiting or **Cancel response** while paused requests cancellation. A confirmed cancellation ends that response. Starting again requires a new request.

For long waits, copy the diagnostics to see the last verified state. If speed matters more than depth, consider a lower thinking depth for your next task.

Opening the first note connects it to a conversation that has no note, even when an earlier answer or unsent draft is present.
Once a note is connected, browsing another note offers **Use opened note** above the conversation; it never silently switches the active task.
The connected title shows the target for your next message. Earlier replies stay in the conversation.
If there is a reference from another note, check **Include the previous reference** to keep it for comparison.
Otherwise **Connect note** removes that reference and its images from the draft. The message stays.
During a task, finish it or use **Stop** before switching. If a move to Trash is pending, review it first.
If the opened note is outside the working folder, the guide names the boundary and offers **Use Current note**.
Review the proposed permissions first. Confirming saves the new scope without moving the working folder.
Ask only and New documents keep their existing limits. Protected and excluded notes stay blocked.
If you see **Read only** beside a note, select its title to check edit access.

Choose **How to ask** near the input estimate or in the conversation menu. Pick review, edit or create
to preview a local request template with your own draft and the current access requirements.
**Use draft** puts the suggestion in the composer for you to edit. Only **Send** starts an AI request.
Tap the connected note to see its full path. **Conversation actions → Choose note** opens the note picker, including **Chat without a note**. Choosing a different note keeps the conversation, draft and permission settings.
Running or paused tasks keep their original note.

Use the **Chat** and **Settings** tabs at the top of Yoofloe to switch between two full-height views.
The tabs preserve the conversation, draft and both scroll positions. With a tab focused, use the left and right arrow keys to switch.
**Plugin settings** opens the global preferences. **Stop** is available in Settings while a task runs.
The search icon beside the note opens local conversation search in the same toolbar. It searches saved requests, answers and attachment names, highlights matches,
and pages through older archived conversations without an AI request. Previews remain bounded for mobile performance.
Close search with **×** or **Esc** to return to the note. The down arrow at the end of the toolbar jumps to the latest message.
Follow-ups in the same conversation retain recent user directions when you connect another document or change models.
For example, after asking for Polish readings in parentheses, choose another note and ask to do the same there.
The current note and Access settings govern the new task. Recent directions use a bounded local context budget.

Open the conversation’s **Conversation actions** menu to **Copy conversation** or **Select messages**.
Choose individual requests and responses, then **Copy selected**. The copy button on a response copies its Markdown.
Drag across conversation text and right-click **Copy** for a partial selection. Touch devices support text selection
and the message selection controls. Full and selected message copies load their saved original text, including older messages.
The conversation shows user requests, assistant answers, actual confirmed operations, sources and returned files.

Use **Copy logs** in a task's activity details or the conversation menu for a timeline and a structured report.
**Settings → Diagnostics → Recent issues** finds reports from interrupted tasks, vault sync, Calendar and ChronoHUD on this device.
Reports keep the last verified step, observed request and reply status, saved changes and recovery actions.
Reports are available for seven days in an encrypted device archive capped at 2 MiB. The copied report contains diagnostic metadata and anonymous note or file references.

The task reads relevant excerpts as needed within your chosen data scope; it does not upload the whole vault upfront.
The model control shows the full GPT version/name and the exact selected API model ID. Choose **GPT-6.3 Astra** (`gpt-6.3-astra`) in the composer or plugin settings. It supports Model default and the Low, Medium, High, Xhigh and Max reasoning levels. Your saved model stays selected until you change it.
Images use GPT-Image-2.6 Flare. Image planning uses Low for Fast/Light or Model default, Medium for Balanced, and High for deeper settings. This separate image setting keeps Fast text responses compatible with image generation; image rendering can still incur tool charges.
Choose **Working / output folder** to browse a collapsible folder tree like the file explorer, including the vault root.
Search reaches every existing subfolder; larger search results have an explicit **Show more** control.
This picker uses local folder names only. It cannot choose an external computer/device folder, and cancelling keeps your previous choice.
Folder scope includes subfolders while exclusions continue to apply. Selecting an output folder does not expand Current note scope.
**All actions** offers every supported action while retaining the separate data and change scopes you choose.
**Preview data** is inside the data/permissions section and makes no API request. It previews initial input, rather than predicting every later tool read.

Yoofloe has no server or cloud database. Yoofloe does not receive your notes, prompts or answers.
When you choose Send, task data goes directly to OpenAI using your API key; API charges apply.
Conversations are stored on this device by default. In **Conversations**, open a conversation's menu and choose
**Sync with this vault** to make its completed messages available on other connected devices. Include the
`Yoofloe AI/Shared conversations` folder in your Obsidian Sync settings. Anyone with access to the local vault files can read
the shared records. Confirm that the remote vault uses end-to-end encryption. Open the conversation from
**From this vault** on the other device. If edits diverge, choose which version to continue. **Stop syncing** saves a
device copy of received versions and removes the shared files. Drafts, attachments and approval state stay on their device.
Choose **Delete** in a conversation's menu to remove that conversation and its draft from this device. For a shared
conversation, the vault copy stays available on other devices. Saved notes and API keys are kept.
See [privacy and local data controls](../PRIVACY.md) for OpenAI retention, local removal and scope details.
Note titles and vault-relative paths returned by search can also go to OpenAI. Select a passage while the Yoofloe pane is
open to attach a reference. Opening Yoofloe from a selected passage works too. Use the selection icon in the composer to
preview the passage or create local image pages. In the preview, **Remove reference** removes the passage and its selected
images from the next message. The restore icon in the same spot brings them back.
References guide the task. **Access** continues to control which notes the task can read and edit, including other passages
or notes. Open editor text, including unsaved changes, is used.

If the note changes after you select text, choose **Open note**, highlight the passage again, then return to chat.
For an unrelated question, choose **Remove selection**. Your draft and connected note stay in place.
If you attached the whole note, **Refresh note** uses its latest text. Check the draft, then press **Send**.

Long passages have versioned continuation cursors and reading coverage. Queue stores each message's reference and
attachments. A steer containing new reference material or attachments joins the next safe model request.

The input-size indicator is a local estimate for the next message. After sending, large requests, files and compacted
context are counted through the OpenAI input-token endpoint before generation. Known models reserve room for output and
reasoning. A failed size check keeps the draft and completed work. The activity details separately report cumulative
model usage. Image previews use the selected Markdown only, with embedded files shown as text.

With automatic compaction enabled, a task that still has work to do can use one OpenAI compaction request
when an over-threshold reply provides no usable checkpoint. This counts toward the API request limit.
If compaction fails or the next input is still as large, the task pauses for review. **Retry compaction** requests compression again. **Send new request** sends a new model request and may incur charges. **Finish here** keeps confirmed edits.
If the same two note reads alternate three times without a change, the task pauses before the next request. You can steer it toward a different section or finish. Activity separates model calls, compaction, audio, response checks and input checks.

## Note tools

Find a tool by its English name or Korean search terms such as 번역, 내부 링크 or 카드. Filter by category, open a tool and use the pin button to keep up to six built-in tools at the top. Pinned tools and named commands stay on this device. Choose **Saved** to see all saved commands.

**Recent drafts** lets you reopen up to four completed writing results from the same chat and note for 30 minutes after generation or the last edit. The list is temporary and is cleared when the plugin unloads. The limit is shared across notes. Save or copy important text. Oversized results and drafts containing detected credentials are excluded. If a source has changed, copy the earlier result instead of editing the original in place.

A new search keeps the previous successful answer collapsed with the original question and numbered sources. **Copy answer** copies only the answer text. Choose **Copy question, answer and paths** to include the question and vault-relative source locations. **Clear answer** discards it. Leaving the search tool also discards it.

Open **Yoofloe: Open note tools** from the command palette, use the wand on the chat toolbar, or choose **Note tools** in the editor menu. In very narrow panes, look under **Conversation actions**. The editor uses the active note or highlighted passage. The chat toolbar uses the connected note. Check the source above the tool before continuing.

- **Write** — improve, shorten, translate, expand, continue or format a passage. Create a compact table, review quality, or fill a template from another permitted note. Save reusable instructions under **My commands**. Saved commands are local to this device and appear first in search.
- **Connect** — find related and unlinked notes, compare documents, check possible duplicates, revisit older notes or create a linked index. Review each link before adding it. Similar words alone do not prove that two notes are interchangeable.
- **Search with sources** — search locally, then select up to six excerpts for a grounded question. The numbered sources jump to the relevant lines. Verify each claim in the original passage.
- **Organize** — preview suggested titles, folders and tags. Review each move or property edit separately. Extract tasks or prepare daily, weekly and monthly reports from selected notes. Periods use the last edit date on this device. Prepare a daily note or inspect unfinished work without a model request.
- **Study** — create flashcards, multiple-choice and written quizzes, a glossary, or a concept map. Retry missed questions locally. Save material as Markdown or create a new text-only Obsidian Canvas.

### Control and limits

Opening a tool does not send anything to a provider. Review the instructions and input before choosing **Send once**. Each approval starts one paid OpenAI request with your selected model. Tools use a separate foreground request with no chat history, external search, background retrieval or automatic retry. Keep the tool open until the reply arrives. Copy or save results you want to keep. An already sent request can incur charges after closing.

All writes in Note tools require a separate confirmation, including when chat edit confirmation is off. **Ask only** does not write. Use **Settings → Access** to choose a read scope and write target. Folder suggestions need an existing destination and appropriate permissions. File moves do not update backlinks automatically. Markdown changes use the existing recovery journal. A Canvas is a separate new file, managed in Obsidian outside chat recovery.

There is no vault scan on startup. A tool can list up to 2,000 permitted notes with a traversal limit of 10,000 entries. Discovery checks at most 32 candidates per page. Organizer previews accept up to eight sources. Note tools read notes up to 1 MiB and limit request data to 48,000 characters, with smaller excerpt limits in some tools. Use the chat workspace for larger documents or multi-step work.

## Sources and attachments

**Expanded** uses permitted notes, supplied attachments, general knowledge and live web research as needed.
Current-news/search requests perform a real search, and saved research notes include clickable sources.
**Provided only** omits web search and excludes prior expanded-mode answers from new-task context. It still
supports writing, translation, calculation and analysis of supplied facts. It uses OpenAI and is not offline AI.
Switching source modes never expands note read/write permissions.

Use **+** to select up to 10 files, 45 MiB combined. Images can be up to 20 MiB each, and audio recordings can be up to 25 MB each. Files are copied to encrypted device storage;
selection makes no provider request. **Send** authorizes sharing the selected files with OpenAI.
Supported inputs include PNG/JPEG/WebP, PDF, Office documents/spreadsheets, text/code and recorded audio
(MP3, M4A, MP4, WAV, MPEG/MPGA and WebM). Unsupported or oversized files show an error before upload.
Audio uses `gpt-transcribe`; each new transcription counts toward the API request limit and has an audio charge.
Completed transcripts are cached and reused on continuation. Removing a chip excludes that file from the next
request; it does not erase the original file. Completed attachments remain visible in the conversation; **Attach again** explicitly selects them for a follow-up.
The composer clears its attachment selection when that task finishes. A paused task keeps its original attachments.

Office inputs expose extracted text, not embedded images; use PDF to preserve document charts/images.
Spreadsheet previews may cover only the first 1,000 rows per sheet. The uploaded file is also available to the
analysis container so the model can perform full-file calculations rather than claiming complete coverage from a preview.

Uploaded file objects are requested with a one-hour expiry and deleted after the task finishes or stops when possible.
Pausing retains them for continuation within that expiry. This is separate from OpenAI abuse-monitoring retention.
Generated images, charts and documents are cached locally with type/size/hash checks. **Save attachment** or the
permitted file tool copies a verified result into the chosen output folder without overwriting existing files.
Per-file generated downloads are streamed with a 12 MiB cap, including when OpenAI reports an unknown file size. File transfer and cleanup calls do not consume the model/transcription request count. Recovery keeps newer human edits.

Model, compression and transcription requests and built-in search/analysis/image calls have separate counters and optional limits, both defaulting
to **No limit**. Hosted tools and transcription can add charges beyond text tokens; a request count is not a price cap.
Read [OpenAI pricing](https://developers.openai.com/api/docs/pricing) before choosing a large task.

## What it can do

- **Ask only:** explain, summarize, translate and search permitted notes without modifying files.
- **Write and edit:** create documents, rewrite or append text, update requested properties, link notes and rename the current document within its folder.
  Document title changes use the Markdown filename/tab title; body headings are separate. Moving between folders requires an organizing mode.
- **Organize notes:** also create folders, rename/move notes and propose Trash operations. Moving notes
  does not silently rewrite backlinks; link updates are separate, version-checked edits within your scope.
- Write ordinary Markdown: headings, lists, tasks, tables, internal links, blockquotes, LaTeX math,
  Mermaid flowcharts, sequences, mindmaps, timelines, pie charts and numerical charts.
  Charts must use supplied or verified retrieved data; the model is instructed not to invent measurements.

The model requests typed tools; local code checks permissions, paths, note versions and recovery before performing them.
Turn on **Settings → Access → Confirm changes before editing** to review AI-proposed vault changes on this device.
The review shows the file paths and proposed text, property, or path changes. For long edits, open a numbered section or compare the full text. Approve the proposal as a group, choose **Revise** to send a new direction for a fresh proposal, or choose **Skip & stop** to keep earlier work. Sending a revision may incur additional API charges. **Review Trash** opens the separate confirmation. **Keep notes** dismisses the proposal without moving files.
A changed note needs a fresh proposal. **All actions** and broad write targets show a small warning in the toolbar that opens **Access**.
Chat tables fit the panel and wrap long cells. When there is too little room for the columns, each row shows its values with their column labels.
Expanded mode adds OpenAI-hosted web search, Python analysis and image generation when needed. The analysis
container has network disabled. No code is executed on the user's computer or phone. Hidden/configuration files are
blocked. Calendar proposals go through a separate review in the Android app. Active HTML, remote embeds, executable plugin blocks and unsafe Mermaid features
are made inert. Verified generated local image attachments can be embedded in notes.
Other installed plugins can still interpret ordinary Markdown; review generated content in the context of your vault.

### Scope and cost

Read scope and **Write target** are independent. Read scope offers **Current note**, **Note folder** (including subfolders), or **Vault**.
For writing, **Current note** permits changes only to the attached note; it cannot create notes, folders or automatically save generated files, even with **All actions**. A title change stays in that note's folder. Without an attached note, no note is writable.
Choose **New documents** explicitly to create Markdown notes in the output folder without changing existing notes. The same task can read, revise and rename only the notes it created. A later task needs an appropriate write target to edit those now-existing notes.
**Note folder** and **Vault** allow changes within those selected scopes. New files still use the output folder. In **Note folder** mode the picker also sets the access boundary for existing notes and subfolders; changing it changes that boundary. **Current note** never gains creation permission from a folder selection. Broader writes do not bypass a narrower read scope.
The manual **Save attachment** button saves only the selected verified file and does not expand AI permissions. Existing notes, keys and saved scopes are preserved on upgrade; a saved Current note scope now follows this strict behavior.
An empty folder means the vault root. Exclude private folders with one vault-relative path per line.
Configuration, hidden folders, AI backups/history and detected credential strings are blocked.
Credential detection is a precaution, not a complete secret scanner.

Search considers at most 2000 permitted metadata entries and reads bounded pages of up to 32 candidates;
the agent can request another page. Note excerpts are at most 32 KiB per read; outlines and line ranges
support long notes. Partial coverage is returned explicitly. Input and device-size safeguards still apply.

Model choices include an economical default and a **Custom** model ID field with examples.
**Thinking depth** offers supported effort values for known models; unknown custom models use the model default.
Higher effort may cost more. Effort does not expand file permissions or control response length.
No plugin output-token cap is sent. OpenAI's own limits still apply.

### Recovery and continued work

Hiding the workspace panel keeps the task running. **Stop** prevents further model requests and file actions. With Android response recovery enabled, Stop also requests cancellation of an accepted background response. OpenAI may charge for processing already performed.
Drafts, the latest result, and bounded previous answers are saved locally in the plugin's configuration folder.
A new task keeps up to two bounded prior turns as context. Opening another note does not silently retarget a task.

Before content changes, exact originals are verified in **Yoofloe AI/Backups/** and a recovery record is written
in `.obsidian/plugins/yoofloe/tasks/` (or the vault's custom configuration directory).
**Revert changes from this task** only restores files whose current content still matches the recorded version.
Newer user edits, occupied filenames, modified backups and uncertain operations are kept.
Empty folders are retained. Review the changed-file list and use original backups for manual recovery if needed.
**Trash always requires a separate user choice** after reviewing the concrete notes.

Backups, drafts and results can contain private data and consume local/sync storage. No automatic backup deletion is performed.
After checking your work, you can remove unneeded backups and recovery records yourself. They are excluded from AI tools.

Old Writer and Capture panels are consolidated into this one workspace after their saved layout state is backed up locally.
Existing Markdown, plugin settings and secret IDs are preserved. No Yoofloe account, hosted database or migration sign-in is required.
Historical cloud and MCP-wrapper releases through 0.3.31 remain historical; this release does not reactivate or ship them.

## Optional Android app context

Open **Workspace settings → App context** in Obsidian on the Android phone or tablet that runs the selected app.
Use the same Android profile and a vault in shared device storage. The plugin shows the next step as you start a lookup,
approve it in the app, and return to review excerpts. **Check reply** is available while a request is pending.
Local lookups make **no AI call**. Choose the excerpts to include before sending a message to OpenAI.
Calendar changes take effect after you review and apply a proposal in the Calendar app.

### Yoofloe Calendar

With [Yoofloe Calendar 1.8.14 or later](https://play.google.com/store/apps/details?id=com.yoofloe.calendar), choose
**Check Calendar connection**. If prompted, choose this vault’s **Yoofloe Calendar Inbox**, then tap **Share capabilities**.
Return to Obsidian, choose workspaces, record types and dates, and tap **Find records in Calendar**.
Review the search in Calendar and return to Obsidian for the excerpts. **Quick Calendar lookup** supports Calendar 1.8.5 or later.

Archive, Trash, financial records and attachment metadata have separate controls. **Draft workspace changes** prepares
supported Schedule, Study, Project and Notes changes. Review and apply proposals in Calendar. Use **Revert in Calendar**
for a confirmed batch or **Check status in Calendar** to recover a missed reply. Full-record Markdown snapshot import remains available in Settings.

### ChronoHUD

With [ChronoHUD 1.3.0 or later](https://play.google.com/store/apps/details?id=com.yoofloe.chronohud), choose date cards,
timeline text, Mandalart goals or Eisenhower tasks. Tap **Open ChronoHUD to approve** and choose this vault’s
**ChronoHUD Inbox** in ChronoHUD. Review the excerpts and tap **Approve and return to Obsidian**.
ChronoHUD is a read-only source. It calculates date metrics locally and keeps each excerpt’s original H reference.

## Read saved emails across devices

On the device where you save email, choose **Yoofloe → Automatic email notes** in the command palette.
Choose one folder and confirm **Enable on this device**. You can also right-click a folder or go to
**Settings → Yoofloe → Automatic email notes → Manage**. The setting is off by default and local to this device.

Save a complete `.eml` file directly inside that folder. Yoofloe creates a sibling Markdown note with the same base name.
For example, `Inbox/Meeting.eml` becomes `Inbox/Meeting.md`. When the vault opens, the plugin also checks
that folder for messages missing their notes. Subfolders are separate. A missing note can be regenerated on
the next startup while its email remains in the watched folder. Turn off the watcher before deleting a note permanently.
If the folder is missing or its creation time changes, choose it again. Without a creation time the selected
folder is watched for this session only. For slow downloads, finish saving elsewhere and move the complete file
into the folder. A paused single-part copy can look like a complete message.

Your usual vault sync can carry the **Markdown note** to another device, even when it skips the email.
Include the folder in sync. The receiving device only needs Obsidian. The source device must open the vault with Yoofloe enabled.
For one message, choose **Yoofloe → Convert email to Markdown** or right-click an email.

Conversion runs locally without AI, a key or a mail account. It includes the subject, sender, date, recipients
and readable body. Wide tables are split into numbered sections. HTML formatting, complex merged cells
and interactive links may differ. Import never overwrites a note. Use a distinct filename for each message.
The limits are 25 MiB per email and 2 MiB per generated note. Encrypted messages require a readable export.

### Readable email notes

New imports start with **Improve readability** enabled. Under **Automatic email notes → Import options**
expand **Formatting options** to choose which signatures and earlier messages to collapse, and whether
to format a line of repeated IDs and quantities as a list. The original sender and date are available
under the compact header. The filename and original subject are preserved. Different messages with the
same subject stay separate. Ambiguous matches wait for review.

To improve an earlier note, right-click the note or its parent folder and choose **Improve email formatting**.
You can also use the command palette. Review the before and after text and approve the selected notes.
This works without the original email. It cannot reconstruct missing text or every lost line break.
Changed or unrecognized notes can be skipped. Links, workbook tables and attachment files are preserved.

Before writing, Yoofloe saves and verifies a plain text copy under your vault configuration folder in
`plugins/yoofloe/email-format-backups/`. These backups can sync or be backed up with plugin files.
Use **Restore email formatting** from the command palette on the same device, before editing or moving
the formatted note. Removing the plugin folder or its backups can remove this recovery option.

**Skip signature logos** is off by default. When saving attachments you can opt in to omit small
inline graphics with strong evidence of signature branding. Ambiguous images and regular attachments
stay. This only affects new imports. Excluding a graphic keeps the original unless you separately approve cleanup for excluded logos.

### Review duplicates

When importing into the same folder, Yoofloe can recognize an email saved under a different name.
An automatic skip requires the source SHA-256 recorded on a new-format note, a matching Markdown export
and verified files for that export. A matching subject alone is insufficient. A name conflict, matching
Message-ID, matching message text and details, or an edited export can require a decision instead.
Skipped and uncertain originals stay in place even with automatic deletion enabled.

Choose **Review** in the notice or run **Yoofloe: Review email duplicates**. **Open note** lets you
inspect a match. **Keep** skips the import for now. **Import separately** creates a new note without
overwriting an existing one. Both choices preserve the email. Pending decisions are local to the session.
The watcher can ask again on restart if the original remains in the folder.

For older mail, right-click the folder containing the notes and choose **Review email duplicates**.
You can also choose **Scan folder** from the command. The scan covers one folder, excluding subfolders.
Only identical original files count as exact matches. Compare suggested notes manually. The scan never
deletes emails or merges notes. Unindexed, unsupported or very large items may be skipped.

New imports can link to one shared file under **Email files** after checking the extension, size,
SHA-256 and actual bytes. Searches are bounded. Keep the referenced folder even if you remove a note.
For existing copies choose **Review attachments** after the scan. Check each note, the retained file
and the copy to remove. Wait for sync and check external links before approving on one device.
**Update links and trash copies** rechecks the files and links, updates the listed notes and moves
redundant files to vault trash. It never uses permanent deletion. Only indexed links are visible to the
check. Changed files, shared copies and workbooks awaiting a table retry may be skipped.

### Excel tables at the end of the email

Open an email note and run **Check email files**. A workbook on disk can be hidden from the file explorer.
Check **Files and links → Show all file types** for visibility. For the original workbook to travel via
Obsidian Sync, check the **Email files** folder and **Sync → Selective sync → Sync all other types**
on both devices. The latter can include unrelated files and raw email. Review your sharing preferences
first. Yoofloe does not change these settings or transfer workbooks itself.

On the device that receives the original message, choose **Yoofloe: Automatic email notes → Import options**.
Turn on **Excel tables in note** and save. This is a separate choice from saving attachments. Existing folders
keep it off until you opt in. New folder confirmations and manual imports start with this option selected.
The Markdown itself contains the cell values, so other devices can read them even if the workbook does not sync.

For an existing email note, right-click the Markdown file and choose **Add or retry Excel tables**.
You can also run **Yoofloe: Retry Excel conversion**. Review the paths and approve the local conversion.
If the workbook is missing, a matching original email beside the note can be offered for verification.
Yoofloe checks the recorded source digest and attachment identity before using its contents.
This only recovers tables from verified links. It does not recreate files. Without a local source,
retry on the device with the attachments. Text-only exports may require a new manual conversion.

If your note contains an earlier **Partial preview**, use the same command on the device with the workbooks.
Yoofloe rebuilds a recognized generated section after approval. It first verifies a plain text backup in
`plugins/yoofloe/email-table-backups/` under your vault configuration folder. User text after the generated
footer stays in place. If any workbook fails, the old section remains. Edited sections the plugin cannot
identify may require a new manual conversion.

- XLSX, XLSB, XLS and XLSM are processed locally. The converter reads saved visible cell values. It skips marked
  hidden sheets, rows and columns. It does not run formulas or macros. A cached calculation can be out of
  date. Formulas without cached results, charts, filters and original layout are outside this export.
- Open **Excel tables** in the mail note. Each narrow group includes the original row numbers and column letters.
  Expand the next group for further rows. The previous cutoffs at 128 rows, 80 columns, 16 sheets and 160
  characters per cell no longer truncate the export. New imports process the workbooks in sequence.
- Up to 512 KiB of tables can fit in the email note. Larger exports link to complete Markdown pages under
  **Excel tables** beside the note. Include this folder in sync. Existing pages are reused only when identical.
  Avoid moving or deleting shared pages. If interrupted, a verified page may exist before its note link is saved.
- Safety limits include a 25 MiB email, 16 MiB of rendered table data per pass, 160 linked pages,
  4 MiB XLS and 8 MiB XLSB. The streaming XLSX and XLSM reader accepts compatible workbooks up to
  20 MiB with at most 32 sheets, 96 MiB of declared expansion and 48 MiB per part. It uses bounded
  row windows. Unsupported formats, protected files, resource limits or timeouts can prevent conversion.
  An unsuccessful workbook gets a reason rather than a table missing its final rows. You can retry
  missing tables in groups of up to four files. A failed workbook blocks automatic cleanup.

### Attachments and original emails

On the source device open **Automatic email notes → Import options**. An existing text-only folder stays
text-only on update. For a new folder or a single manual import, review the **Save attachments and inline images**
switch before confirming. To add files to a previously converted email, run **Convert email to Markdown**
on its original. When the main note already exists, this creates a separate **(email copy)** note.

- Files are stored beside the notes under **Email files** in a subfolder named after the decoded email subject.
  An empty subject falls back to the email filename. Unsupported path and link characters are replaced,
  long names are shortened, and duplicate titles get a number such as **Meeting (2)**.
  When Yoofloe detects older hash folders, choose **Review folders** in the notice or run
  **Yoofloe: Organize email folders** from the command palette. You can also right-click **Email files**
  to review just that folder. Wait for sync to finish and run the review on one device.
  Check the paths and skipped items, then choose **Rename all and update links** once.
  Shared, incomplete or changed folders are skipped. Stop after the current folder and review again to continue.
  For one message, right-click its Markdown note and choose **Rename email attachment folder**.
  Embedded images use local
  references. Image and PDF attachments can be previewed in the note. Other supported files open via links
  and may need a compatible app. Only open attachments you trust. External images are never requested.
- Include the folder and corresponding file types in sync on both devices. In Obsidian Sync check
  [Selective sync](https://help.obsidian.md/sync/settings). Office documents may require **Sync all other types**,
  which can also sync original emails and unrelated files. Review your sync settings before enabling it.
- Supported exports include PNG, JPEG, GIF, WebP, PDF, UTF-8 TXT, CSV, JSON, DOC, DOCX, XLS, XLSX, XLSB, XLSM,
  PPT and PPTX. Up to 80 files, 20 MiB per file and 24 MiB combined. Unsupported or incomplete attachments
  stay in the original. File format checks cannot certify that an attachment is safe to open.
- Under **Import options → After automatic import**, choose **Keep original** (default), **Move to vault trash**
  or **Review after sync**. Automatic trash requires attachment saving and checks the new note, table pages,
  original message and saved attachment bytes. With **Skip signature logos**, an additional
  **Allow trash after excluding logos** switch is required to trash emails with omitted graphics.
  Failed, ambiguous, duplicate and manual imports keep their originals.
- **Upgrade from 0.9.46**. The former permanent option now keeps originals for review. It never silently
  deletes or moves them. Automatic trash verifies local files only. A removal may sync to other devices.

### Clean up existing originals

1. Back up your email separately. Markdown is a reading copy and may omit headers, original formatting,
   tracking content and link destinations. Finish syncing before you start.
2. On the original device, right-click the mail folder and choose **Clean up original emails**.
   The scan checks only direct children. Review the reasons under **Kept**. A matching title is insufficient.
   A source fingerprint and matching sibling note, body and files are required. Older partial tables can
   qualify if the original workbooks match. Failed or pending conversions stay in place.
3. Nothing starts selected. Check individual originals or select all eligible items, then choose **Review**.
   Approve **Move to vault trash** to use the local trash. A change to a file or loss of verification
   blocks that removal. Stop prevents further items, but cannot undo completed actions.
4. For permanent removal, first run **Create email sync code** on another device with the same folder and
   the complete synced copies. Choose **Create code** and let its check file sync. On the original device,
   select **Permanent**, enter the 12-character code, confirm that you have a backup and approve removal.
   A code from this installation, an expired code or a different copy cannot authorize deletion.
   The code lasts 24 hours. It compares content fingerprints from a point in time. It cannot prove a
   physical device identity, ongoing sync or independent backup. See **PRIVACY.md** for storage details.

## Data, rights and privacy

**This is online AI. Permitted note text, prompts, selected app excerpts and relevant tool results go directly to OpenAI,
using your key.** Yoofloe does not relay them through a server or collect plugin telemetry.
API billing is separate from ChatGPT subscriptions. Local key storage does not make the model local.

Requests use `store: false`; that is **not a zero-retention guarantee**. Read [Privacy and data flow](../PRIVACY.md),
[OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) and
[OpenAI pricing](https://developers.openai.com/api/docs/pricing) before sending sensitive material.
Use only material you may disclose and edit. AI output can be inaccurate; review facts, citations, rights and changes before relying on or publishing it.
This product does not claim that using BYOK or these controls automatically makes a workflow legally compliant.

## Build and verify

`npm ci`, `npm run check`, `npm run lint`, `npm test`, `npm run build`.
Local lint now checks both manifests and the published package metadata with zero warnings allowed. The build validates CSS and rejects `!important`. Settings use the searchable 1.13+ definitions and keep the same rows as a 1.11.5–1.12 fallback.

The default root build uses `calendar-companion/src/main.ts` and publishes only **main.js, manifest.json, styles.css**.
No additional runtime dependencies, embedding service, planner model or Yoofloe backend is required.
Tests with synthetic providers do not prove live API/device behavior; release notes distinguish those results.

Issues: [GitHub issue tracker](https://github.com/yoofloe/yoofloe-obsidian/issues).
Do not post keys, personal note content or private Calendar records in public issues.
