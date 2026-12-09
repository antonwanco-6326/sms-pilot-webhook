# Deploy the webhook service

The service must be hosted at a public HTTPS address. It receives inbound SMS and provider delivery callbacks, verifies provider signatures, stores events in SQLite, and exposes an authenticated event feed for the desktop app. It does not need the desktop database or provider API credentials.

## 1. Create signing secrets

Use a different random route key for each SMS Pilot account. The app generates each route key when you connect the account; copy it from **SMS providers**. Configure `WEBHOOK_ACCOUNTS_JSON` with each route key and that provider account's inbound webhook signing secret:

```json
{
  "twilio": {"APP-GENERATED-ROUTE-KEY": "TWILIO_AUTH_TOKEN"},
  "telnyx": {"APP-GENERATED-ROUTE-KEY": "TELNYX_BASE64_WEBHOOK_PUBLIC_KEY"},
  "plivo": {"APP-GENERATED-ROUTE-KEY": "PLIVO_AUTH_TOKEN"}
}
```

Do not commit these real values. Set them as secret environment variables in your host. For Telnyx use the webhook signing public key from Mission Control, not your API key.

Generate `SYNC_TOKEN` with a password manager or `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. Set `PUBLIC_BASE_URL` to the exact public origin, with no trailing slash, such as `https://sms-hooks.example.com`. Provider signature checks use this canonical HTTPS origin. Do not put the service behind a proxy that changes the external URL without preserving that configured host.

## 2. Deploy with a persistent disk

Deploy this `webhook/` directory as a Docker web service. The Dockerfile uses Node 22 and listens on port 3000. Set these environment variables in the hosting dashboard:

- `PORT=3000`
- `PUBLIC_BASE_URL=https://your-public-hostname`
- `SYNC_TOKEN=<long random secret>`
- `WEBHOOK_ACCOUNTS_JSON=<the JSON account/key map above>`
- `WEBHOOK_DB=/var/data/webhooks.sqlite`

Attach a persistent volume mounted at `/var/data`; SQLite needs storage that survives container restarts. Enable automatic HTTPS at the host and use `/health` for the platform health check. Keep one service instance unless you move event storage from SQLite to a shared database; separate local disks do not share opt-outs.

For local verification, copy `.env.example`, set real development secrets, create a writable `data/` folder, run `npm install`, then `npm start`. Never expose the development server without HTTPS and provider signatures configured.

### Render walkthrough (deploy before connecting Twilio)

This is a public webhook service, not the desktop app. Render assigns its HTTPS hostname after deployment. A persistent disk is required because Render's ordinary service filesystem is ephemeral; Render only offers disks on paid web services. See [Render Web Services](https://render.com/docs/web-services) and [Persistent Disks](https://render.com/docs/disks).

1. Create a **private GitHub repository** for this webhook service. Add only the contents of this `webhook/` folder: `Dockerfile`, `package.json`, `server.js`, `shared.js`, `.dockerignore`, `.gitignore`, and this guide. Do not upload `data/`, `.env`, desktop app files, API credentials, or real signing secrets. The local project folder is not itself a Git repository.
2. In Render, select **New → Web Service**, connect that private repository, and choose the Docker runtime. Since the repository contains the webhook files at its root, leave **Root Directory** blank and select `Dockerfile` as the Dockerfile path. The service listens on Render's injected `PORT` and binds to `0.0.0.0`.
3. Add a persistent disk with mount path `/var/data`. Keep a single service instance while using SQLite.
4. Add these environment variables in Render's service settings. Store secret values in Render's secret fields, not in GitHub:

   | Variable | Value before Twilio is connected |
   | --- | --- |
   | `PUBLIC_BASE_URL` | Temporarily use the host name you choose for the Render service, then replace it with the actual assigned URL after the first deploy. Format: `https://service-name.onrender.com`, no trailing slash. |
   | `SYNC_TOKEN` | A long random secret. Generate locally with the command in section 1. |
   | `WEBHOOK_ACCOUNTS_JSON` | `{}` initially. Add a provider and route key here later, when SMS Pilot generates that account's callback URL. |
   | `WEBHOOK_DB` | `/var/data/webhooks.sqlite` |
   | `PORT` | Let Render provide its port. |

5. Set health check path to `/health`, then create/deploy the service. After Render assigns the `onrender.com` address, replace `PUBLIC_BASE_URL` with that exact HTTPS origin and deploy again. Open `https://<your-host>/health`; it should return JSON with `"ok":true`.
6. In SMS Pilot, open **SMS providers → Configure webhook sync**. Enter the `https://<your-host>` root URL and the same `SYNC_TOKEN`. Saving the connection checks the authenticated event endpoint; it does not send a text.
7. Later, after adding Twilio in SMS Pilot, copy its generated callback URL. Add the URL's route key and the Twilio Auth Token to `WEBHOOK_ACCOUNTS_JSON` in Render, for example `{"twilio":{"<route-key>":"<twilio-auth-token>"}}`, then deploy again. Configure that callback URL in the Twilio number's inbound-message settings. Keep tokens out of the repository and screenshots.

If you use another host, the same requirements apply: public HTTPS, a reachable `PORT`, health check `/health`, persistent storage mounted at `/var/data`, and the four environment variables above. The exact dashboard steps vary by provider.

## 3. Configure provider callbacks

In the desktop app, connect each provider account and copy the callback URL shown on its card. In that provider's console, use the URL for inbound messages and HTTP POST:

- **Twilio:** Configure the number's incoming message webhook URL. SMS Pilot also sends a per-message `StatusCallback` URL with each outbound message.
- **Telnyx:** Set the messaging profile webhook URL. SMS Pilot provides a per-message `webhook_url` for status events.
- **Plivo:** Configure the number's inbound message URL. SMS Pilot provides a per-message `url` for delivery events.

Then open **SMS providers → Configure webhook sync** and enter the public service URL and the same `SYNC_TOKEN`. The desktop stores the token using Windows secure storage and polls the signed event store for STOP and delivery events.

Test inbound STOP with a provider test number and confirm the contact moves to **Opted out**. Test a delivery callback and confirm the matching message changes from **Sent** to **Delivered** or **Failed**. A provider accepting a message is not proof of carrier delivery.

## Endpoints

- `GET /health` — host health check.
- `POST /webhooks/twilio/:routeKey` — incoming messages and Twilio status callbacks.
- `POST /webhooks/telnyx/:routeKey` — incoming messages and Telnyx status events.
- `POST /webhooks/plivo/:routeKey` — incoming messages and Plivo delivery callbacks.
- `GET /api/events?after=<cursor>` — desktop synchronization; requires `Authorization: Bearer <SYNC_TOKEN>`.

Webhook event bodies are stored in the service's SQLite database. Restrict access to that disk and retain backups according to your privacy policy.
