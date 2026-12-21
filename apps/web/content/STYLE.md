# Writing the in-app documentation

The documentation lives in `apps/web/content/docs/<slug>.md` (one file per page; the table of contents is `content/docs/manifest.ts`) and is shown under **Documentation** in the sidebar. `content/docs/welcome.md` is the model page: read it first.

## Who reads it

Someone who looks after a server but has not used this panel before and may not know Docker well. They want to *do* a thing, and to know what will happen, what it needs, what can go wrong, and how to undo it. Write plainly, in the second person ("you"), present tense, short sentences. No marketing language, no "simply" or "just", no jokes.

## Where the facts come from (this is the most important rule)

Every statement must be true of **this** code. Before writing about a feature, read:

- the web pages for it: `apps/web/app/(app)/<area>/**/page.tsx` and `apps/web/lib/<area>.ts` (the exact button labels, fields, placeholders, default values, validation and messages the person sees);
- the API behind it: `apps/api/src/<area>/*.controller.ts` (routes and `@RequirePermission(...)`), `*.service.ts` (validation, limits, defaults, errors);
- the host agent if it matters: `agent/internal/**`;
- the repo's existing operator docs in `/docs/*.md` (use them as source material, not as truth: verify against the code);
- `packages/shared/src/permissions.ts` for permissions and the default roles.

Never invent a button, field, default, limit or behaviour. If something is not built, say so ("The panel does not do X"). If you are unsure, read the code again or leave it out. Describe what is, not what the spec once planned: `specs/` is history.

## Naming things in the interface

Write the name of any button, link, menu entry, tab, field label or page title **exactly as it appears on screen** inside double square brackets: `[[Create webhook]]`. It is shown as a key-cap. A test (`npm test`, file `lib/docs-content.test.ts`) fails if a `[[Name]]` is not text that exists in the web app's source, so copy the string from the source. Rules:

- Use `[[...]]` only for things the person clicks, types into or reads on a screen. Use backticks for values, file names, commands and API paths: `docker ps`, `/api/health`, `PANEL_HTTP_PORT`.
- If a label is built from data (for example it contains a count), describe it in words instead of using `[[ ]]`.
- Say where to find it: "Open [[Applications]] in the sidebar", "In the application, open the [[Deployments]] tab".
- Every sidebar entry must be mentioned as `[[Entry]]` somewhere in the documentation (a test checks this): the Applications page covers `[[Applications]]`, and so on.

## What every page contains

1. An opening paragraph or two: what this is for and when you need it (no heading above it).
2. `## Before you start`: the permission each task needs (permission names in backticks, plus which default roles have it), anything that must exist first (a domain, a mail server, a backup target), anything unusual.
3. One `##` section per task, named for what the person wants to do ("Create an application", "Roll back to an earlier deployment"). Inside, **numbered steps**, each naming the exact thing to click or type and what to expect, then the result. Put commands and example values in fenced code blocks.
4. `##` sections for **options and fields** (tables: field, what it does, default, allowed values, limits), taken from the code.
5. `## What happens behind the scenes`: a few sentences on what the panel actually does (containers it starts, files it writes, what is stored encrypted, what is sent where) so people can reason about it.
6. `## Limits and good to know`: real limits from the code (maximums, sizes, timeouts, rate limits), what is audited, what is deliberately not possible.
7. `## Troubleshooting`: symptom → cause → fix, using the actual error messages the code produces.
8. `## Related pages`: links to other documentation pages.

Not every page needs every section, but every page needs real depth: typically **1,800 to 4,500 words**. Do not pad; do not repeat the UI back as a list of labels without saying what they do and when to use them. Include the "why" where a choice has consequences (what each option means, which is safe, which is hard to undo).

## Format

- Headings start at `##` (the page title comes from the table of contents). Do not skip levels (`##` then `###` then `####`). Headings in a page must be unique. Link to a heading with the anchor made from its text: lowercase, runs of other characters become `-` (`## Roll back to an earlier deployment` is `#roll-back-to-an-earlier-deployment`).
- Allowed: paragraphs, **bold**, *italic*, `code`, `[[UI names]]`, links, bullet and numbered lists (nested ones indent by 3 spaces; a code block or paragraph inside a list item indents by 3 spaces too), fenced code with a language (`bash`, `json`, `yaml`, `text`), tables, `---`.
- Callouts: a quote that starts with a bold label: `> **Note** ...`, `> **Tip** ...`, `> **Warning** ...` (data loss, security, cannot be undone), `> **Important** ...`. Use sparingly.
- Links to other pages: `[Backups](/docs/backups#restore-a-backup)`. Only to pages in `content/docs/manifest.ts`, with anchors that exist (tested). Links to screens: `[Applications](/apps)` only for routes that exist (tested). No external links except to the products' own official pages when needed (for example a Telegram or Discord help page); prefer none.
- **No** raw HTML, no images or screenshots, no emoji, no "TODO". A page that is a placeholder fails the tests.

## Checking your work

From `apps/web`:

```bash
DOC_SLUGS=your-slug,another-slug npx vitest run lib/docs-content.test.ts
npx vitest run lib/markdown.test.ts
```

Fix every failure. Read your page once more against the code for anything you stated as fact. Do not edit files other than your own `content/docs/<slug>.md` pages.
