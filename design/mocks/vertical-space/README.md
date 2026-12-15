# Vertical space in the work pane

Open `index.html`.
It shows the three directions next to today's layout at the small and the large size, and the measured tables appear at the end of the page.
Click a frame to see it at full size, or open a hash such as `#B-trace-small` (`T`, `A`, `B`, `C` × `trace`, `coding`, `lesson` × `small`, `roomy`).
Add `?bare` to hide the toolbar.
Rebuild with `FONTS_ROOT=<a checkout with node_modules> node design/mocks/vertical-space/src/build.mjs`.

## How it is measured

Each frame uses the app's own `tokens.css` and `app.css` without changes, plus the fonts the app bundles.
The markup inside each frame is copied by hand from `Drill.tsx`, `Game.tsx`, `RankedRail.tsx` and `Subconcept.tsx`.
The content is the real `advice(temp, raining)` item (trace) and the real `ticket_price` item (coding).
Each direction is today's CSS with a few overrides scoped to it.
The page computes every number in the browser from the rendered frames.
The app was not launched: this checkout has no `node_modules`.
The left navigation and the right sidebar strip are placeholders drawn at their real widths.

Sizes:

- Small: 1100 x 652. This is the smallest size the app allows: `minWidth: 1100, minHeight: 680` in `src/main/index.ts`, less the 28 px macOS title bar.
- Roomy: 1440 x 872, a 1440 x 900 window.

The brief's 1000 x 585 is smaller than the app allows.
The owner's screenshot is 2000 x 1169 px.
Matching known sizes in it (program lines 20.8 CSS px, rail 272 px) gives about 1.6 image px per CSS px.
So it shows a crop of about 1250 x 730 CSS px.

## Finding: the game's stem never gets its two thirds

In a game, `PartBody` gives the staged item `className="drill ws staged"`.
`.ws { display: grid }` comes later in `app.css` than `.drill { display: flex }`, and both selectors have the same specificity, so the game's drill is a grid.
In a grid the flex rules are ignored (the stem's `flex: 0 1 auto`, the questions' `flex: 1 1 0`).
The two auto rows then share the free height equally.
At the small size the browser computes rows of 191 px and 341 px: the program gets 3 of its 15 lines, and the questions get more height than they need.
This matches the screenshot, which cuts the program at line 7.
The lesson drill does not have `.ws`, so the fix in 7cc80cf works there but not in games.
Making that drill a flex column (`.drill.ws.staged { display: flex }`, or leaving `ws` off staged items) gives the program 11 of 15 lines at the small size and all 15 at the roomy size.
The e2e layout test checks the lesson but not the game, which is why it did not catch this.

## Where the height goes today

These are the game's trace part (placement, Trace 2) and the lesson drill, as the app renders them today.
All values are in px.

| Game, trace part | 1100 x 652 | 1440 x 872 |
|---|---:|---:|
| Window content | 652 | 872 |
| Header row (part, note, Lock in) | 60 | 60 |
| Work padding above / below | 24 / 24 | 24 / 24 |
| Prompt, 2 paragraphs | 86 | 86 |
| Gap prompt to program | 12 | 12 |
| Program shown / needed | 93 / 334 | 203 / 334 |
| Program lines in view | 3 of 15 | 9 of 15 |
| Gap and rule above questions | 12 | 12 |
| Questions area | 341 | 451 |
| Q1 output: label + box + padding/rule | 21 + 73 + 32 | same |
| Q2, Q4, Q5 value | 21 + 40 + 33 | same |
| Q3 text | 21 + 77 + 33 | same |
| Q6 text (two-line question) | 42 + 77 + 33 | same |
| All six questions need | 691 | 691 |
| Questions whole in view | 2 of 6 | 4 of 6 |

| Lesson drill (with the Read first box open) | 1100 x 652 | 1440 x 872 |
|---|---:|---:|
| Page above the item: padding 24, title row 40, gap 22, folded outline row 44 (small only), meta row 44, item title, Read first box, gaps 16 | 334 | 290 |
| Program lines in view | 0 of 15 | 9 of 15 |
| Questions area | 150 | 191 |
| Questions whole in view | 1 of 6 | 1 of 6 |
| Submit row | 47 | 47 |
| Padding below | 20 | 20 |

At the small size the lesson shows only part of the prompt, none of the program, and one question.
Most of its height goes to the page around the item, not to the pane.

The boxes take the most room inside the questions area.
`output` and `text` answers get a three-row text area (73 and 77 px).
The other kinds get a 40 px input.
The label and the padding are small by comparison.

## What the data already knows

Each trace checkpoint already reaches the page with an input kind, `checkpoint.input` (`src/drill-host/items.ts`, from the check's kind).
The kinds are `output`, `value`, `count`, `exception`, `exception-line` and `text`.
That is enough to size boxes and to choose which answers go on the question's row.
No new field is needed.
I ruled out sizing a box from the recorded answer (for example, the number of lines in the expected output), because the box would give away the answer's shape.

## The changes, each on its own

These are measured on top of today's layout.
"Lines" is program lines in view out of 15, and "questions" is questions whole in view out of 6.

| Game trace part | small: lines, questions | roomy | px to program / questions, small |
|---|---:|---:|---:|
| Today | 3, 2 | 9, 4 | |
| Fix the grid (above) | 11, 1 | 15, 2 | +156 / -156 |
| Header 60 to 44 | 4, 2 | 9, 4 | +8 / +8 |
| Header into the rail | 5, 3 | 10, 4 | +34 / +34 |
| Padding 24 to 16 | 4, 2 | 9, 4 | +8 / +8 |
| Boxes start one row high | 3, 3 | 9, 5 | 0 / 0 |
| Short answers on the question's row | 3, 3 | 9, 4 | 0 / 0 |
| Question padding 12 to 8 | 3, 3 | 9, 4 | 0 / 0 |
| Program and prose lines at 1.5 | 5, 2 | 10, 4 | +17 / +2 |
| Program beside questions | 15, 3 | 15, 5 | +241 / +109 |
| One question at a time | 14, 1 | 15, 1 | +223 / -223 |

Until the grid is fixed, every px gained in the game is split evenly between the program and the questions.
The box changes do not make the questions area taller.
They fit more questions into the same height.

| Lesson drill | small | roomy | px, small |
|---|---:|---:|---:|
| Today | 0, 1 | 9, 1 | |
| Title row merged, Read first as one line | 6, 1 | 13, 2 | +155 / +17 |
| Program beside questions | 9, 1 | 15, 3 | +204 / -5 |
| Boxes start one row high | 0, 1 | 9, 2 | 0 / 0 |

## The three directions

All three share these changes:

- Boxes start one row high (32 px) and grow as the player types.
- The header row is 44 px, and the work padding and question padding are 16 and 8 px.
- In the lesson, the title moves into the meta row, Read first becomes one line of links with its count and no box, and the page gaps tighten.

Then:

### A. Tighter stack

The layout stays as it is: the stem pinned above the questions.
The grid is fixed.
Answers of kind `value`, `count` and `exception` sit on the question's row.
Program and prose lines are set at 1.5 line height.

- Game, small: program 14 of 15 lines (+196 px), questions 2 of 6 whole in 196 px (the third misses by 5 px).
- Game, roomy: program 15 of 15 lines, 5 of 6 questions.
- Lesson, small: program 8 of 15 lines (+178), 2 questions.
- Lesson, roomy: 15 lines, 3 questions.
- Cost: there is still one column, so the program and the questions compete for one height.

### B. Program beside questions

The prompt runs across the top of the pane.
The program takes the width it needs, up to 56 percent, and the questions take the rest.
The two columns scroll on their own, and each gets the full height.
Answers sit under their questions (the column is too narrow to put them on the same row).
In the coding part, the editor fills its column, and Run with its output stays below it in view.

- Game, small: program 15 of 15 (+241 px), questions 5 of 6 in 482 px (+141).
- Game, roomy: 15 of 15, 6 of 6 (+251).
- Lesson, small: 15 of 15 (+334), 3 of 6 (+188).
- Lesson, roomy: 15 of 15, 5 of 6 (+368).
- Coding, small: 20 editor rows in view, against 15 needed now.
- Cost: it needs width. The questions column is about 340 px at the small size, so long questions wrap to two or three lines. A program with long lines wraps inside a narrower column. At 1440 the lesson keeps its section outline, which leaves about 640 px for both columns.

### C. One question at a time

The header row is removed: the rail already names and highlights the part.
The program takes the pane.
Below it, one question shows at a time, with a row of numbers to move between them (a dot marks an answered question).
Lock in and its note sit at the end of that row, and in a coding part they sit next to Run.

- Game, small and roomy: program 15 of 15 (+241 / +131), 1 question in an 81 px strip.
- Lesson, small: 13 of 15 (+300). Lesson, roomy: 15 of 15.
- Cost: the player cannot see the questions together, and earlier answers are hidden. Each question costs one more click (or Tab). Lock in moves from the top right to the bottom right, but stays on screen. At the roomy size the space above the strip sits empty while the other questions stay hidden.

## Recommendation

1. Fix the game's grid now, whatever direction is chosen. It is one CSS rule and the largest single gain: +156 px of program at the small size.
2. Build B, with the shared changes. It is the only direction that shows the whole program and most of the questions at both sizes, in games and in lessons. It also matches the coding part, which already places the statement on the left and the editor on the right, so every game part would have the same shape. It answers the owner's actual complaint: no scrolling for the program, and little scrolling for the questions.
3. Keep A as B's fallback when the item pane is too narrow for two columns (a container query on the pane). The breakpoint is an open question.
4. Boxes that start one row high (the owner's first idea) are part of every direction. Putting the answer on the question's row (the second idea) only matters in the stack. In B the column is too narrow for it, and B does not need it.

## Open questions for the owner

1. Should the main layout be B (two columns) or A (the stack)?
2. Where should B switch back to the stack? A guess is an item pane under about 700 px, or a program whose longest line would take more than 56 percent.
3. Header row: should it stay at 60, shrink to 44, or move into the rail as in C? Moving it gives +68 px, but Lock in moves to the bottom right of the pane.
4. Is it acceptable to drop Read first's box and fold toggle for one line of links with "0 of 2 read"? When there are many links it would wrap to two lines.
5. Is it acceptable for boxes to start one row high? An output answer grows as it is typed (19.5 px per line), which pushes later questions down while typing.
6. Should "Trace the program by hand and answer each question." stay? It appears on every trace item and costs about 30 px of stem.
7. Content: in `advice`, Q2 ("why is the first condition False?") and Q4 ("which line returns, and how many conditions were tested?") are marked against a tuple such as `(True, False, True)`, and the box says "As Python prints it". The question text does not say a tuple is expected.

## Ruled out

- Smaller type. 13 px code and 15 px prose are already reading sizes.
- Shrinking the rail or the clock. The rail sits beside the pane, so it gives back no height.
- Hiding the header while scrolling. That hides the part and Lock in while the player answers.
- Showing the program in a popover or behind a toggle. That brings back switching between the program and the questions.
- A splitter the player drags. It only moves height between the program and the questions, adds a control and a saved setting, and B makes it unnecessary.
- Sizing boxes from the recorded answer. It gives away the answer's shape.
- Hiding the macOS title bar (`titleBarStyle: "hiddenInset"`) for +28 px. It is possible, but the window buttons would sit over the rail's head. It is a separate decision and is not mocked.

## Not verified

- No numbers come from the running Electron app. They come from the app's CSS rendered in Chromium (agent-browser), around markup copied by hand. The grid finding follows from the CSS cascade and should be confirmed in the app's devtools (`getComputedStyle(document.querySelector('[data-testid="game-part"]')).display`).
- The fonts come from another checkout's `node_modules/@fontsource-variable`, assumed to be the same versions the app bundles.
- The mocks show empty boxes. Growing as the player types is described, not built.
- At 1100 px, the lesson's page header overflows in the replica: the crumb shrinks to nothing and "95 / 310 RR" is cut off at the right. Check this in the app.
- B with long or multi-file programs (gold and above) was not mocked.
