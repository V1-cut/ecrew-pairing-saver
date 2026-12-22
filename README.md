# eCrew Pairing Saver

Two Tampermonkey userscripts that read rosters and pairings from an AIMS eCrew dashboard and
save them as PDF, ICS, CSV and XLSX. Look-and-save only: they read the pages they are given
and write files. Nothing in eCrew is changed.

## Install

Open each raw link and Tampermonkey will offer to install it.

**The saver** — reads the pages and builds the files:

https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/ecrew-pairing-saver.user.js

**The upload helper** (optional) — hands the finished files to a private GitHub repository of
your own instead of downloading them. It holds the API token, so the eCrew page never sees
it; the token is entered once at set-up and kept in the userscript manager's own storage, not
in the source. It talks only to `api.github.com`, writes only to paths it recognises, and
refuses to use a public repository as the destination:

https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/ecrew-pairing-saver-helper.user.js

**Install from those URLs rather than pasting the source.** A pasted script does not track
updates; one installed from the URL checks `@updateURL` and offers each new version. That is
the whole point of this repository — these run on more than one machine, and installs that
drift apart produce files that disagree with each other.

## BoA batch categorize

A separate Tampermonkey userscript, unrelated to eCrew. It adds checkboxes to the Bank of America
credit card activity page and sets every ticked transaction to "Business Expenses: Business
Miscellaneous". Unlike the eCrew scripts, it does change data: the category of the transactions
you tick. It installs and updates the same way, from its own raw link:

https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/boa-batch-categorize.user.js

## Other userscripts

Each is separate from Pairing Saver. They install and update the same way, from their own raw links.

| Script | What it does | Install |
|---|---|---|
| Bidline Ranker eCrew helper | Exports bidlines from eCrew's Bidline Bidding page, fills the Selection boxes from a Bidline Ranker list, and reads the bid triangle. It never saves a bid. | [ecrew-helper.user.js](https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/ecrew-helper.user.js) |
| Atlas crew report downloader | Downloads Crew Sick Bank reports from GlobalNet, named by month | [atlas-crew-reports.user.js](https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/atlas-crew-reports.user.js) |
| Crew Roster to iCal | Exports an Alaska Airlines Crew Access roster to a calendar file | [crew-roster-to-ical.user.js](https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/crew-roster-to-ical.user.js) |
| Amazon order export | Exports your Amazon order list to CSV or JSON, and gathers invoices for printing | [amazon-order-export.user.js](https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/amazon-order-export.user.js) |
| I-94 autofill | Fills the CBP "Get Most Recent I-94" form from details kept only in your browser | [i94-autofill.user.js](https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/i94-autofill.user.js) |

## This repository is a published artifact

Pairing Saver and the Bidline Ranker helper are developed elsewhere, and only their built scripts
are published here. The other scripts are kept only here. Either way, the raw URLs above are what
every install follows, so don't rename or move these files.

Before publishing a new version of Pairing Saver, bump the `@version` header **and** the matching in-script
version constant together — `VERSION` in the saver, `helper` in `ops.status()` — then run the
test suite. A version that does not increase will not reach any installed copy, and those
pairs of version strings have drifted apart before.
