# eCrew Pairing Saver

A Tampermonkey userscript that reads rosters and pairings from an AIMS eCrew dashboard and
saves them as PDF, ICS, CSV and XLSX. Look-and-save only: it reads the pages it is given and
writes files. It changes nothing in eCrew.

## Install

Open the raw script and Tampermonkey will offer to install it:

https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/ecrew-pairing-saver.user.js

**Install from that URL rather than pasting the source.** A pasted script does not track
updates; one installed from the URL checks `@updateURL` and offers each new version. That is
the whole point of this repository — the script runs on more than one machine, and installs
that drift apart produce files that disagree with each other.

## This repository is a published artifact

Development happens elsewhere. Only the built script is published here, so the single raw URL
above is what every install follows.

Before publishing a new version: bump `@version` and the in-script `VERSION` together, and run
the test suite. A version that does not increase will not reach any installed copy, and the two
version strings have drifted apart before.
