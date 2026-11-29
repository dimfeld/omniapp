# Omni

Everything you need to build a Svelte project, powered by [`sv`](https://github.com/sveltejs/cli).

## Creating a project

If you're seeing this, you've probably already done this step. Congrats!

```sh
# create a new project
npx sv create my-app
```

To recreate this project with the same configuration:

```sh
# recreate this project
bun x sv@0.17.0 create --template minimal --types ts --add vitest="usages:unit,component" tailwindcss="plugins:none" sveltekit-adapter="adapter:node" experimental="versions:none+features:async,remoteFunctions" --install bun .
```

## Developing

Once you've created a project and installed dependencies with `npm install` (or `pnpm install` or `yarn`), start a development server:

```sh
npm run dev

# or start the server and open the app in a new browser tab
npm run dev -- --open
```

## Building

To create a production version of your app:

```sh
npm run build
```

You can preview the production build with `npm run preview`.

> To deploy your app, you may need to install an [adapter](https://svelte.dev/docs/kit/adapters) for your target environment.

## Local database

Omni uses `bun:sqlite`. The default database file is `data/omni.sqlite`. Set
`OMNI_DATABASE_PATH` to use a different file.

The server runs pending migrations when it opens the database. To add a migration, add the next
version to the `migrations` array in `src/lib/server/database.ts`. Each migration runs in one
transaction. The `schema_migrations` table records each applied version.

Run the production server with Bun because the package tracker uses `bun:sqlite`.

## FedEx package tracking

Set `FEDEX_CLIENT_ID` and `FEDEX_CLIENT_SECRET` to enable FedEx tracking. The server checks new
FedEx packages immediately and checks active packages again each hour.

The production API base is `https://apis.fedex.com`. For FedEx sandbox credentials, set:

```sh
FEDEX_API_BASE_URL=https://apis-sandbox.fedex.com
```

## Amazon price watch

The price watch checks Amazon.com products when added and then every two hours. It uses the
[Amazon Creators API](https://affiliate-program.amazon.com/creatorsapi/docs/en-us/get-started/using-curl).
Set these server environment variables to enable price checks:

```sh
AMAZON_CREATORS_CLIENT_ID=...
AMAZON_CREATORS_CLIENT_SECRET=...
AMAZON_CREATORS_VERSION=3.1
AMAZON_PARTNER_TAG=...
```

Set `AMAZON_CREATORS_VERSION` to the version assigned to your credentials (3.1, 3.2, or 3.3).
Price targets use USD and Amazon.com offers. The API price can differ from the price a shopper sees.

For browser push notifications, generate a VAPID key pair with `npx web-push generate-vapid-keys`
and set `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY`, and `WEB_PUSH_SUBJECT` (a `mailto:`
address or HTTPS URL) on the server. Keep the private key outside source control. Users then
select **Enable notifications** on the price watch page. The app banner works without push setup.
The production server must stay running for scheduled checks and push delivery.

## Journal

The journal page creates or edits today's daily update on imfeld.dev through the site's Micropub
API. The server sends the requests, so the token never goes to the browser. Set a long-lived
token with the `create` and `update` scopes:

```sh
MICROPUB_TOKEN=mp_...
```

Optional overrides: `MICROPUB_ENDPOINT` (default `https://micropub.imfeld.dev/micropub`),
`MICROPUB_MEDIA_ENDPOINT` (default `/media` on the same host as `MICROPUB_ENDPOINT`),
`MICROPUB_SITE_URL` (default `https://imfeld.dev`), and `MICROPUB_TIME_ZONE` (default
`Pacific/Honolulu`, which must match the site's `SITE_TIME_ZONE`).

To add images, drop or paste them on the form, or use **Add image** (on a phone, this opens the
photo library or the camera). Each image goes to the media endpoint through the server, and a
Markdown image link goes into the text at the cursor. The `create` scope is enough for uploads.
Before upload, the browser scales images down to 2560 px on the longest edge and encodes JPEG
photos again, which removes metadata such as the GPS location. It converts other types, such as
HEIC, to JPEG when it can read them. GIFs are sent unchanged.

A save replaces the day's text, tags and status. If the day changed on the server after the page
loaded it (for example, a phone shortcut appended text), the save is refused. Reload and edit again.

## File drop

The file drop page (`/drop`) moves files between computers. There is no authentication: anyone who
can open the app can download and delete the files.

- Drop files or directories on the page, pick them with the buttons, or paste files or text. Each
  upload makes a new drop. Drop files on an existing drop (or use **Add**) to add them to it. A drop
  with one file shows as that file, and it becomes a folder when you add more files.
- Download a single file directly, or a folder as a zip archive. Directory paths stay in the zip.
- File links end with the file name, so `curl -O <link>` and `wget <link>` work. Single byte ranges
  are supported, so `curl -C -` can resume a download.
- A drop expires a number of days after its last change (default 3). The clock button restarts
  the time. The server deletes expired drops, and unfinished uploads with no new data for a day,
  every hour.

Settings:

- `OMNI_DROP_PATH`: the directory for uploaded files (default `data/drops`).
- `OMNI_DROP_TTL_DAYS`: the days a drop stays after its last change (default `3`).

Uploads go in chunks, so an interrupted upload continues from the last byte the server has. Each
chunk must fit in adapter-node's `BODY_SIZE_LIMIT`, which is 512K by default. The chunk size is the
smaller of `BODY_SIZE_LIMIT` and 8 MB. `bun run start` runs the production build with
`BODY_SIZE_LIMIT=16M` unless you set a different value. If a reverse proxy is in front of the app,
also let it accept request bodies of at least 8 MB.
