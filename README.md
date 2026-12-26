# CommVerge Onsite Log — GitHub Pages static version

This folder is the dependency-free HTML/CSS/JavaScript version of the mobile-friendly Onsite Log web app. It can be served directly by GitHub Pages; no React build or web-server installation is required.

## GitHub Pages deployment

1. Create or open a GitHub repository.
2. Upload these files to the repository root, or to the `docs/` folder.
3. In **Settings → Pages**, choose **Deploy from a branch** and select the branch/folder used above.
4. Open the generated `https://<username>.github.io/<repository>/` URL.

For GitHub Free, the Pages site must be in a public repository. Anyone with the URL can view the static site; records are not stored in the repository. Do not put Freshdesk API keys, passwords, or other secrets in this folder.

## Important limitation

This static version stores records in each browser's `localStorage`. Its optional Freshdesk synchronization uses a same-origin `/api/freshdesk` endpoint. GitHub Pages serves static files only and does not provide that API endpoint or keep `FRESHDESK_API_KEY` secret. Freshdesk sync therefore needs a separate backend/serverless function; the static version can still be used for local record entry, export, and import.
