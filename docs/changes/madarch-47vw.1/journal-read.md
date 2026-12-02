# Reading the agent journal on an entity page

Open **Agent journal** on an entity page. The same GraphQL request reads the page heading, the selected run's
attempts and the questions about the page. The default is the run with the latest recorded visible fact or
retraction. An assertion's first operation supplies its attribution. An operation that only confirms the
same assertion does not change the default. A run can be selected by its link or the `run` parameter. An
explicit empty or unknown selection leaves the attempts empty.

An attempt shows its plan, tool calls in capture order and the number of omitted records. Consecutive calls
of the same tool can be expanded as a group. The fact changes compare the previous visible value of the same
field, language and source at the change's effective time. The view follows the graph's merge projection.
A historical file read shows its checked path if the file remains visible. Other read cards say that the path
is unavailable and disclose no target details.

Questions are attached to the page by `question-about`. They appear on pages with no fact provenance and
when the attempt exceeded the capture budget. An answer uses the graph assertion's author. The question link
opens the question entity and its ordinary Edit action. The diagnostic `/api/journal` continues to read JSONL.

The projection tests cover startup, upgrade, independent pages, confirmation, an explicit empty run,
retractions, branch visibility, merges, unavailable file targets and the SQL statement count with one and
300 entries. The wiki tests cover address composition, grouped calls and the question section.

[Screen example](journal.html)
