# Backup and restore (#12101)

The **Backup** page (`/backup`, Preferences menu) downloads everything AllotMint keeps
for the owners you can see, and restores it from that file later. The code lives in
`backend/data_backup/` and `backend/routes/data_backup.py`; the page is
`frontend/src/pages/Backup.tsx`.

## The archive

A backup is a zip file named `allotmint-backup-<date>.zip`:

- `manifest.json`: format `allotmint-backup`, `schema_version` 1, the owners, and every
  file with its SHA-256 checksum and size. It also lists what the backup leaves out, and
  any document the export could not read.
- `owners/<owner>/<document>.json`: each owner document, as the app stores it.
- `owners/<owner>/account/<file>.json`: the files in the owner's accounts folder
  (`person.json`, `settings.json`, account files, ledgers and approvals).
- `owners/<owner>/csv/*.csv`: spreadsheet copies of ledgers and holdings, for reading
  only. A restore ignores them.

The JSON documents in the archive are what get restored. The backup holds no secrets.
An account holder with nothing a backup holds (an empty folder, or only the files listed
under "Not included") is left out of the backup, and the download says so.

## Who can do what

- **Download**: every owner you can see on the owners list. Other owners are never
  included.
- **Restore**: only owners you can already open. Adding a new owner, or changing who can
  sign in to or view an owner (`person.json` `email` or `viewers`), needs an admin,
  the same rule as adding an owner.
- The demo deployment, and a deployment with no writable data, cannot restore.

## How a restore works

1. **Preview** (`POST /data-backup/preview`): the whole archive is checked against the
   current models before anything is written: checksums, file names, schema version,
   sizes, and every document. If anything fails, nothing is written and the page lists
   the problems. Otherwise it shows, for each owner, which documents would be added,
   changed, removed or kept.
2. **Restore** (`POST /data-backup/restore`): needs the same file, the owners you
   ticked, the checksum from the preview, and `confirm=true`. The archive is checked
   again. Each ticked owner's documents are then **replaced** by the backup, and
   documents the backup does not have are removed. Owners you did not tick are left
   alone. A document the export could not read is not in the backup, so it is kept as
   it is, never removed. An archive that lists an owner with nothing for them is
   refused, since restoring it would remove all their data.
3. If a write fails, every owner restored so far is put back as it was before the
   restore. That needs the server to keep running: if it stops part-way (a crash, or a
   Lambda timeout), some owners may be left half-restored. Restoring the same file again
   finishes the job, since each ticked owner ends up exactly as the backup holds them.

All writes go through the same stores the app uses, so local files and S3 behave the
same way.

## Not included

The page and `manifest.json` list what a backup leaves out, and why. In short:

- Moneyhub tokens and push subscriptions (secrets).
- Items saved for the signed-in person rather than an owner.
- Documents shared between owners, such as properties and alert thresholds.
- `trades.csv`.
- Prices, reports and other caches the app rebuilds.

## Known limits

- A restore accepts a file of up to 4 MB, so that on AWS the base64-encoded upload stays
  under Lambda's 6 MB request limit. Downloads over that size also fail on AWS. A
  household's JSON compresses far below this.
- On AWS, `settings.json` and approvals are kept only in Lambda's temporary storage
  today, so a backup taken there may not contain them. Restoring such a backup where an
  account holder does have them removes them, as a restore removes anything the backup
  lacks; the preview lists each of them as "removed" before you confirm.
- On AWS the app reads a `person.json` in the read-only `accounts/` prefix before any
  writable copy, so a restore keeps it as it is and shows it as "kept". Documents that
  exist only in the read-only prefix are kept too, never changed or removed.
