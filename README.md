# Electronics Inventory

Components, supplier orders and price comparison.

| Part | Where it runs |
|---|---|
| `index.html`, the web page | GitHub Pages. Push to `main` and it updates by itself. |
| Data | A Google Sheet |
| `Code.gs`, the bridge between them | Google Apps Script, inside that sheet |

No inventory data or keys belong in this repository. `data/` is ignored by git.

## Set up the Google side
1. Create a sheet at https://sheets.new, then open **Extensions > Apps Script**.
2. Replace what is in `Code.gs` with this repository's `Code.gs` and save.
3. Choose `setup` in the function list, click **Run**, and allow access. Copy the access key from the log.
4. **Deploy > New deployment > Web app**. Execute as **Me**, access **Anyone**. Copy the link ending in `/exec`.
5. Open the web page, click **Connect sheet**, and enter the link and key.
6. Click **Restore** and choose a backup file to load existing data.

Anyone with both the link and the key can change the data, so treat the key like a password. To replace it, delete `API_TOKEN` in **Project Settings > Script Properties** and run `setup` again.

The sheet is styled automatically. Changing colours, widths, sorting or header text by hand is fine. Do not rename tabs, move, insert or delete columns, or use **Convert to table**: the app finds data by tab name and column position.

## Publish changes
Once per computer: double-click `connect-google.bat` and sign in with the Google account that owns the sheet.

After that, commit and run `node deploy.js`. It tests the code, saves a copy of the live script in `.deploy/backups`, publishes `Code.gs` to the same web app link, checks the link, and pushes the page to GitHub. The Google sign-in stays in your Windows user folder. To remove it, open https://myaccount.google.com/connections and disconnect clasp.

## Run it on a computer
`start.bat` (needs Node.js) opens http://localhost:4317 with its own separate data in `data/`.

## Check the logic
`node test.js`
