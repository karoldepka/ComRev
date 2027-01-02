# A table in a Google Sheet

`- [x]` = live and covered by a test, `- [ ]` = not yet. Add a `- [ ]` line anywhere to ask for something.

A table can be kept in a Google Sheet, one way: what changes here shows there, for people, formulas and charts that live
in Google Sheets. Nothing that is done in the sheet changes the table.

The **server** writes the sheet, not the app: it also works with no page open, whoever made the change, from whatever
device. It writes as a Google *service account* (a user of its own, with an email), so nobody signs in to Google here:
whoever wants a table in a sheet shares that sheet with the account's email, as with a colleague.

*Everything below is built and tested (against a stand-in for Google); it works from the next update of the server on,
once the server has an account (see "Setting it up").*

## Using it

- [ ] *Actions → Google Sheet* in a table asks for the address of a sheet, and says with which email to share it first.
- [ ] The table gets a tab of its own in that sheet, named after it. The other tabs are never touched, so a sheet that
      is in use already can be given.
- [ ] A change shows in the sheet about 5 s after the last one (at most 15 s while changes keep coming).
- [ ] The dialog says how it stands: waiting, writing, up to date (since when, how many rows), or what is wrong and when
      it is tried again. *Sync now* does not wait.
- [ ] *Stop syncing* leaves the sheet as it is.
- [ ] Linking and unlinking is a setting of the table like any other: it works offline, is in the history, and only who
      manages the table may change it. Who may only look at the table is not told of its sheet.

## What is in the tab

- [ ] One row per node, in the order of the outline, with a *Level* column when there is anything under anything (as the
      CSV export has it). A node under two others is there twice.
- [ ] The columns that show on the device where it was linked, in the table's own order (one device's order is its own). A column made later is added by itself; the dialog names
      what is left out, and takes the columns shown now with one click.
- [ ] Numbers, yes/no and dates are real ones (they can be added up, filtered and sorted), dates in the time zone of the
      sheet. Links show as names, files by name, formatted text as its words.
- [ ] Text that starts with `=` stays text: no cell of the table can become a formula in the sheet.
- [ ] Only what differs is written. Colours, widths and number formats set by hand stay; what was typed over the table's
      values goes with the next change here.
- [ ] The sheet has what the person who linked it may read, never more; it is no longer written once they lose access.
- [ ] Calculated columns. *(Their formulas are worked out in the app only; the dialog names them as left out.)*
- [ ] Notes and comments, if that is ticked in the dialog (off at first: whoever can open the sheet reads them): as notes
      on the sheet's cells, also the notes on values. Private ones, those for some people only, and resolved comments are
      never in it. Unticked again, they go.

## When something goes wrong

- [ ] Google out of reach, or too busy: tried again without end, with longer and longer pauses (at most 15 minutes).
- [ ] The sheet is not shared, or is gone: said in the dialog in plain words, and on the pages of those who may edit the
      table; tried again once an hour, or at once with *Sync now*.
- [ ] A server that stops in the middle of writing leaves nothing broken: what is in the tab is compared with the table
      each time, and the rest is written at the next start.
- [ ] A deleted tab is made again; a renamed or moved one is still found.

## Setting it up (once, by whoever runs the server)

1. In the [Google Cloud console](https://console.cloud.google.com/) make a project, and enable the **Google Sheets API**
   in it. (Free; no billing account is needed.)
2. Under *IAM & Admin → Service accounts* make an account (it needs no roles), and under its *Keys* a new key of the kind
   **JSON**: a file is downloaded.
3. Put the whole file's content into `backend_rs/databases.secrets.toml`, between three single quotes:
   ```toml
   [extra_env]
   GOOGLE_SERVICE_ACCOUNT_KEY = '''
   { "type": "service_account", … }
   '''
   ```
4. Restart the server. The dialog now shows the account's email.

Every table of the server is written by the same account. Whoever can make tables here and knows the address of a sheet
that is shared with the account can add a tab to it (never change another tab). For a server used by people who should
not be able to do that:

- [ ] Each person connects their own Google account instead.
