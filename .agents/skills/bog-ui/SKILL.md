---
name: bog-ui
description: Bogwrangler's interface and how to change it so it still looks like one app. Covers the design rules the user has set, how pages are rendered from strings, delegated events, keeping focus and unsaved fields, the shared markup helpers, hiding amounts, phone and desktop layouts, and adding a dashboard card. Use for any visible change (a page, dialog, form, button, chart, dashboard card, style, colour, wording or touch gesture) and for UI bugs such as lost focus, a jumping scroll position or a control that does nothing.
---

# Interface

## Design rules

The user has rejected designs that broke these, so they come before your own ideas.

| Rule | Instead of | Example to follow |
|---|---|---|
| Use the pattern of an existing page. Look at Dashboard, Transactions and Organize in `bog-preview` before you design | a new kind of box, panel or card for one feature | Sources uses Organize's list and detail |
| Let the layout explain itself | captions, subtitles, or sentences on what a control does | a tag that appears only when something needs doing |
| Keep fields that are used often in view, two to a row | a "More" fold, or an odd control that saves a few pixels | Category beside Repeats in the payment editor |
| Use the usual controls: labelled selects and inputs | custom pickers; the month picker (`src/ui/period.ts`) is the one the user asked for | `field-grid` in `src/ui/organize.ts` |
| Fill the width with content | a lone button in an empty box | Settings: one panel with a row for each subject, its state on the left and its buttons on the right |
| Say what is true now, in the user's words | a server's variable name, or steps that are already done | "Needs an HTTPS address" in Settings |
| Make it work with a thumb and with a mouse | a hover that is the only way to something | a click opens what the hover card sums up |

## How a page is drawn

`src/main.ts` holds the state. After every change, `render` calls
`renderApp(state, logo)` in `src/ui/view.ts`, which returns the whole page as a
string, and replaces the page with it.

Since every element is new after a render, `render` finds things again by attribute:

| Give this | To | Otherwise |
|---|---|---|
| `id` or `data-focus="<unique name>"` | every control that can have focus | focus jumps to the page's heading after a save |
| `data-focus` | every field inside a `form` | what the user typed is lost when the page renders again |
| `data-scroll="<unique name>"` | every element that scrolls inside | its list jumps to the top |
| `data-focus` | every `<details>` | it closes |
| `aria-labelledby` and an `h2` | every `<dialog>` | its scroll position is lost, and it has no name for a screen reader |

## Events

There is one listener per kind of event, on the root, in `src/main.ts`. Never add a
listener to an element that a view made: it is gone after the next render.

| To react to | Write | Handled in |
|---|---|---|
| a button with one fixed action | `<button id="undo-import">` | an entry in `actions` |
| a button on one of many items | `data-organize-item="<id>"` and the like | the `click` listener |
| a form | `<form data-trip-editor="<id>">` | the `submit` listener |
| a select or checkbox | `id` or `data-widget-choice` | the `change` listener |
| typing in a search field | `id` | the `input` listener. Never `render()` there: a phone drops letters typed while its field is replaced. Filter with `filterList`, or mark the results `data-results="<name>"` and call `renderResults` |

- Change the ledger with `save(change, "Trip saved.", form)`. It blocks the page
  while saving, shows the notice, and on an error keeps the form as it was.
- Run anything else that takes time in `act(async () => { ... })`.
- Change the page only: set `state`, then call `render()`.
- `resetReporting()` instead of `render()` when a filter changes, so that the
  list goes back to its first page.

## Markup

Use the helpers of `src/ui/html.ts`:

| Need | Helper |
|---|---|
| any text from the ledger, a statement or an error | `escape(text)`, always |
| an amount | `moneyLabel(minor, currency, base)`, or `amountLabel(transaction.amount)` |
| an amount in a tooltip or `aria-label` | `plain(minor, currency, base)` |
| a select | `<select>` with `option(value, label, selected)`; add `data-searchable` for a long list |
| one of a few choices | `segmented(label, attribute, options, current)` |
| a hover card | `tip({ title, rows, total, note })`. It adds what the chart can't show; it doesn't repeat it |
| a list of rows that open their payments | `ranking(label, selected, rows)`, with `meter(fraction)` |
| a panel's heading with its buttons | `sectionHeading(title, actions)` |
| nothing to show | `empty("No payments yet.")` |

**The hidden amounts trap.** **Hide amounts** in the menu is for when the user shows
the app to someone. An amount written with `format` or `toFixed` stays readable.
The helpers show a share of `base` instead, or a blur without `base`. Check
tooltips, `aria-label`s and chart axes too (`scaleLabels`). Print a statement's own
text with `statementText`, since it often repeats the amount.

Styles are in `src/style.css`. Colours are variables on `:root` with a second value
under `[data-theme="dark"]`: use `var(--accent)`, `var(--expense)`,
`var(--surface-soft)` and so on. A new colour needs both values. Put `:hover` rules in
`@media (hover: hover)`, or they stay after a tap.

## Pages and widths

| Page | `state.view` | File |
|---|---|---|
| Dashboard | `flow` | `src/ui/view.ts`; charts in `src/ui/dashboard.ts`, `src/ui/insights.ts`, `src/ui/sankey.ts`, `src/ui/places.ts` |
| Transactions | `activity` | `src/ui/view.ts`; editor in `src/ui/annotations.ts`, link picker in `src/ui/links.ts` |
| Organize | `organize` | `src/ui/organize.ts`, `src/ui/people.ts` |
| Sources | `statements` | `src/ui/sources.ts` |
| Settings, in the menu | `settings` | `src/ui/settings.ts` |

| Width | Layout |
|---|---|
| up to 899 px | phone: `state.compactChart` is true, cards are full width, a detail opens as a dialog, the navigation is a fixed bar at the bottom (`--nav-height`) that must fit 320 px. The dashboard uses the phone profile |
| from 900 px | desktop: two dashboard columns, a list beside its detail |
| a dashboard of 1100 px or more | three dashboard columns (`src/ui/widget-layout.ts`) |

Height is what a page is short of, so the content starts right under the bar:

- The navigation names the page. Its `h1` is only for screen readers, except on Settings, which has no tab.
- The period, source and currency (`periodControls`) are in the bar. Below 1280 px they get a row there, except on a phone on its side.
- What is set once and then left goes in the main menu (`#menu` in `src/ui/view.ts`). What changes a card's numbers goes on that card. A new button in the bar must fit 320 px.
- All menus share one block in `src/style.css` (`.actions, .select-menu`): never style one alone. A menu is as wide as its field, or as its longest option. After a change, open every menu beside its field in both themes, with each switch on and off.
- A filter that says what it filters ("All payees") has an `aria-label` and no visible label.

The page reaches under a phone's status bar, notch and home line (`viewport-fit=cover`). Whatever
sits at an edge of the screen adds `env(safe-area-inset-*)`. A desktop browser shows none of this:
check it in the iOS Simulator, in Safari and as an app on the Home Screen, upright and sideways.

The phone width is in the CSS (`max-width: 899px`) and in `src/main.ts`
(`compactChart`). If only one changes, the phone gets half of each layout.

## Dashboard cards

The ledger keeps, for desktop and phone separately, the list of cards with their
order, width (`column`, `wide`, `row`) and height, and each card's variant.
`packWidgets` (`src/core/dashboard.ts`) places them by their measured height, so a card
that grows with the period moves the ones after it. That is why a wide `sankey` has a
steady height: compare a month, a year and all time after changing a card's height.
**A saved layout is the user's work.** Never reset, reorder or extend it in code.

To add a card, follow `recurring`:

| Step | Where |
|---|---|
| 1. Compute the data, with a test | `recurringPayments` in `src/core/insights.ts` (`bog-reports`) |
| 2. Name the card | `widgetTitles` in `src/core/dashboard.ts` |
| 3. Draw it | `recurringList` in `src/ui/insights.ts` |
| 4. Connect the two | `widgets` in `renderApp`'s dashboard, `src/ui/view.ts`. Wrap slow data in `cached(name, arguments, make)` |
| 5. Let a click open its payments | an entry in `choices` there: rows with `id` and `transactionIds` |
| 6. If it has variants | `optionDefaults` and `optionValues` in `src/core/dashboard.ts`; its control in `chartControls` |
| 7. If it is a list that may be long | `hasWidgetHeight` in `src/core/dashboard.ts` |

- Handle no data (`empty(...)`) and missing exchange rates
  (`empty("Exchange rates needed.")`). The test "every dashboard widget renders
  before the ledger loads and with synthetic history" runs yours by itself.
- The card then appears under **+ Add widget**. Ask before you put it into
  `defaults`, which is only for ledgers without a saved layout.
- If agents should have the numbers, add a report (`bog-mcp`).

The layout editor is `src/ui/dashboard-edit.ts` and `src/ui/widget-gestures.ts`.
A mouse drags at once; a finger has to hold for 225 ms, so that a swipe still
scrolls. The target is worked out from the packed layout, not from the
cards on screen, which are moving.

## Check the result

1. `tests/view.test.ts` and `tests/dashboard.test.ts` render pages to strings. Test what the user reads, like
   `assert.match(html, /<dt>Income<\/dt>/)`, not class names.
2. The preview at both widths, in both themes, and with amounts hidden
   (`bog-preview`, "What to check").
3. With the keyboard: open your control, save, and see that focus is where it was.
4. For the layout editor: drag and resize with cards of unequal height, and
   while scrolled down.
