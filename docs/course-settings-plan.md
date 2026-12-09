# Course settings: plan and decisions

Goal: let a student shape a course after creating it, so they spend their time
on what their exam needs, without ever losing material or scores by accident.

## Decisions (Dec 2026)

- **One settings panel per course**, opened from the gear beside the course
  title (sidebar on desktop, top bar on phones). Sections: Title,
  Instructions, Sources, Rebuild.
- **Instructions** (`courses.user_context`) are the student's notes about the
  course: exam format, what the lecturer stresses, their level. They apply to
  the next test at once (question generation and the personal analysis read
  them). Rebuilding applies them to the modules too: section titles, key
  points and which terms are bolded. They never remove text.
- **No editing of the course's content for now.** Hiding modules on the
  student's instruction was discussed (preview, then hide, restorable) and
  postponed.
- **Rebuild** re-splits the course from its saved source text with the current
  instructions and a chosen module length (shorter, standard, longer).
  - Safe: the new modules are worked out first, then swapped in one database
    transaction (`replace_course_modules`). A failure leaves the course as it
    was.
  - **Starts the course fresh: its test scores are deleted** (module tests
    and final exams, with their questions and answers). The panel says so in
    red, with the number of results, and the confirm button reads "Delete
    scores and rebuild". The API refuses to delete results unless the request
    confirms it (`discard_scores`). Every way to rebuild ("Split into
    modules" in the library and on the course page) goes through this panel.
  - Why not keep scores: moving each score to "its" new module was built and
    tested first. It worked for modules made from the student's text, but
    courses from the old AI splitter hold summaries that can't be matched
    reliably, and a score shown on the wrong module misleads. Starting fresh,
    with a clear warning, is simpler and honest (decided 7 Dec 2026).
  - After a rebuild the student starts at the first module.
  - Limited to 3 per course and 10 per student per 24 hours (failed rebuilds
    don't count). Logged as `course_rebuild` in the AI usage log.
  - Splitting is done in code, so a rebuild takes one AI call (titles) and
    seconds; formatting the new modules follows in the background as for a new
    course, and unchanged modules keep their old formatting until then.

## Steps

| # | What | Status |
|---|---|---|
| 1 | Settings panel: title, instructions, rebuild (safe, keeps scores). Migration `20261209090000_course_settings.sql` | built (branch `feat/course-settings`) |
| 2 | **Sources bank**: a course can have several sources (`course_sources` table; existing courses move in with one source). Adding material: "add as new modules" (default, scores untouched) or include it in a full rebuild. Store extracted text, not the original files. **Built (Dec 2026):** removing a source deletes its modules and their module test results (warned, with the count; final exams kept), no rebuild needed; a rebuild splits each source on its own, in order; up to 10 sources and 2M characters per course. Migration `20261210090000_course_sources.sql`. | built |
| 3 | **Past question papers**: read papers with the OCR pipeline, split into questions, map each to modules. They only **rank** modules ("asked 6 times across 2 papers"; "not in the papers you added: still examinable"), never hide them. Priority = how often examined × how weak the student is. Tests lean towards frequently examined modules (about 70%) but every module keeps a share; the final exam covers everything. Flag past questions that match nothing in the notes. With one paper, say the ranking is based on one paper. | after the OCR model choice |
| 4 | Exam date: a study plan from the priorities (high priority first, then a short summary and quiz of the rest). | later |
