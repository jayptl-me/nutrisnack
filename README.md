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
- **Demo mode.** The app boots already signed in as a demo account, so the
  dashboard works out of the box with no auth backend.
- **shadcn/ui interface.** Tailwind-styled components with a light and dark
  theme and a floating navigation bar.

## Run it

You need Bun (or Node.js 18+ with npm) and a Gemini API key.

```bash
git clone https://github.com/jayptl-me/nutrisnack.git
cd nutrisnack
bun install

cp .env.example .env
# edit .env and set GEMINI_API_KEY

bun run dev:all
```

`dev:all` starts the Vite dev server on http://localhost:5173 and the API on
http://localhost:3000 together. To run them separately, use `bun run dev` and
`bun run server` in two shells.

Environment variables (see `.env.example`): `GEMINI_API_KEY` for the API
server, `PORT` to change its port (default 3000) and `VITE_API_URL` to point
the front end at a different API origin.

## License

Licensed under the Apache License, Version 2.0. See `LICENSE` and `NOTICE`.
