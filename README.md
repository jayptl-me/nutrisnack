# NutriSnack

A React app that estimates the calories and macros of a meal from a photo,
using the Gemini API.

NutriSnack pairs a Vite and React front end with a small Hono API server. You
upload a food photo, the server sends it to Gemini for analysis and the app
shows the estimated calories, protein, carbs and fat alongside a portion size.
A built-in dietician chat answers follow-up questions through the same API.

- **Photo calorie analysis.** Picked food images are sent to
  `POST /api/calorie/analyze` and come back as a nutrition card.
- **Dietician chat.** `POST /api/chat` proxies a conversation with Gemini for
  nutrition questions.
- **Demo mode only.** The app boots already signed in as a demo account. There
  is no real sign-in and no server-side user account system; the demo sign-in
  is not accepted as server identity.
- **shadcn/ui interface.** Tailwind-styled components with a light and dark
  theme and a floating navigation bar.

## Gemini routes are off by default

Because there is no real sign-in, both Gemini routes return `403` unless you
explicitly opt in on a trusted server. Set:

- `ENABLE_GEMINI_ROUTES=true` to turn the routes on.
- `GEMINI_ACCESS_TOKEN` to a private random value of at least 16 characters.
  Callers must send `Authorization: Bearer <token>`; this is a shared server
  access check, not user accounts or per-person identity.
- `GEMINI_API_KEY` to your Gemini API key; when it is missing the routes return a
  plain `503` error without contacting Gemini.

While enabled, requests are limited per client IP to 10 per minute, photo
bodies are capped at 2 MB (base64 image at 1.5 million characters), chat bodies
at 64 KB, chat messages at 4000 characters and history at 20 messages, and each
Gemini request times out after 20 seconds. These limits and the shared token are
not a replacement for real authentication: do not expose these routes publicly
without adding real server-side sign-in.

## Run it

You need Bun (or Node.js 18+ with npm) and a Gemini API key.

```bash
git clone https://github.com/jayptl-me/nutrisnack.git
cd nutrisnack
bun install

cp .env.example .env
# edit .env and set GEMINI_API_KEY, and for local API use:
# ENABLE_GEMINI_ROUTES=true
# GEMINI_ACCESS_TOKEN=<private random value of at least 16 characters>

bun run dev:all
```

`dev:all` starts the Vite dev server on http://localhost:5173 and the API on
http://localhost:3000 together. To run them separately, use `bun run dev` and
`bun run server` in two shells.

Environment variables: `GEMINI_API_KEY` for the API server, `PORT` to change its
port (default 3000), `ENABLE_GEMINI_ROUTES` (off unless exactly `true`),
`GEMINI_ACCESS_TOKEN` (required when enabled), `GEMINI_REQUEST_TIMEOUT_MS`
(default 20000), `ALLOWED_ORIGINS`, and `VITE_API_URL` to point the front end at
a different API origin.

Run the server security tests with `bun run test`.

## License

Licensed under the Apache License, Version 2.0. See `LICENSE` and `NOTICE`.
