## What this proposes

An administrator prepares an editable local copy of one public RSS feed and its media, preserving episode identities and publication times. The CLI resumes interrupted transfers and verifies the private Show before the administrator publishes it and checks playback. Castloop will also accept two AAC formats alongside MP3 and serve the original files. When leaving Castloop, the administrator freezes edits and forwards the feed while keeping saved media links working, then explicitly cancels forwarding or retires the public Show.

## How the existing system works, per this document

Castloop normally restricts episode GUIDs and serves MP3 audio. The CLI uploads media to private R2 and registers references through management operations that return receipts. A Show publication flag controls public availability, and listeners use workers.dev or a custom domain. The existing domain migration command moves delivery within Castloop.

### C1 · Major · Local import and publication, lines 52–71 and 170–179

The walkthrough moves directly from credential-free local checks to upload. The implementation plan mentions configuring the workspace and retrying against the original installation, but never explains when or how to associate the prepared directory with that installation. Identify the configuration step and how the administrator verifies the upload target.

### C2 · Major · Episode publication, lines 26–28, 54, 173 and 182

“Eligible Episode” determines which imported items receive publication enabled, but the design gives no eligibility rule. For example, a valid source date could lie in the future. Explain whether that item is scheduled, withheld or treated as an error, and how it counts toward verification of the published archive.

### C3 · Nit · Audio replacement and public URLs, lines 107–109 and 186

The text directs administrators to “the existing recovery command” after a failed replacement without naming it or linking to its instructions. Give the command or a specific reference so a reader can identify the recovery procedure.

### C4 · Nit · Publication, restore and forwarding, lines 189 and 194–195

The plan asks implementers to preserve the “restore hold” and “domain redirect origin guard” and check “reservations” before freezing a Show. It does not explain what these controls prevent or which reservations conflict with forwarding. Brief definitions or links to the relevant baseline sections would clarify the required behavior.
